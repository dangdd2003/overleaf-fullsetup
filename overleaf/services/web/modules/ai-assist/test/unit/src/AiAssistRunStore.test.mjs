import { describe, it, beforeEach } from 'vitest'
import { expect } from 'chai'
import { AiAssistRunStore } from '../../../app/src/AiAssistRunStore.mjs'
import { fakeRedis } from './helpers/fakeRunRedis.mjs'

describe('AiAssistRunStore mode support', () => {
  let store

  beforeEach(() => {
    store = new AiAssistRunStore(fakeRedis())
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
  const DAY = 24 * 3600
  const seqKey = 'ai-assist:run:run_1:seq'
  const eventsKey = 'ai-assist:run:run_1:events'
  let redis
  let store

  beforeEach(async () => {
    redis = fakeRedis()
    store = new AiAssistRunStore(redis)
    await store.createRun({ runId: 'run_1', projectId: 'p', userId: 'u' })
    redis.expireCalls.length = 0
  })

  it('sets the expiry of the events once, with the first one', async () => {
    await store.appendEvent('run_1', { type: 'text', text: 'one' })
    await store.appendEvent('run_1', { type: 'text', text: 'two' })
    expect(redis.expireCalls).to.deep.equal([
      { key: seqKey, ttl: 7 * DAY },
      { key: eventsKey, ttl: 7 * DAY },
    ])
    expect(await store.getEvents('run_1', 1)).to.deep.equal([
      { seq: 2, event: { type: 'text', text: 'two' } },
    ])
  })

  it.each(['done', 'stopped', 'error'])(
    'keeps the events of a run that is %s as long as its record',
    async status => {
      await store.appendEvent('run_1', { type: 'turnFinished' })
      redis.expireCalls.length = 0
      await store.updateStatus('run_1', status)
      expect(redis.expireCalls).to.deep.equal([])
      expect((await store.getRun('run_1')).status).to.equal(status)
      expect(await store.getActiveRuns()).to.deep.equal([])
      expect(await store.getActiveRunsForUser('u')).to.deep.equal([])
    }
  )

  it('finds every event of a run the version before this one was writing', async () => {
    // It numbered and stored in two steps: number 2 was lost between them, and
    // 5 was stored before 4
    redis.lists.set('ai-assist:run:r1:events', [1, 3, 5, 4, 6].map(seq =>
      JSON.stringify({ seq, event: { type: 'text', text: String(seq) } })
    ))
    const after = async since =>
      (await store.getEvents('r1', since)).map(({ seq }) => seq).sort()
    expect(await after(3)).to.deep.equal([4, 5, 6])
    expect(await after(4)).to.deep.equal([5, 6])
    expect(await after(5)).to.deep.equal([6])
  })

  it('does not bring back a purged run when its last writes land', async () => {
    await store.appendEvent('run_1', { type: 'text', text: 'hi' })
    await store.purgeUserRuns('u')

    await store.setPhase('run_1', 'idle')
    await store.removeWatcher('run_1')
    await store.touchHeartbeat('run_1', 0)
    await store.appendEvent('run_1', { type: 'turnFinished' })
    await store.updateStatus('run_1', 'stopped')

    expect(await store.getRun('run_1')).to.equal(null)
    expect(await store.hasEvents('run_1')).to.equal(false)
  })

  it('rejects an event that Redis did not store', async () => {
    redis.aiRunAppend = async () => {
      throw new Error('OOM command not allowed')
    }
    const err = await store
      .appendEvent('run_1', { type: 'text', text: 'hi' })
      .catch(e => e)
    expect(err).to.be.instanceOf(Error)
    expect(err.message).to.match(/OOM/)
  })
})
