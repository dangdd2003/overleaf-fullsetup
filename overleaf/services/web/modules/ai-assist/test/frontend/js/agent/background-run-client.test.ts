import { expect } from 'chai'
import sinon from 'sinon'
import customLocalStorage from '@/infrastructure/local-storage'
import {
  startBackgroundRun,
  sendBackgroundRunMessage,
  stopBackgroundRun,
  approveBackgroundEdit,
  connectRunStream,
  setDetachedRun,
  getDetachedRuns,
} from '../../../../frontend/js/features/ai-assist/agent/background/background-run-client'
import { followDetachedRun } from '../../../../frontend/js/features/ai-assist/agent/background/detached-run-follower'
import { loadConversation } from '../../../../frontend/js/features/ai-assist/agent/conversation-store'

describe('background-run-client', function () {
  let fakeFetch: sinon.SinonStub
  let originalEventSource: any
  // Every stream a test opens is closed afterwards: a stream left open keeps
  // its visibility listener and would open sockets in the next test
  let cleanups: Array<() => void> = []
  const connect = (options: Parameters<typeof connectRunStream>[0]) => {
    const close = connectRunStream(options)
    cleanups.push(close)
    return close
  }
  // Lets pending promise callbacks run, without fake timers
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }

  beforeEach(function () {
    fakeFetch = sinon.stub(globalThis, 'fetch' as any)
    originalEventSource = globalThis.EventSource
    cleanups = []
  })

  afterEach(function () {
    for (const close of cleanups) close()
    fakeFetch.restore()
    globalThis.EventSource = originalEventSource
  })

  it('posts to create run endpoint and returns runId', async function () {
    fakeFetch.resolves({
      ok: true,
      json: sinon.stub().resolves({ runId: 'run-abc' }),
    })

    const runId = await startBackgroundRun({
      projectId: 'proj-1',
      transcript: [{ id: '1', role: 'user', text: 'test' }],
      providerSettings: {
        type: 'openai',
        model: 'gpt-4o',
        apiKey: 'k',
        baseUrl: '',
      },
    })

    expect(JSON.parse(fakeFetch.firstCall.args[1].body).webSearchEnabled).to.equal(false)
    expect(runId).to.equal('run-abc')
    expect(fakeFetch.firstCall.args[0]).to.equal('/ai-assist/projects/proj-1/runs')
  })

  it('sends an enabled search choice for a new run', async function () {
    fakeFetch.resolves({ ok: true, json: sinon.stub().resolves({ runId: 'run-1' }) })
    await startBackgroundRun({
      projectId: 'proj-1', transcript: [], webSearchEnabled: true,
      providerSettings: { type: 'openai', model: 'gpt-4o', apiKey: 'k', baseUrl: '' },
    })
    expect(JSON.parse(fakeFetch.firstCall.args[1].body).webSearchEnabled).to.equal(true)
  })

  it('sends the search choice with queued messages', async function () {
    fakeFetch.resolves({ ok: true, status: 200 })
    await sendBackgroundRunMessage('proj-1', 'run-1', {
      id: 'q1', text: 'test', webSearchEnabled: true,
    })
    expect(JSON.parse(fakeFetch.firstCall.args[1].body).webSearchEnabled).to.equal(true)
  })

  for (const trigger of ['manual', 'auto'] as const) {
    it(`sends the selected model for ${trigger} compaction`, async function () {
      fakeFetch.resolves({ ok: true, json: sinon.stub().resolves({ runId: 'run-abc' }) })
      await startBackgroundRun({
        projectId: 'proj-1', transcript: [{ id: 'a1', role: 'assistant', text: 'Completed answer', toolCalls: [] }],
        providerSettings: { type: 'openai', model: 'gpt-4o', apiKey: 'k', baseUrl: '' },
        chatModel: 'fast', kind: 'compact', trigger,
      })
      const body = JSON.parse(fakeFetch.firstCall.args[1].body)
      expect(body.chatModel).to.equal('fast')
      expect(body.trigger).to.equal(trigger)
      expect(body.transcript.at(-1).text).to.equal('Completed answer')
    })
  }

  it('surfaces server error message when create run endpoint returns non-ok with error json', async function () {
    fakeFetch.resolves({
      ok: false,
      status: 400,
      json: sinon.stub().resolves({ error: 'Conversation is too large to send' }),
    })

    try {
      await startBackgroundRun({
        projectId: 'proj-1',
        transcript: [{ id: '1', role: 'user', text: 'test' }],
        providerSettings: {
          type: 'openai',
          model: 'gpt-4o',
          apiKey: 'k',
          baseUrl: '',
        },
      })
      expect.fail('should have thrown')
    } catch (err: any) {
      expect(err.message).to.equal('Conversation is too large to send')
    }
  })

  it('falls back to status code message when error json cannot be parsed', async function () {
    fakeFetch.resolves({
      ok: false,
      status: 500,
      json: sinon.stub().rejects(new Error('invalid json')),
    })

    try {
      await startBackgroundRun({
        projectId: 'proj-1',
        transcript: [{ id: '1', role: 'user', text: 'test' }],
        providerSettings: {
          type: 'openai',
          model: 'gpt-4o',
          apiKey: 'k',
          baseUrl: '',
        },
      })
      expect.fail('should have thrown')
    } catch (err: any) {
      expect(err.message).to.equal('Failed to start AI run (500)')
    }
  })

  it('posts to stop run endpoint', async function () {
    fakeFetch.resolves({ ok: true, json: sinon.stub().resolves({ ok: true }) })
    await stopBackgroundRun('run-abc')
    expect(fakeFetch.firstCall.args[0]).to.equal('/ai-assist/runs/run-abc/stop')
  })

  it('sends a stop again when the server could not take it', async function () {
    fakeFetch.onCall(0).resolves({ ok: false, status: 500 })
    fakeFetch.onCall(1).rejects(new TypeError('Failed to fetch'))
    fakeFetch.onCall(2).resolves({ ok: true, status: 200 })
    await stopBackgroundRun('run-abc', 0)
    expect(fakeFetch.callCount).to.equal(3)
  })

  it('reports a stop the server never took, and takes a run that is gone as stopped', async function () {
    fakeFetch.resolves({ ok: false, status: 500 })
    let failure: unknown
    await stopBackgroundRun('run-abc', 0).catch(err => {
      failure = err
    })
    expect(failure).to.be.an('error')
    expect(fakeFetch.callCount).to.equal(3)

    fakeFetch.resetHistory()
    fakeFetch.resolves({ ok: false, status: 404 })
    await stopBackgroundRun('run-abc', 0)
    expect(fakeFetch.callCount).to.equal(1)
  })

  it('posts approval decisions', async function () {
    fakeFetch.resolves({ ok: true, json: sinon.stub().resolves({ ok: true }) })
    await approveBackgroundEdit('run-abc', { id: 'call-1', accepted: true })
    expect(fakeFetch.firstCall.args[0]).to.equal('/ai-assist/runs/run-abc/approve')
  })

  it('connects to project-scoped stream endpoint', function () {
    const instances = installFakeEventSource()

    connect({
      runId: 'run-123',
      projectId: 'proj-456',
      onEvent: () => {},
      onDone: () => {},
      onError: () => {},
    })

    expect(instances[0].url).to.equal(
      '/ai-assist/projects/proj-456/runs/run-123/stream?since=0'
    )
  })

  it('keeps the stream open when an event handler throws', function () {
    const instances = installFakeEventSource()
    const onEvent = sinon.stub().throws(new Error('boom'))
    const onErrorSpy = sinon.spy()
    connect({
      runId: 'run-123',
      projectId: 'proj-456',
      onEvent,
      onDone: () => {},
      onError: onErrorSpy,
    })

    instances[0].onmessage({
      data: JSON.stringify({ seq: 1, event: { type: 'text', text: 'hi' } }),
    })
    instances[0].onmessage({
      data: JSON.stringify({ seq: 2, event: { type: 'text', text: 'more' } }),
    })

    expect(onEvent.calledTwice).to.equal(true)
    expect(instances[0].close.called).to.equal(false)
    expect(onErrorSpy.called).to.equal(false)
  })

  it('reconnects instead of failing on an unreadable frame', function () {
    const clock = sinon.useFakeTimers()
    try {
      const instances = installFakeEventSource()
      const onEvent = sinon.spy()
      const onError = sinon.spy()
      connect({
        runId: 'run-1',
        projectId: 'proj-1',
        onEvent,
        onDone: () => {},
        onError,
        reconnectDelayMs: 10,
      })
      instances[0].onmessage({ data: '{not json' })
      clock.tick(10)

      expect(onEvent.called).to.equal(false)
      expect(onError.called).to.equal(false)
      expect(instances).to.have.length(2)
    } finally {
      clock.restore()
    }
  })

  function installFakeEventSource() {
    const instances: any[] = []
    function FakeEventSource(this: any, url: string) {
      this.url = url
      this.close = sinon.stub()
      this.onmessage = null
      this.onerror = null
      this.onopen = null
      this.readyState = 1
      this.listeners = {} as Record<string, (msg: any) => void>
      this.addEventListener = (type: string, fn: (msg: any) => void) => {
        this.listeners[type] = fn
      }
      instances.push(this)
    }
    Object.assign(FakeEventSource, { CONNECTING: 0, OPEN: 1, CLOSED: 2 })
    globalThis.EventSource = FakeEventSource as any
    return instances
  }

  it('tells the caller once the run has caught up, without an event', function () {
    const instances = installFakeEventSource()
    const onEvent = sinon.spy()
    const onCaughtUp = sinon.spy()
    connect({
      runId: 'run-1',
      projectId: 'proj-1',
      onEvent,
      onCaughtUp,
      onDone: () => {},
      onError: () => {},
    })

    instances[0].onmessage({
      data: JSON.stringify({ seq: 1, event: { type: 'text', text: 'a' } }),
    })
    expect(onCaughtUp.called).to.equal(false)
    instances[0].onmessage({ data: JSON.stringify({ caughtUp: true }) })

    expect(onCaughtUp.calledOnce).to.equal(true)
    expect(onEvent.calledOnce).to.equal(true)
  })

  it('reconnects after a dropped connection, resuming from the last seq', async function () {
    const clock = sinon.useFakeTimers()
    try {
      const instances = installFakeEventSource()
      const onError = sinon.spy()
      const onEvent = sinon.spy()

      connect({
        runId: 'run-1',
        projectId: 'proj-1',
        onEvent,
        onDone: () => {},
        onError,
        reconnectDelayMs: 100,
      })

      instances[0].onmessage({
        data: JSON.stringify({ seq: 7, event: { type: 'text', text: 'a' } }),
      })
      instances[0].onerror(new Event('error'))

      expect(instances[0].close.calledOnce).to.equal(true)
      expect(onError.called).to.equal(false)

      clock.tick(100)

      expect(instances).to.have.length(2)
      expect(instances[1].url).to.equal(
        '/ai-assist/projects/proj-1/runs/run-1/stream?since=7'
      )
    } finally {
      clock.restore()
    }
  })

  it('keeps the stored active run id while reconnecting', function () {
    const clock = sinon.useFakeTimers()
    try {
      const instances = installFakeEventSource()
      customLocalStorage.setItem('ai-assist:active-run:anonymous:proj-1', 'run-1')

      connect({
        runId: 'run-1',
        projectId: 'proj-1',
        onEvent: () => {},
        onDone: () => {},
        onError: () => {},
        reconnectDelayMs: 100,
      })
      instances[0].onerror(new Event('error'))

      expect(customLocalStorage.getItem('ai-assist:active-run:anonymous:proj-1')).to.equal('run-1')
    } finally {
      clock.restore()
      customLocalStorage.removeItem('ai-assist:active-run:anonymous:proj-1')
    }
  })

  it('keeps reconnecting past many failures while the run is still there', async function () {
    const clock = sinon.useFakeTimers()
    try {
      const instances = installFakeEventSource()
      const onError = sinon.spy()
      fakeFetch.resolves({ status: 500, body: null })

      connect({
        runId: 'run-1',
        projectId: 'proj-1',
        onEvent: () => {},
        onDone: () => {},
        onError,
        reconnectDelayMs: 10,
      })

      for (let i = 0; i < 8; i++) {
        instances[instances.length - 1].onerror(new Event('error'))
        clock.tick(40_000)
        await Promise.resolve()
      }

      expect(instances.length).to.be.greaterThan(8)
      expect(onError.called).to.equal(false)
    } finally {
      clock.restore()
    }
  })

  it('stops and reports the error at once when the run is gone (404)', async function () {
    const clock = sinon.useFakeTimers()
    try {
      const instances = installFakeEventSource()
      const onError = sinon.spy()
      fakeFetch.resolves({ status: 404, body: null })

      connect({
        runId: 'run-1',
        projectId: 'proj-1',
        onEvent: () => {},
        onDone: () => {},
        onError,
        reconnectDelayMs: 10,
      })
      instances[0].onerror(new Event('error'))
      await flush()
      clock.tick(100)

      expect(onError.calledOnce).to.equal(true)
      expect(onError.firstCall.args[1]).to.deep.equal({ gone: true })
      expect(instances).to.have.length(1)
    } finally {
      clock.restore()
    }
  })

  it('reports the error only after the reconnect budget is spent', function () {
    const clock = sinon.useFakeTimers()
    try {
      const instances = installFakeEventSource()
      const onError = sinon.spy()
      connect({
        runId: 'run-1',
        projectId: 'proj-1',
        onEvent: () => {},
        onDone: () => {},
        onError,
        reconnectDelayMs: 10,
      })
      for (let i = 0; i < 60 && !onError.called; i++) {
        instances[instances.length - 1].onerror(new Event('error'))
        clock.tick(30_000)
      }

      expect(onError.calledOnce).to.equal(true)
      // The run may still be going: its id stays for a reload to reattach
      expect(onError.firstCall.args[1]).to.deep.equal({ gone: false })
    } finally {
      clock.restore()
    }
  })

  it('reconnects even if the first heartbeat never arrives and ignores stale frames', function () {
    const clock = sinon.useFakeTimers()
    try {
      const instances = installFakeEventSource()
      const onEvent = sinon.spy()
      connect({
        runId: 'run-1',
        projectId: 'proj-1',
        onEvent,
        onDone: () => {},
        onError: () => {},
      })
      clock.tick(46_000)
      expect(instances).to.have.length(2)
      instances[0].onmessage({ data: JSON.stringify({ seq: 1, event: { type: 'turnFinished' } }) })
      expect(onEvent.called).to.equal(false)

      instances[1].listeners.heartbeat({ data: '{}' })
      clock.tick(30_000)
      instances[1].listeners.heartbeat({ data: '{}' })
      clock.tick(30_000)
      expect(instances).to.have.length(2)

      // Silent for 45s after the last heartbeat: dropped and reconnected
      clock.tick(46_000)
      expect(instances[1].close.called).to.equal(true)
      clock.tick(1000)
      expect(instances).to.have.length(3)
      expect(instances[2].url).to.equal(
        '/ai-assist/projects/proj-1/runs/run-1/stream?since=0'
      )
    } finally {
      clock.restore()
    }
  })

  it('reconnects when the tab becomes visible while the stream is down', function () {
    const clock = sinon.useFakeTimers()
    try {
      const instances = installFakeEventSource()
      connect({
        runId: 'run-1',
        projectId: 'proj-1',
        onEvent: () => {},
        onDone: () => {},
        onError: () => {},
        reconnectDelayMs: 30_000,
      })
      instances[0].onerror(new Event('error'))
      expect(instances).to.have.length(1)

      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })
      document.dispatchEvent(new Event('visibilitychange'))
      expect(instances).to.have.length(2)
    } finally {
      clock.restore()
      delete (document as any).visibilityState
    }
  })

  it('skips events already seen after a reconnect', function () {
    const instances = installFakeEventSource()
    const onEvent = sinon.spy()
    connect({
      runId: 'run-1',
      projectId: 'proj-1',
      onEvent,
      onDone: () => {},
      onError: () => {},
    })
    instances[0].onmessage({
      data: JSON.stringify({ seq: 3, event: { type: 'text', text: 'a' } }),
    })
    instances[0].onmessage({
      data: JSON.stringify({ seq: 3, event: { type: 'text', text: 'a' } }),
    })
    instances[0].onmessage({
      data: JSON.stringify({ seq: 2, event: { type: 'text', text: 'old' } }),
    })

    expect(onEvent.callCount).to.equal(1)
  })

  it('does not reconnect after the cleanup function is called', function () {
    const clock = sinon.useFakeTimers()
    try {
      const instances = installFakeEventSource()
      const close = connect({
        runId: 'run-1',
        projectId: 'proj-1',
        onEvent: () => {},
        onDone: () => {},
        onError: () => {},
        reconnectDelayMs: 10,
      })

      instances[0].onerror(new Event('error'))
      close()
      clock.tick(1000)

      expect(instances).to.have.length(1)
    } finally {
      clock.restore()
    }
  })

  it('clears stale detached run from storage when followDetachedRun is called with empty transcript', function () {
    setDetachedRun('proj-1', 'chat-1', {
      runId: 'run-stale',
      startedAt: Date.now(),
    })
    expect(getDetachedRuns('proj-1')).to.have.property('chat-1')

    const result = followDetachedRun({
      projectId: 'proj-1',
      chatId: 'chat-1',
      runId: 'run-stale',
      startedAt: Date.now(),
      transcript: [],
      mode: 'manual',
    })

    expect(result).to.equal(false)
    expect(getDetachedRuns('proj-1')).to.not.have.property('chat-1')
  })

  it('leaves no tool card pending in a chat whose run is gone', async function () {
    const instances = installFakeEventSource()
    fakeFetch.resolves({ ok: false, status: 404 })
    followDetachedRun({
      projectId: 'proj-1',
      chatId: 'chat-gone',
      runId: 'run-gone',
      startedAt: Date.now(),
      transcript: [{ id: 'u0', role: 'user', text: 'hi' }],
      mode: 'manual',
    })
    instances[0].onmessage({
      data: JSON.stringify({
        seq: 1,
        event: { type: 'toolCallStarted', id: 'c1', name: 'read_file', args: {} },
      }),
    })
    instances[0].onerror(new Event('error'))
    await new Promise(resolve => setTimeout(resolve, 0))

    const reply = loadConversation('proj-1', 'chat-gone').at(-1) as any
    expect(reply.toolCalls[0].result.status).to.equal('stopped')
    expect(reply.blocks[0].call.result.status).to.equal('stopped')
  })
})
