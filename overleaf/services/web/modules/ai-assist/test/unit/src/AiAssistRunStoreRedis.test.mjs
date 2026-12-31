import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import redis from '@overleaf/redis-wrapper'
import { AiAssistRunStore } from '../../../app/src/AiAssistRunStore.mjs'

const host = process.env.AI_RUN_STORE_TEST_REDIS_HOST
const DAY = 24 * 3600
const KEY = 'ai-assist:run:r1'
const LOCK = 'ai-assist:chat-run:p:u:c'

// Opt in against disposable Redis only; this suite clears DB 14.
describe.skipIf(!host)('AiAssistRunStore scripts on real Redis', () => {
  let client
  let store

  beforeAll(() => {
    client = redis.createClient({ host, port: 6379, db: 14 })
  })

  afterAll(async () => {
    await client.flushdb()
    client.disconnect()
  })

  beforeEach(async () => {
    await client.flushdb()
    store = new AiAssistRunStore(client)
    await store.createRun({ runId: 'r1', projectId: 'p', userId: 'u' })
  })

  it('numbers concurrent events in the order they are stored', async () => {
    const texts = Array.from({ length: 200 }, (_, i) => `é "${i}"\n`)
    const seqs = await Promise.all(
      texts.map(text => store.appendEvent('r1', { type: 'text', text }))
    )
    expect(seqs).toEqual(texts.map((_, i) => i + 1))
    const events = await store.getEvents('r1')
    expect(events.map(({ seq }) => seq)).toEqual(seqs)
    expect(events.map(({ event }) => event.text)).toEqual(texts)
    expect((await store.getEvents('r1', 198)).map(({ seq }) => seq)).toEqual([
      199, 200,
    ])
  })

  it('publishes what it stores', async () => {
    const subscriber = client.duplicate()
    try {
      await subscriber.subscribe(`${KEY}:channel`)
      const message = new Promise(resolve =>
        subscriber.once('message', (_channel, payload) => resolve(payload))
      )
      await store.appendEvent('r1', { type: 'text', text: 'hi' })
      expect(JSON.parse(await message)).toEqual({
        seq: 1,
        event: { type: 'text', text: 'hi' },
      })
    } finally {
      subscriber.disconnect()
    }
  })

  it('keeps the events of a finished run as long as its record', async () => {
    // Only the panel saves a reply to the chat history, so a run that ended
    // with the panel closed has its reply in these events and nowhere else
    await store.appendEvent('r1', { type: 'text', text: 'hi' })
    await store.updateStatus('r1', 'error', { message: 'no' })
    for (let i = 0; i < 40; i++) await store.appendEvent('r1', { type: 'x' })
    for (const key of [`${KEY}:events`, `${KEY}:seq`]) {
      expect(await client.ttl(key)).toBeGreaterThan(6 * DAY)
    }
    expect(await client.ttl(KEY)).toBeGreaterThan(6 * DAY)
    const run = await store.getRun('r1')
    expect(run.status).toBe('error')
    expect(JSON.parse(run.error)).toEqual({ message: 'no' })
    expect(await store.getActiveRuns()).toEqual([])
    expect(await store.getActiveRunsForUser('u')).toEqual([])
  })

  it('finishes a stale run only once', async () => {
    const claim = () =>
      store._finish('r1', 'interrupted', null, { onlyIfActive: true })
    expect(await Promise.all([claim(), claim()])).toEqual([true, false])
    await store.updateStatus('r1', 'done')
    expect((await store.getRun('r1')).status).toBe('done')
  })

  it('leaves no key behind when a purged run writes on', async () => {
    await store.appendEvent('r1', { type: 'text', text: 'hi' })
    await store.purgeUserRuns('u')
    await store.setPhase('r1', 'idle')
    await store.setMode('r1', 'plan')
    await store.requestStop('r1')
    await store.addWatcher('r1')
    await store.removeWatcher('r1')
    await store.setZeroSince('r1', 1)
    await store.touchHeartbeat('r1', 0)
    await store.setPendingApproval('r1', { id: 'a' })
    await store.clearPendingApproval('r1')
    await store.appendEvent('r1', { type: 'turnFinished' })
    await store.updateStatus('r1', 'running')
    await store.updateStatus('r1', 'stopped')
    expect(await client.keys('*')).toEqual([])
  })

  it('reads a record that is gone as a stop', async () => {
    expect(await store.isStopRequested('r1')).toBe(false)
    await store.requestStop('r1')
    expect(await store.isStopRequested('r1')).toBe(true)
    await client.flushdb()
    expect(await store.isStopRequested('r1')).toBe(true)
  })

  it('counts watchers, never below zero, and runs the orphan clock at zero', async () => {
    await store.removeWatcher('r1')
    expect(await store.getWatcherCount('r1')).toBe(0)
    expect(await store.addWatcher('r1')).toBe(1)
    expect(await store.addWatcher('r1', { follower: true })).toBe(1)
    expect(await store.removeWatcher('r1')).toBe(0)
    expect((await store.getRun('r1')).zeroSince).toBe('')
    expect(await store.removeWatcher('r1', { follower: true })).toBe(0)
    expect(Number((await store.getRun('r1')).zeroSince)).toBeGreaterThan(0)
  })

  it('clears an approval without undoing a final status', async () => {
    await store.setPendingApproval('r1', { id: 'a' })
    expect((await store.getRun('r1')).status).toBe('awaitingApproval')
    await store.clearPendingApproval('r1')
    expect((await store.getRun('r1')).status).toBe('running')
    await store.updateStatus('r1', 'done')
    await store.clearPendingApproval('r1')
    expect((await store.getRun('r1')).status).toBe('done')
  })

  it('holds a chat lock while the lease is renewed, and lets it lapse otherwise', async () => {
    expect(await store.acquireChatRunLock('p', 'u', 'c', 'r1')).toBe(true)
    expect(await store.acquireChatRunLock('p', 'u', 'c', 'r2')).toBe(false)
    await client.expire(LOCK, 5)
    await store.renewOwnerLease()
    expect(await client.ttl(LOCK)).toBeGreaterThan(50)

    // The process died: another one can take the chat once the lock lapses
    const other = new AiAssistRunStore(client)
    await client.pexpire(LOCK, 1)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(await other.acquireChatRunLock('p', 'u', 'c', 'r3')).toBe(true)
    await store.renewOwnerLease()
    await store.releaseChatRunLock('p', 'u', 'c', 'r1')
    expect(await client.get(LOCK)).toBe('r3')
    await other.releaseChatRunLock('p', 'u', 'c', 'r3')
    expect(await client.exists(LOCK)).toBe(0)
  })

  it('works again after Redis lost its scripts', async () => {
    await store.appendEvent('r1', { type: 'text', text: 'one' })
    await client.script('flush')
    expect(await store.appendEvent('r1', { type: 'text', text: 'two' })).toBe(2)
  })
})
