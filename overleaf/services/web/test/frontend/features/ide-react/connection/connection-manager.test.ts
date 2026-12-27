import { expect } from 'chai'
import sinon from 'sinon'
import SocketIoShim from '@/ide/connection/SocketIoShim'
import { ConnectionManager } from '@/features/ide-react/connection/connection-manager'

describe('ConnectionManager', function () {
  let clock: sinon.SinonFakeTimers

  beforeEach(function () {
    clock = sinon.useFakeTimers()
    window.io = {} as any
    window.metaAttributesCache.set('ol-wsUrl', '/socket.io')
  })

  afterEach(function () {
    sinon.restore()
    clock.restore()
    delete (window as any).io
  })

  it('stops retrying websocket once it has failed too often', function () {
    const listeners: Record<string, ((err?: any) => void)[]> = {}
    const attempts: string[][] = []
    const socket = {
      transport: { name: 'websocket' },
      transports: [] as string[],
      connecting: false,
      connected: false,
      connect() {
        attempts.push([...this.transports])
      },
      disconnect() {},
    }
    sinon.stub(SocketIoShim, 'connect').returns({
      socket,
      on: (event: string, listener: (err?: any) => void) => {
        ;(listeners[event] ??= []).push(listener)
      },
      removeListener() {},
      disconnect() {},
    } as any)
    // keep the separate reconnect countdown out of the way
    sinon.stub(Math, 'random').returns(0.999)

    const manager = new ConnectionManager()
    for (let i = 0; i < 3; i++) {
      const error = new Event('error')
      Object.defineProperty(error, 'target', {
        value: Object.create(WebSocket.prototype),
      })
      // only the retry handler, as registered first by the constructor
      listeners.error[0]?.(error)
      clock.tick(2000 * (i + 1))
    }

    expect(manager.state.error).to.equal('')
    expect(attempts.at(-1)).to.deep.equal(['xhr-polling'])
  })
})
