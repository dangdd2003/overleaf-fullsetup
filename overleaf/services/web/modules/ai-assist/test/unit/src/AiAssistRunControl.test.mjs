import { describe, it, vi } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'
import { AiAssistRunControl } from '../../../app/src/AiAssistRunControl.mjs'
import { AiAssistRunManager } from '../../../app/src/AiAssistRunManager.mjs'

// These tests exercise cross-instance Redis control.
vi.mock('../../../app/src/AiAssistMeteredProvider.mjs', async importOriginal => ({
  ...(await importOriginal()),
  meteredProvider: client => client,
}))

// startRun resolves once the run record exists; wait for the loop to finish
async function startAndWait(manager, args) {
  await manager.startRun(args)
  await manager.waitForRun(args.runId)
}

describe('AiAssistRunControl', function () {
  function createFakeRedis() {
    const listeners = []
    const keys = new Map()
    const publishSpy = sinon.stub().callsFake(async (chan, msg) => {
      for (const l of listeners) {
        l(chan, msg)
      }
      return 1
    })

    return {
      publishSpy,
      keys,
      createClient: () => {
        const clientListeners = new Map()
        return {
          publish: publishSpy,
          get: async key => keys.get(key),
          multi() {
            const commands = []
            return {
              set(key, value) {
                commands.push(() => keys.set(key, value))
                return this
              },
              publish(channel, message) {
                commands.push(() => publishSpy(channel, message))
                return this
              },
              exec: () => Promise.all(commands.map(command => command())),
            }
          },
          set: async (key, value, mode) => {
            if (mode !== 'NX' || !keys.has(key)) keys.set(key, value)
          },
          subscribe: sinon.stub().resolves(),
          unsubscribe: sinon.stub().resolves(),
          on: sinon.stub().callsFake((ev, fn) => {
            if (!clientListeners.has(ev)) clientListeners.set(ev, [])
            clientListeners.get(ev).push(fn)
            if (ev === 'message') listeners.push(fn)
          }),
          removeListener: sinon.stub().callsFake((ev, fn) => {
            const list = clientListeners.get(ev)
            if (list) {
              const idx = list.indexOf(fn)
              if (idx >= 0) list.splice(idx, 1)
            }
            const lIdx = listeners.indexOf(fn)
            if (lIdx >= 0) listeners.splice(lIdx, 1)
          }),
        }
      },
    }
  }

  // Stands in for the setting in Mongo
  function createGate() {
    let closed = false
    return {
      isClosed: sinon.stub().callsFake(async () => closed),
      setClosed: async value => {
        closed = value
      },
    }
  }

  it('keeps requests closed after Redis was emptied, and reads Mongo once', async function () {
    const { createClient: clientFactory, keys } = createFakeRedis()
    const gate = createGate()
    const control = new AiAssistRunControl({ clientFactory, gate })
    await control.setRequestsClosed(true)
    keys.clear()
    expect(await control.requestsClosed()).to.be.true
    expect(await control.requestsClosed()).to.be.true
    expect(gate.isClosed.callCount).to.equal(1)
    await control.setRequestsClosed(false)
    keys.clear()
    expect(await control.requestsClosed()).to.be.false
  })

  it('does not let a Redis restored from an old backup reopen what an admin closed', async function () {
    const { createClient, keys } = createFakeRedis()
    const expiring = []
    const clientFactory = () => {
      const client = createClient()
      const { set, multi } = client
      const note = args => {
        if (args.includes('EX')) expiring.push(args[0])
      }
      client.set = async (...args) => {
        note(args)
        return set(args[0], args[1], args.at(-1))
      }
      client.multi = () => {
        const tx = multi()
        const txSet = tx.set
        tx.set = function (...args) {
          note(args)
          return txSet.apply(this, args)
        }
        return tx
      }
      return client
    }
    const gate = createGate()
    const control = new AiAssistRunControl({ clientFactory, gate })
    // Every way the copy is written: read from Mongo, closed, reopened. Redis
    // drops an expired key when it loads a backup
    await control.requestsClosed()
    await control.setRequestsClosed(true)
    await control.setRequestsClosed(false)
    expect(expiring).to.have.length(3)
    expect([...new Set(expiring)]).to.deep.equal([...keys.keys()])
  })

  it('starts while Redis is down, and hears commands once it is back', async function () {
    vi.useFakeTimers()
    try {
      const { createClient } = createFakeRedis()
      const client = createClient()
      client.subscribe = sinon.stub().resolves()
      client.subscribe.onFirstCall().rejects(new Error('Reached the max retries per request limit'))
      const control = new AiAssistRunControl({ clientFactory: () => client, gate: createGate() })
      const onCommand = sinon.stub()
      const stop = await control.start({ onCommand })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(client.subscribe.callCount).to.equal(2)
      await control.publish('r1', { action: 'stop' })
      expect(onCommand.calledOnceWith({ runId: 'r1', action: 'stop' })).to.be.true
      stop()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(client.subscribe.callCount).to.equal(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts active work on every worker and blocks even a new worker until reopened', async function () {
    const { createClient: clientFactory } = createFakeRedis()
    const gate = createGate()
    const admin = new AiAssistRunControl({ clientFactory, gate })
    const worker = new AiAssistRunControl({ clientFactory, gate })
    const manager = new AiAssistRunManager()
    const controller = new AbortController()
    const resolve = sinon.spy()
    manager.activeRuns.set('pending', { controller, approvalResolver: { resolve } })
    const stop = await worker.start({ onCommand: cmd => manager.onCommand(cmd) })
    const active = await worker.requestSignal()
    await admin.setRequestsClosed(true)
    expect(active.aborted).to.be.true
    expect(controller.signal.aborted).to.be.true
    expect(resolve.calledOnceWith({ accepted: false })).to.be.true
    expect(await worker.requestSignal()).to.be.null
    const fresh = new AiAssistRunControl({ clientFactory, gate })
    expect(await fresh.requestSignal()).to.be.null
    await admin.setRequestsClosed(false)
    expect((await worker.requestSignal()).aborted).to.be.false
    expect(active.aborted).to.be.true
    stop()
  })

  it('does not admit a request whose Redis read raced with a shutdown', async function () {
    const { createClient: clientFactory } = createFakeRedis()
    const worker = new AiAssistRunControl({ clientFactory, gate: createGate() })
    const pending = worker.requestSignal()
    worker.abortRequests()
    expect(await pending).to.be.null
  })

  it('publishes stop command to the control channel', async function () {
    const fakeRedis = createFakeRedis()
    const control = new AiAssistRunControl({
      clientFactory: fakeRedis.createClient,
    })

    await control.publish('run-1', { action: 'stop' })

    expect(fakeRedis.publishSpy.calledWith('ai-assist:run:control')).to.be.true
    const payload = JSON.parse(fakeRedis.publishSpy.firstCall.args[1])
    expect(payload).to.deep.equal({ runId: 'run-1', action: 'stop' })
  })

  it('delivers control messages to onCommand subscribers', async function () {
    const fakeRedis = createFakeRedis()
    const control = new AiAssistRunControl({
      clientFactory: fakeRedis.createClient,
    })

    const commands = []
    const stopListening = await control.start({
      onCommand: cmd => commands.push(cmd),
    })

    await control.publish('run-test', { action: 'stop' })
    expect(commands).to.deep.equal([{ runId: 'run-test', action: 'stop' }])

    stopListening()
  })

  it('stops a run across instances when stopRun is called on a non-owning manager', async function () {
    const fakeRedis = createFakeRedis()
    const controlA = new AiAssistRunControl({
      clientFactory: fakeRedis.createClient,
    })
    const controlB = new AiAssistRunControl({
      clientFactory: fakeRedis.createClient,
    })

    const mockStore = {
      createRun: sinon.stub().resolves(),
      appendEvent: sinon.stub().resolves(1),
      updateStatus: sinon.stub().resolves(),
      setPendingApproval: sinon.stub().resolves(),
      clearPendingApproval: sinon.stub().resolves(),
      getRun: sinon.stub().resolves({ status: 'running' }),
      touchHeartbeat: sinon.stub().resolves(),
    }
    const mockTools = { execute: sinon.stub().resolves({ content: 'ok' }) }
    const mockClient = {
      streamChat: sinon.stub().callsFake(async function* () {
        yield { type: 'thinking', text: 'working...' }
        await new Promise(r => setTimeout(r, 200))
        yield { type: 'text', text: 'done' }
      }),
    }

    const managerA = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
    })
    const managerB = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
    })

    managerA.attachControl(controlA)
    managerB.attachControl(controlB)

    const stopA = await controlA.start({
      onCommand: cmd => managerA.onCommand(cmd),
    })
    const stopB = await controlB.start({
      onCommand: cmd => managerB.onCommand(cmd),
    })

    // Manager A starts the run
    const runPromise = startAndWait(managerA, {
      runId: 'run-cross',
      projectId: 'p1',
      userId: 'u1',
      transcript: [{ role: 'user', content: 'test' }],
      providerSettings: { type: 'openai', apiKey: 'k' },
    })

    await new Promise(r => setTimeout(r, 10))

    // Manager B receives the stop request
    await managerB.stopRun('run-cross')
    await runPromise

    expect(mockStore.updateStatus.calledWith('run-cross', 'stopped')).to.be.true

    stopA()
    stopB()
  })

  it('resolves approval across instances when approveEdit is called on a non-owning manager', async function () {
    const fakeRedis = createFakeRedis()
    const controlA = new AiAssistRunControl({
      clientFactory: fakeRedis.createClient,
    })
    const controlB = new AiAssistRunControl({
      clientFactory: fakeRedis.createClient,
    })

    const mockStore = {
      createRun: sinon.stub().resolves(),
      appendEvent: sinon.stub().resolves(1),
      updateStatus: sinon.stub().resolves(),
      setPendingApproval: sinon.stub().resolves(),
      clearPendingApproval: sinon.stub().resolves(),
      getRun: sinon.stub().resolves({ status: 'running' }),
      touchHeartbeat: sinon.stub().resolves(),
    }
    const mockTools = {
      execute: sinon.stub().resolves({ content: 'edited' }),
      readLiveDocument: sinon.stub().resolves({ docId: 'doc-1', path: 'a.tex', content: 'original' }),
    }
    const checkpointStore = { saveCheckpoint: sinon.stub().resolves({}) }
    let callCount = 0
    const mockClient = {
      streamChat: sinon.stub().callsFake(async function* () {
        callCount++
        if (callCount === 1) {
          yield {
            type: 'tool_call',
            id: 'edit-1',
            name: 'edit_file',
            args: { path: 'a.tex' },
          }
        } else {
          yield { type: 'text', text: 'applied' }
        }
      }),
    }

    const managerA = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
    })
    const managerB = new AiAssistRunManager({
      assertProjectAccess: async () => {},
      store: mockStore,
      tools: mockTools,
      clientFactory: () => mockClient,
    })

    let pendingRun = { status: 'running' }
    let approvalResult
    mockStore.getRun.callsFake(async () => pendingRun)
    mockStore.setPendingApproval.callsFake(async (runId, approval) => {
      pendingRun = { status: 'awaitingApproval', pendingApproval: JSON.stringify(approval) }
      // Redis has accepted the write, but its response has not yet reached A.
      // B must be able to deliver the decision during that interval.
      expect(await managerB.approveEdit(runId, { accepted: true })).to.be.false
      approvalResult = await managerB.approveEdit(runId, { accepted: true, id: approval.id })
    })
    mockStore.clearPendingApproval.callsFake(async () => {
      pendingRun = { status: 'running' }
    })

    managerA.checkpointStore = checkpointStore
    managerA.chatHistoryStore = { saveChat: sinon.stub().resolves() }
    managerA.attachControl(controlA)
    managerB.attachControl(controlB)

    const stopA = await controlA.start({
      onCommand: cmd => managerA.onCommand(cmd),
    })
    const stopB = await controlB.start({
      onCommand: cmd => managerB.onCommand(cmd),
    })

    const runPromise = startAndWait(managerA, {
      runId: 'run-approve-cross',
      projectId: 'p1',
      userId: 'u1',
      chatId: 'chat-1',
      transcript: [{ id: 'user-1', role: 'user', content: 'test' }],
      providerSettings: { type: 'openai', apiKey: 'k' },
    })

    await runPromise

    expect(approvalResult).to.be.true
    expect(checkpointStore.saveCheckpoint.calledOnce).to.be.true
    expect(mockTools.execute.calledWith('edit_file')).to.be.true
    expect(checkpointStore.saveCheckpoint.calledBefore(mockTools.execute)).to.be.true

    stopA()
    stopB()
  })

  it('guards against broadcast storm: publishing stop for unowned run publishes exactly once', async function () {
    const fakeRedis = createFakeRedis()
    const controlA = new AiAssistRunControl({
      clientFactory: fakeRedis.createClient,
    })
    const controlB = new AiAssistRunControl({
      clientFactory: fakeRedis.createClient,
    })

    const mockStore = {
      createRun: sinon.stub().resolves(),
      appendEvent: sinon.stub().resolves(1),
      updateStatus: sinon.stub().resolves(),
      touchHeartbeat: sinon.stub().resolves(),
    }
    const managerA = new AiAssistRunManager({
      assertProjectAccess: async () => {}, store: mockStore })
    const managerB = new AiAssistRunManager({
      assertProjectAccess: async () => {}, store: mockStore })

    managerA.attachControl(controlA)
    managerB.attachControl(controlB)

    const stopA = await controlA.start({
      onCommand: cmd => managerA.onCommand(cmd),
    })
    const stopB = await controlB.start({
      onCommand: cmd => managerB.onCommand(cmd),
    })

    // Stop a run that neither A nor B owns
    await managerA.stopRun('run-unowned')

    // Allow any potential re-broadcast microtasks to settle
    await new Promise(r => setTimeout(r, 50))

    // Must be called exactly once (the initial publish from managerA.stopRun), not looping
    expect(fakeRedis.publishSpy.callCount).to.equal(1)

    stopA()
    stopB()
  })
})
