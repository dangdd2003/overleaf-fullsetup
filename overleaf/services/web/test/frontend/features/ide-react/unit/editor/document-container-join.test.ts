import { expect } from 'chai'
import sinon from 'sinon'
import { DocumentContainer } from '@/features/ide-react/editor/document-container'
import EditorWatchdogManager from '@/features/ide-react/connection/editor-watchdog-manager'
import { Socket } from '@/features/ide-react/connection/types/socket'
import { IdeEventEmitter } from '@/features/ide-react/create-ide-event-emitter'

type Reply = (...args: any[]) => void

function makeContainer({ connected = true } = {}) {
  const replies: Reply[] = []
  const socketHandlers: Record<string, () => void> = {}
  const ideHandlers: Record<string, () => void> = {}
  const socket = {
    socket: { connected },
    publicId: 'client-1',
    on: (event: string, handler: () => void) => {
      socketHandlers[event] = handler
    },
    removeListener: sinon.stub(),
    emit: (event: string, ...args: any[]) => {
      if (event === 'joinDoc') {
        replies.push(args[args.length - 1])
      }
    },
  }
  const ideEmitter = {
    on: (event: string, handler: () => void) => {
      ideHandlers[event] = handler
    },
    off: sinon.stub(),
    emit: sinon.stub(),
  }
  const container = new DocumentContainer(
    'doc-1',
    socket as unknown as Socket,
    new EditorWatchdogManager({ onTimeoutHandler: () => {} }),
    ideEmitter as unknown as IdeEventEmitter,
    sinon.stub()
  )
  return {
    container,
    replies,
    disconnect: () => socketHandlers.disconnect(),
    joinProject: () => ideHandlers['project:joined'](),
  }
}

const joined = (reply: Reply) =>
  reply(null, ['hello'], 5, [], { changes: [], comments: [] })

function expectJoinedOnce(callback: sinon.SinonStub) {
  expect(callback).to.have.been.calledOnce
  expect(callback.firstCall.args[0]).to.equal(undefined)
}

describe('DocumentContainer join', function () {
  beforeEach(function () {
    window.metaAttributesCache = new Map()
    window.metaAttributesCache.set('ol-user_id', 'user-1')
    window.metaAttributesCache.set('ol-project_id', 'project-1')
  })

  it('calls back once when the server replies', function () {
    const { container, replies, disconnect, joinProject } = makeContainer()
    const callback = sinon.stub()
    container.join(callback)
    joined(replies[0])
    expectJoinedOnce(callback)

    disconnect()
    joinProject()
    joined(replies[1])
    expect(callback).to.have.been.calledOnce
  })

  for (const withEvent of [true, false]) {
    it(`calls back after a reconnect when the reply was lost (${withEvent ? 'with' : 'without'} a disconnect event)`, function () {
      const { container, replies, disconnect, joinProject } = makeContainer()
      const callback = sinon.stub()
      container.join(callback)
      if (withEvent) disconnect()
      joinProject()
      expect(callback).not.to.have.been.called

      expect(replies).to.have.length(2)
      joined(replies[1])
      expectJoinedOnce(callback)
      expect(container.getSnapshot()).to.equal('hello')
    })
  }

  it('waits for the project when it is not connected yet', function () {
    const { container, replies, joinProject } = makeContainer({
      connected: false,
    })
    const callback = sinon.stub()
    container.join(callback)
    expect(replies).to.have.length(0)
    joinProject()
    joined(replies[0])
    expectJoinedOnce(callback)
  })

  it('passes on the error when the join or the rejoin fails', function () {
    const error = new Error('oops')
    const first = makeContainer()
    const callback = sinon.stub()
    first.container.join(callback)
    first.replies[0](error)
    expect(callback).to.have.been.calledOnceWithExactly(error)

    const second = makeContainer()
    const callbackAfterDrop = sinon.stub()
    second.container.join(callbackAfterDrop)
    second.disconnect()
    second.joinProject()
    second.replies[1](error)
    expect(callbackAfterDrop).to.have.been.calledOnceWithExactly(error)
  })
})
