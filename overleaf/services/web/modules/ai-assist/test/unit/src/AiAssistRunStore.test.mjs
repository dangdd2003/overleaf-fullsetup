import { describe, it, beforeEach } from 'vitest'
import { expect } from 'chai'
import { AiAssistRunStore } from '../../../app/src/AiAssistRunStore.mjs'

describe('AiAssistRunStore mode support', () => {
  let mockRedis
  let store

  beforeEach(() => {
    const data = new Map()
    mockRedis = {
      hset: async (key, fieldOrObj, val) => {
        let entry = data.get(key) || {}
        if (typeof fieldOrObj === 'object') {
          entry = { ...entry, ...fieldOrObj }
        } else {
          entry[fieldOrObj] = val
        }
        data.set(key, entry)
      },
      hgetall: async key => data.get(key) || {},
      hget: async (key, field) => (data.get(key) || {})[field] ?? null,
      hincrby: async (key, field, by) => {
        const entry = data.get(key) || {}
        entry[field] = String(Number(entry[field] || 0) + by)
        data.set(key, entry)
        return Number(entry[field])
      },
      sadd: async () => {},
      srem: async () => {},
      expire: async () => {},
      eval: async (_lua, _numKeys, key, status, heartbeat) => {
        const entry = data.get(key) || {}
        if (entry.status === 'awaitingApproval') entry.status = status
        entry.pendingApproval = ''
        entry.heartbeat = heartbeat
        data.set(key, entry)
        return 1
      },
    }
    store = new AiAssistRunStore(mockRedis)
  })

  it('stores and retrieves mode on createRun', async () => {
    await store.createRun({
      runId: 'run_123',
      projectId: 'proj_1',
      userId: 'user_1',
      mode: 'plan',
    })

    const run = await store.getRun('run_123')
    expect(run).to.not.be.null
    expect(run.mode).to.equal('plan')
  })

  it('defaults mode to manual when omitted on createRun', async () => {
    await store.createRun({
      runId: 'run_def',
      projectId: 'proj_1',
      userId: 'user_1',
    })

    const run = await store.getRun('run_def')
    expect(run.mode).to.equal('manual')
  })

  it('updates mode via setMode', async () => {
    await store.createRun({
      runId: 'run_456',
      projectId: 'proj_1',
      userId: 'user_1',
      mode: 'manual',
    })

    await store.setMode('run_456', 'acceptEdits')
    const run = await store.getRun('run_456')
    expect(run.mode).to.equal('acceptEdits')
  })

  it('keeps the orphan clock stopped while a follower is left', async () => {
    await store.createRun({ runId: 'run_f', projectId: 'p', userId: 'u' })
    await store.addWatcher('run_f')
    await store.addWatcher('run_f', { follower: true })
    await store.removeWatcher('run_f')

    let run = await store.getRun('run_f')
    expect(Number(run.watchers)).to.equal(0)
    expect(Number(run.followers)).to.equal(1)
    expect(run.zeroSince).to.equal('')
    expect(await store.getWatcherCount('run_f')).to.equal(0)

    await store.removeWatcher('run_f', { follower: true })
    run = await store.getRun('run_f')
    expect(Number(run.followers)).to.equal(0)
    expect(Number(run.zeroSince)).to.be.greaterThan(0)
  })
})

describe('AiAssistRunStore event retention', () => {
  it('gives the seq key and events list the run TTL when it writes an event', async () => {
    const expires = []
    const store = new AiAssistRunStore({
      incr: async () => 1,
      rpush: async () => 1,
      publish: async () => 1,
      hincrby: async () => 1,
      hset: async () => 1,
      expire: async (key, ttl) => {
        expires.push([key, ttl])
        return 1
      },
    })

    await store.appendEvent('run_ttl', { type: 'text', text: 'hi' })

    const seqExpire = expires.find(([key]) => key === 'ai-assist:run:run_ttl:seq')
    const eventsExpire = expires.find(
      ([key]) => key === 'ai-assist:run:run_ttl:events'
    )
    expect(seqExpire?.[1]).to.be.above(0)
    expect(eventsExpire?.[1]).to.equal(seqExpire[1])
  })

  it('batches rpush, publish, and periodic expire through pipeline when available', async () => {
    const calls = []
    let seq = 0
    const makePipeline = () => {
      const pipe = {
        rpush: (...args) => (calls.push(['rpush', ...args]), pipe),
        publish: (...args) => (calls.push(['publish', ...args]), pipe),
        expire: (...args) => (calls.push(['expire', ...args]), pipe),
        exec: async () => (calls.push(['exec']), []),
      }
      return pipe
    }
    const store = new AiAssistRunStore({
      incr: async () => ++seq,
      pipeline: makePipeline,
      hset: async () => 1,
    })

    await store.appendEvent('run_pipe', { type: 'text', text: 'first' })
    expect(calls.map(c => c[0])).to.deep.equal([
      'rpush',
      'publish',
      'expire',
      'expire',
      'exec',
    ])

    calls.length = 0
    await store.appendEvent('run_pipe', { type: 'text', text: 'second' })
    expect(calls.map(c => c[0])).to.deep.equal(['rpush', 'publish', 'exec'])
  })

  it.each([
    ['a failed command', [[null, 1], [new Error('OOM command not allowed'), null]], /OOM/],
    ['a pipeline that did not run', null, /could not be stored/],
  ])('rejects an event lost to %s', async (_case, results, message) => {
    const pipe = {
      rpush: () => pipe,
      publish: () => pipe,
      expire: () => pipe,
      exec: async () => results,
    }
    const store = new AiAssistRunStore({
      incr: async () => 1,
      pipeline: () => pipe,
      hset: async () => 1,
    })
    const err = await store
      .appendEvent('run_lost', { type: 'text', text: 'hi' })
      .catch(e => e)
    expect(err).to.be.instanceOf(Error)
    expect(err.message).to.match(message)
  })
})
