import { describe, it, beforeEach, afterEach, vi } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'
import Settings from '@overleaf/settings'
import '../../../app/src/ModuleSettings.mjs'
import {
  AiAssistRunStore,
  OWNER_LEASE_TTL_SECONDS,
  ORPHAN_GRACE_MS,
  OWNER_LEASE_RENEW_MS,
} from '../../../app/src/AiAssistRunStore.mjs'
import { AiAssistRunManager } from '../../../app/src/AiAssistRunManager.mjs'
import { AiAssistRunReaper } from '../../../app/src/AiAssistRunReaper.mjs'
import { fakeRedis } from './helpers/fakeRunRedis.mjs'

describe('AiAssistRunStore owner lease and durable stop', function () {
  let redis
  let store

  beforeEach(function () {
    redis = fakeRedis()
    store = new AiAssistRunStore(redis)
  })

  it('writes a final status that Redis refused, after the last run', async function () {
    await store.createRun({ runId: 'r1', projectId: 'p', userId: 'u' })
    const finish = sinon.stub(redis, 'aiRunFinish').rejects(new Error('down'))
    await store.updateStatus('r1', 'done').catch(() => {})
    expect((await store.getRun('r1')).status).to.equal('running')

    vi.useFakeTimers()
    const manager = new AiAssistRunManager({ store })
    try {
      manager._ensureLeaseTimer()
      await vi.advanceTimersByTimeAsync(OWNER_LEASE_RENEW_MS)
      finish.restore()
      await vi.advanceTimersByTimeAsync(OWNER_LEASE_RENEW_MS)
      expect((await store.getRun('r1')).status).to.equal('done')
      // Nothing is left to write
      await vi.advanceTimersByTimeAsync(OWNER_LEASE_RENEW_MS)
      expect(manager._leaseTimer).to.equal(null)
    } finally {
      manager._stopLeaseTimer()
      vi.useRealTimers()
    }
  })

  it('records the owner, and reports its lease alive only while the lease is held', async function () {
    await store.createRun({ runId: 'r1', projectId: 'p', userId: 'u', ownerId: 'owner_a' })
    expect((await store.getRun('r1')).ownerId).to.equal('owner_a')
    expect(redis.expireCalls).to.deep.include({
      key: 'ai-assist:run:r1',
      ttl: 7 * 24 * 3600, // seven days of run retention
    })

    expect(await store.isOwnerAlive('owner_a')).to.be.false
    await store.renewOwnerLease('owner_a')
    expect(await store.isOwnerAlive('owner_a')).to.be.true
    expect(redis.setCalls.at(-1)).to.deep.equal({
      key: 'ai-assist:owner:owner_a',
      value: '1',
      args: ['EX', OWNER_LEASE_TTL_SECONDS],
    })
  })

  it('renews the locks of its chats with the lease, until they are released', async function () {
    await store.acquireChatRunLock('p', 'u', 'c1', 'r1')
    await store.acquireChatRunLock('p', 'u', 'c2', 'r2')
    await store.releaseChatRunLock('p', 'u', 'c2', 'r2')
    redis.setCalls.length = 0

    await store.renewOwnerLease('owner_a')

    expect(redis.setCalls.map(({ key }) => key)).to.deep.equal([
      'ai-assist:owner:owner_a',
      'ai-assist:chat-run:p:u:c1',
    ])
    // The lock lapses with the lease when the process dies
    expect(redis.setCalls[1].args).to.deep.equal(['EX', OWNER_LEASE_TTL_SECONDS])
  })

  it('leaves alone a chat lock that another run has taken', async function () {
    const key = 'ai-assist:chat-run:p:u:c1'
    await store.acquireChatRunLock('p', 'u', 'c1', 'r1')
    redis.strings.set(key, 'r2')
    await store.renewOwnerLease('owner_a')
    await store.releaseChatRunLock('p', 'u', 'c1', 'r1')
    expect(redis.strings.get(key)).to.equal('r2')
    expect(await store.acquireChatRunLock('p', 'u', 'c1', 'r3')).to.be.false
  })

  it('keeps a stop requested in the run record', async function () {
    await store.createRun({ runId: 'r2', projectId: 'p', userId: 'u' })
    expect(await store.isStopRequested('r2')).to.be.false
    await store.requestStop('r2')
    expect(await store.isStopRequested('r2')).to.be.true
  })

  it('stops a run whose record is gone, as nobody can see or stop it any more', async function () {
    await store.createRun({ runId: 'r2', projectId: 'p', userId: 'u' })
    expect(await store.isStopRequested('r2')).to.be.false
    // Redis came back from a backup taken before the run started
    redis.hashes.clear()
    expect(await store.isStopRequested('r2')).to.be.true
  })

  it('writes the final status of a run that ended while Redis was down', async function () {
    await store.createRun({ runId: 'r1', projectId: 'p', userId: 'u', ownerId: 'owner_a' })
    const finish = redis.aiRunFinish
    redis.aiRunFinish = async () => { throw new Error('Reached the max retries per request limit') }
    let failure
    await store.updateStatus('r1', 'done').catch(err => { failure = err })
    expect(failure).to.be.an('error')
    redis.aiRunFinish = finish

    // The process still has other runs, so its lease never lapses
    await store.renewOwnerLease('owner_a')
    expect((await store.getRun('r1')).status).to.equal('done')
    expect(await store.getActiveRunsForUser('u')).to.deep.equal([])
  })

  it('ends the runs of a two-day-old backup, whether or not their owner id is alive', async function () {
    const twoDaysAgo = Date.now() - 2 * 24 * 3600 * 1000
    for (const [runId, ownerId] of [['dead', 'owner_old'], ['same', 'owner_a']]) {
      await store.createRun({ runId, projectId: 'p', userId: 'u', ownerId })
      Object.assign(redis.hashes.get(`ai-assist:run:${runId}`), {
        heartbeat: String(twoDaysAgo), createdAt: String(twoDaysAgo), watchers: '1',
      })
    }
    await store.renewOwnerLease('owner_a')
    await store.reconcileStaleRuns()
    expect((await store.getRun('same')).status).to.equal('interrupted')
    redis.hashes.get('ai-assist:run:dead').ownerMissingSince =
      String(Date.now() - ORPHAN_GRACE_MS - 1)
    await store.reconcileStaleRuns()
    expect((await store.getRun('dead')).status).to.equal('error')
    expect(await store.getActiveRuns()).to.deep.equal([])
  })

  it('stores the phase a run is in', async function () {
    await store.createRun({ runId: 'r3', projectId: 'p', userId: 'u' })
    await store.setPhase('r3', 'tool:read_file')
    const run = await store.getRun('r3')
    expect(run.phase).to.equal('tool:read_file')
    expect(Number(run.phaseSince)).to.be.greaterThan(0)
  })

  it('marks a run orphaned only after its owner lease has been gone past the grace', async function () {
    const now = Date.now()
    vi.useFakeTimers({ now })
    try {
      await store.createRun({ runId: 'r4', projectId: 'p', userId: 'u', ownerId: 'owner_gone' })

      // First sight of the missing lease: the clock starts, nothing is marked
      await store.reconcileStaleRuns()
      expect((await store.getRun('r4')).status).to.equal('running')

      vi.setSystemTime(now + ORPHAN_GRACE_MS - 1000)
      await store.reconcileStaleRuns()
      expect((await store.getRun('r4')).status).to.equal('running')

      vi.setSystemTime(now + ORPHAN_GRACE_MS + 1000)
      const acted = await store.reconcileStaleRuns()
      expect(acted).to.deep.equal(['r4'])
      const run = await store.getRun('r4')
      expect(run.status).to.equal('error')
      const events = await store.getEvents('r4')
      expect(events.map(e => e.event.type)).to.include('error')
      expect(events.find(e => e.event.type === 'error').event.code).to.equal('runOrphaned')
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a run alone while its owner lease is held, however stale its watchers', async function () {
    await store.createRun({ runId: 'r5', projectId: 'p', userId: 'u', ownerId: 'owner_live' })
    await store.renewOwnerLease('owner_live')
    await store.addWatcher('r5')
    expect(await store.reconcileStaleRuns()).to.deep.equal([])
    expect((await store.getRun('r5')).status).to.equal('running')
  })
})

describe('AiAssistRunReaper hardening', function () {
  let origGrace
  let origHeartbeat

  beforeEach(function () {
    origGrace = Settings.aiAssist?.orphanGraceSeconds
    origHeartbeat = Settings.aiAssist?.heartbeatStaleSeconds
    if (Settings.aiAssist) {
      Settings.aiAssist.orphanGraceSeconds = 300
      Settings.aiAssist.heartbeatStaleSeconds = 1800
    }
  })

  afterEach(function () {
    vi.useRealTimers()
    if (Settings.aiAssist) {
      Settings.aiAssist.orphanGraceSeconds = origGrace
      Settings.aiAssist.heartbeatStaleSeconds = origHeartbeat
    }
  })

  it('does not stop a run whose owner is gone; orphan reconciliation handles it', async function () {
    const control = { publish: sinon.stub().resolves() }
    const store = {
      getActiveRuns: sinon.stub().resolves(['r-dead']),
      getRun: sinon.stub().resolves({
        runId: 'r-dead',
        status: 'running',
        watchers: 1,
        ownerId: 'owner_dead',
      }),
      isOwnerAlive: sinon.stub().resolves(false),
      setZeroSince: sinon.stub().resolves(),
      clearZeroSince: sinon.stub().resolves(),
      reconcileStaleRuns: sinon.stub().resolves([]),
    }
    const reaper = new AiAssistRunReaper({ store, control })
    await reaper.sweepOnce()
    expect(control.publish.called).to.be.false
    expect(store.reconcileStaleRuns.calledOnce).to.be.true
  })

  it('gives up a sweep that hangs after 25 seconds, and runs the next one', async function () {
    vi.useFakeTimers()
    const store = {
      getActiveRuns: sinon.stub().returns(new Promise(() => {})),
      reconcileStaleRuns: sinon.stub().resolves([]),
    }
    const reaper = new AiAssistRunReaper({ store, control: { publish: sinon.stub() } })

    // The timed-out sweep rejects; the interval logs it
    const first = reaper.sweepOnce().catch(err => err)
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await first).to.be.an('error')
    expect(reaper._sweeping).to.be.false

    store.getActiveRuns = sinon.stub().resolves([])
    await reaper.sweepOnce()
    expect(store.getActiveRuns.calledOnce).to.be.true
  })
})
