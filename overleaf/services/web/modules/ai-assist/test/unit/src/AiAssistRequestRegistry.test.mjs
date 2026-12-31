import { rejects } from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { providerFetch } from '../../../app/src/connectors/ConnectorFetch.mjs'
import control from '../../../app/src/AiAssistRunControl.mjs'
import { setImmediate as tick } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import registry, {
  AiAssistRequestRegistry,
} from '../../../app/src/AiAssistRequestRegistry.mjs'
import { AiAssistRunControl } from '../../../app/src/AiAssistRunControl.mjs'

// Shared in-memory Redis subset: no worker has access to another worker's
// controllers. Cross-worker cancellation must pass through the control channel.
function redis() {
  const data = new Map()
  const owners = new Map()
  const events = new EventEmitter()
  const client = {
    on: events.on.bind(events),
    removeListener: events.removeListener.bind(events),
    subscribe() {},
    unsubscribe() {},
    publish(channel, payload) {
      events.emit('message', channel, payload)
    },
    get: key => data.get(key),
    set: (key, value) => data.set(key, value),
    mget: (...keys) => keys.map(key => data.get(key)),
    zrangebyscore: (_, min) =>
      [...owners.keys()].filter(key => owners.get(key) >= min),
    multi() {
      return {
        set(key, value, mode, ttl) {
          expect([mode, ttl]).toEqual(['EX', 60])
          data.set(key, value)
          return this
        },
        zadd(_, score, owner) {
          owners.set(owner, score)
          return this
        },
        zremrangebyscore() {
          return this
        },
        expire() {
          return this
        },
        del(key) {
          data.delete(key)
          return this
        },
        zrem(_, owner) {
          owners.delete(owner)
          return this
        },
        exec() {},
      }
    },
  }
  return client
}

const signal = new AbortController().signal
const url = new URL('https://example.org/secret-path?key=secret-key')
const options = {
  trustedEndpoint: true,
  aiModel: 'example-model',
  body: 'secret-body',
  headers: { Authorization: 'secret-header' },
}

describe('AI request monitor', () => {
  let admin, worker, close
  beforeEach(async () => {
    const client = redis()
    const gate = { isClosed: async () => false }
    const a = new AiAssistRunControl({ clientFactory: () => client, gate })
    const b = new AiAssistRunControl({ clientFactory: () => client, gate })
    admin = new AiAssistRequestRegistry()
    worker = registry
    const cleanups = []
    for (const [monitor, control, owner] of [
      [admin, a, 'one'],
      [worker, b, 'two'],
    ]) {
      cleanups.push(monitor.start(control, owner))
      cleanups.push(
        await control.start({ onStopRequests: id => monitor.stopLocal(id) })
      )
    }
    close = () => Promise.all(cleanups.map(stop => stop()))
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await close()
  })

  it('returns current user metadata and counts calls, not waiting runs', async () => {
    const { default: monitor } =
      await import('../../../app/src/AiAssistMonitorController.mjs')
    const { User } = await import('../../../../../app/src/models/User.mjs')
    const uid = '607f1f77bcf86cd799439099'
    const user = { _id: uid, email: 'person@example.org' }
    vi.spyOn(User, 'find').mockReturnValue({
      lean: () => ({ exec: async () => [user] }),
    })
    vi.spyOn(control, 'requestsClosed').mockResolvedValue(false)
    const res = {
      set: vi.fn(),
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
      sendStatus: vi.fn(),
    }
    await worker.operation(uid, 'chat', signal, async () => {
      const first = worker.openCall(url, options)
      const second = worker.openCall(url, { ...options, aiSearch: true })
      await tick()
      await monitor.list({}, res)
      expect(res.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store')
      const data = res.json.mock.calls[0][0]
      expect(data.connections).toBe(2)
      expect(data.requests).toHaveLength(1)
      expect(data.requests[0].user).toBe(user.email)
      expect(data.requests[0].children[1].feature).toBe('web_search')
      await monitor.stop(
        { params: { requestId: data.requests[0].requestId } },
        res
      )
      expect(res.status).toHaveBeenCalledWith(202)
      expect(first.signal.aborted && second.signal.aborted).toBe(true)
      first.finish()
      second.finish()
      await monitor.stop({ params: { requestId: 'invalid' } }, res)
      expect(res.sendStatus).toHaveBeenCalledWith(404)
    })
  })

  it('lists sanitized requests and stops a single remote call without its sibling', async () => {
    await worker.operation('user1', 'chat', signal, async parent => {
      const call = worker.openCall(url, options)
      const count = worker.openCall(
        new URL('/messages/count_tokens', url),
        options
      )
      call.streaming()
      await tick()
      const [row] = await admin.list()
      expect(row).toMatchObject({
        user: 'user1',
        hostname: 'example.org',
        model: 'example-model',
        status: 'streaming',
      })
      expect(row.children.map(c => c.feature)).toEqual(['chat', 'tokens'])
      expect(JSON.stringify(row)).not.toContain('secret')
      expect(await admin.stop(row.children[1].requestId)).toBe(true)
      expect(count.signal.aborted).toBe(true)
      expect(parent.aborted).toBe(false)
      expect(call.signal.aborted).toBe(false)
      count.finish()
      call.finish()
      await tick()
      expect(await admin.stop(row.children[1].requestId)).toBe(false)
    })
    await tick()
    expect(await admin.list()).toEqual([])
  })

  it('keeps an HTTP call registered after headers and cuts its body on remote stop', async () => {
    vi.spyOn(control, 'requestsClosed').mockResolvedValue(false)
    const server = http.createServer((req, res) => {
      res.writeHead(200)
      res.write('partial reply')
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      await worker.operation('user1', 'writing', signal, async () => {
        const res = await providerFetch(
          `http://provider.test:${server.address().port}/stream`,
          {
            lookup: (_, opts, cb) =>
              opts.all
                ? cb(null, [{ address: '127.0.0.1', family: 4 }])
                : cb(null, '127.0.0.1', 4),
          }
        )
        const reading = rejects(res.text(), { code: 'aborted' })
        await tick()
        const [row] = await admin.list()
        expect(row.children[0].status).toBe('streaming')
        await admin.stop(row.children[0].requestId)
        await reading
      })
      await vi.waitFor(async () => expect(await admin.list()).toEqual([]))
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it('tracks a detached approval wait until the run has stopped', async () => {
    const deferred = Promise.withResolvers()
    const stop = vi.fn()
    await worker.operation('user1', 'suggest-fix', signal, async () => {
      worker.phase('approval')
      worker.followRun(deferred.promise, stop)
    })
    await tick()
    const [row] = await admin.list()
    expect(row).toMatchObject({ status: 'approval', children: [] })
    await admin.stop(row.requestId)
    await tick()
    expect(stop).toHaveBeenCalledOnce()
    expect((await admin.list())[0].status).toBe('stopping')
    deferred.resolve()
    await deferred.promise
    await tick()
    expect(await admin.list()).toEqual([])
  })

  it('stops all current workers, including retry waits, without closing admissions', async () => {
    await admin.operation('user1', 'chat', signal, async first => {
      await worker.operation('user2', 'completion', signal, async second => {
        worker.editorFeature('texgpt')
        worker.phase('retry:2')
        await tick()
        const rows = await admin.list()
        expect(rows).toHaveLength(2)
        expect(rows.find(row => row.user === 'user2')).toMatchObject({
          feature: 'texgpt',
          status: 'retrying',
          attempt: 3,
        })
        await admin.stop()
        expect(first.aborted && second.aborted).toBe(true)
      })
    })
    expect(await admin.control.requestsClosed()).toBe(false)
    await worker.operation('user3', 'chat', signal, async fresh =>
      expect(fresh.aborted).toBe(false)
    )
  })

  it('drops stale workers and cleans up failed operations', async () => {
    await rejects(
      worker.operation('user', 'test', signal, async () => {
        await tick()
        expect(await admin.list()).toHaveLength(1)
        const now = Date.now()
        vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)
        expect(await admin.list()).toEqual([])
        throw new Error('test failure')
      }),
      /test failure/
    )
    await tick()
    expect(worker.active.size).toBe(0)
  })
})
