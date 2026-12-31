import crypto from 'node:crypto'
import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'
import { normalizeMode } from './AiAssistModePolicy.mjs'

const RUN_TTL_SECONDS = 7 * 24 * 3600 // 7 days retention
const MAX_HEARTBEAT_ENTRIES = 10_000
const ACTIVE_RUNS_KEY = 'ai-assist:active-runs'

// Each process owns its runs under a random id and keeps a short lease alive
// while it has runs. A run whose owner lease is gone was driven by a process
// that is no longer there, whatever its heartbeat or watcher counts say.
export const OWNER_ID = `owner_${crypto.randomUUID()}`
export const OWNER_LEASE_TTL_SECONDS = 60
export const OWNER_LEASE_RENEW_MS = 20_000
// Grace after the lease is first seen missing before a run is marked orphaned
export const ORPHAN_GRACE_MS = 90_000

export const TERMINAL_STATUSES = ['done', 'stopped', 'error', 'interrupted']

// ioredis sends each script by its hash. None of them brings back a run record
// that has expired or was purged: it would never expire again.
const SCRIPTS = {
  aiRunSet: {
    numberOfKeys: 1,
    lua: `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], unpack(ARGV))
return 1`,
  },
  // The sequence number is the event's place in the list. The first event sets
  // the expiry, which outlasts the run record's.
  aiRunAppend: {
    numberOfKeys: 3,
    lua: `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
local seq = redis.call('INCR', KEYS[2])
local payload = '{"seq":' .. seq .. ',"event":' .. ARGV[2] .. '}'
redis.call('RPUSH', KEYS[3], payload)
if seq == 1 then
  redis.call('EXPIRE', KEYS[2], ARGV[3])
  redis.call('EXPIRE', KEYS[3], ARGV[3])
end
redis.call('PUBLISH', ARGV[1], payload)
return seq`,
  },
  // Returns the run's user, or nothing when the run was not finished here. The
  // events keep their expiry: the panel saves the reply to the chat history, so
  // that of a run that ended with the panel closed is nowhere else.
  aiRunFinish: {
    numberOfKeys: 2,
    lua: `
local status = redis.call('HGET', KEYS[1], 'status')
if ARGV[5] == '1' and (not status or status == 'done' or status == 'stopped'
  or status == 'error' or status == 'interrupted') then return nil end
redis.call('SREM', KEYS[2], ARGV[1])
if not status then return nil end
redis.call('HSET', KEYS[1], 'status', ARGV[2], 'heartbeat', ARGV[3])
if ARGV[4] ~= '' then redis.call('HSET', KEYS[1], 'error', ARGV[4]) end
return redis.call('HGET', KEYS[1], 'userId') or ''`,
  },
  // A connection that never finished subscribing must not drive the count below
  // 0, or a later reconnect would look like a watcher that is not there. The
  // orphan clock, which the reaper reads, runs while nobody at all is watching.
  aiRunWatch: {
    numberOfKeys: 1,
    lua: `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
local count = redis.call('HINCRBY', KEYS[1], ARGV[1], ARGV[3])
if count < 0 then
  redis.call('HSET', KEYS[1], ARGV[1], '0')
  return 0
end
if count > 0 then
  redis.call('HSET', KEYS[1], 'zeroSince', '')
elseif (tonumber(redis.call('HGET', KEYS[1], ARGV[2]) or '0') or 0) == 0 then
  redis.call('HSET', KEYS[1], 'zeroSince', ARGV[4])
end
return count`,
  },
  // A local approval may resume and finish the run before this cleanup
  // reaches Redis. Only change status while the approval is still pending,
  // so a late cleanup cannot replace a terminal status with 'running'.
  aiRunClearApproval: {
    numberOfKeys: 1,
    lua: `
local status = redis.call('HGET', KEYS[1], 'status')
if not status then return 0 end
if status == 'awaitingApproval' then
  redis.call('HSET', KEYS[1], 'status', ARGV[1])
end
redis.call('HSET', KEYS[1], 'pendingApproval', '', 'heartbeat', ARGV[2])
return 1`,
  },
  aiLockRelease: {
    numberOfKeys: 1,
    lua: `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`,
  },
  // Takes the lock back when it lapsed and nobody else has it
  aiLockRenew: {
    numberOfKeys: 1,
    lua: `
local holder = redis.call('GET', KEYS[1])
if holder and holder ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return 1`,
  },
}

function withScripts(rclient) {
  for (const [name, script] of Object.entries(SCRIPTS)) {
    rclient.defineCommand?.(name, script)
  }
  return rclient
}

export class AiAssistRunStore {
  constructor(redisClient = null) {
    this._rclient = redisClient && withScripts(redisClient)
    this._lastHeartbeats = new Map()
    // Chat locks of this process's runs: lock key -> run id
    this._chatLocks = new Map()
    // Final statuses Redis did not take: run id -> [status, error]
    this._unfinished = new Map()
  }

  getClient() {
    if (!this._rclient) {
      try {
        this._rclient = withScripts(RedisWrapper.client('ai-assist'))
      } catch (err) {
        return null
      }
    }
    return this._rclient
  }

  _key(runId) {
    return `ai-assist:run:${runId}`
  }

  // The user's own runs in the active index, so a per-user count does not
  // read every user's runs
  _userActiveKey(userId) {
    return `${ACTIVE_RUNS_KEY}:user:${userId}`
  }

  _eventsKey(runId) {
    return `ai-assist:run:${runId}:events`
  }

  _seqKey(runId) {
    return `ai-assist:run:${runId}:seq`
  }

  _channel(runId) {
    return `ai-assist:run:${runId}:channel`
  }

  _ownerKey(ownerId) {
    return `ai-assist:owner:${ownerId}`
  }

  _chatLockKey(projectId, userId, chatId) {
    return `ai-assist:chat-run:${projectId}:${userId}:${chatId}`
  }

  /** Held by renewOwnerLease, so the lock of a process that died lapses with its lease. */
  async acquireChatRunLock(projectId, userId, chatId, runId) {
    if (!chatId) return true
    const rclient = this.getClient()
    if (!rclient) return true
    const key = this._chatLockKey(projectId, userId, chatId)
    const res = await rclient.set(key, runId, 'EX', OWNER_LEASE_TTL_SECONDS, 'NX')
    if (res !== 'OK') return false
    this._chatLocks.set(key, runId)
    return true
  }

  async releaseChatRunLock(projectId, userId, chatId, runId) {
    if (!chatId) return
    const rclient = this.getClient()
    if (!rclient) return
    const key = this._chatLockKey(projectId, userId, chatId)
    if (this._chatLocks.get(key) === runId) this._chatLocks.delete(key)
    await rclient.aiLockRelease(key, runId).catch(() => {})
  }

  async purgeUserRuns(userId, runIds = null) {
    const rclient = this.getClient()
    if (!rclient || !userId) return
    const ids = Array.isArray(runIds)
      ? runIds
      : await this.getActiveRunsForUser(userId)
    const keys = ids.flatMap(runId => [
      this._key(runId),
      this._seqKey(runId),
      this._eventsKey(runId),
    ])
    await Promise.allSettled([
      rclient.unlink(this._userActiveKey(userId), ...keys),
      ...(ids.length ? [rclient.srem(ACTIVE_RUNS_KEY, ...ids)] : []),
    ])
  }

  /**
   * Keeps this process's lease and its chat locks alive, and writes the final
   * statuses still owed: with the lease held, a run left at 'running' would
   * pass for a live one. Called by the run manager while it has runs.
   */
  async renewOwnerLease(ownerId = OWNER_ID) {
    const rclient = this.getClient()
    if (!rclient) return
    await Promise.all([
      rclient.set(this._ownerKey(ownerId), '1', 'EX', OWNER_LEASE_TTL_SECONDS),
      ...Array.from(this._chatLocks, ([key, runId]) =>
        rclient.aiLockRenew(key, runId, OWNER_LEASE_TTL_SECONDS)
      ),
      ...Array.from(this._unfinished, ([runId, [status, error]]) =>
        this._finish(runId, status, error, { onlyIfActive: true })
      ),
    ])
  }

  /** Whether a final status still has to be written by renewOwnerLease. */
  hasUnfinished() {
    return this._unfinished.size > 0
  }

  async isOwnerAlive(ownerId) {
    const rclient = this.getClient()
    if (!rclient || !ownerId) return true
    return Number(await rclient.exists(this._ownerKey(ownerId))) > 0
  }

  async createRun({
    runId,
    projectId,
    userId,
    metadata = {},
    mode = 'manual',
    ownerId = OWNER_ID,
  }) {
    const rclient = this.getClient()
    if (!rclient) return
    const key = this._key(runId)
    const now = Date.now()
    const fields = {
      runId,
      projectId,
      userId,
      ownerId,
      mode: normalizeMode(mode),
      status: 'running',
      heartbeat: String(now),
      createdAt: String(now),
      watchers: '0',
      followers: '0',
      zeroSince: '',
      metadata: JSON.stringify(metadata),
    }
    const multi = rclient.multi()
    multi.hset(key, fields)
    multi.expire(key, RUN_TTL_SECONDS)
    multi.sadd(ACTIVE_RUNS_KEY, runId)
    multi.expire(ACTIVE_RUNS_KEY, RUN_TTL_SECONDS)
    if (userId) {
      const userKey = this._userActiveKey(userId)
      multi.sadd(userKey, runId)
      multi.expire(userKey, RUN_TTL_SECONDS)
    }
    await multi.exec()
  }

  async getRun(runId) {
    const rclient = this.getClient()
    if (!rclient) return null
    const data = await rclient.hgetall(this._key(runId))
    if (!data || Object.keys(data).length === 0) return null
    return {
      ...data,
      mode: normalizeMode(data.mode),
      heartbeat: Number(data.heartbeat || 0),
      createdAt: Number(data.createdAt || 0),
      metadata: data.metadata ? JSON.parse(data.metadata) : {},
    }
  }

  /**
   * A durable stop: written in addition to the control-channel broadcast, so
   * a stop is not lost when the owning process does not hear it. The loop
   * checks it at every step boundary and while it waits.
   */
  async requestStop(runId) {
    const rclient = this.getClient()
    if (!rclient) return
    await rclient.aiRunSet(this._key(runId), 'stopRequested', '1')
  }

  /**
   * Also true when the run's record is gone (purged, or Redis was restored from
   * a backup older than the run): nobody can watch, approve or stop it then.
   */
  async isStopRequested(runId) {
    const rclient = this.getClient()
    if (!rclient) return false
    const [stop, id] = await rclient.hmget(this._key(runId), 'stopRequested', 'runId')
    return stop === '1' || id == null
  }

  /** Where the run is now (provider, tool:<name>, approval, ...), for telemetry. */
  async setPhase(runId, phase) {
    const rclient = this.getClient()
    if (!rclient) return
    await rclient.aiRunSet(
      this._key(runId),
      'phase',
      phase,
      'phaseSince',
      Date.now()
    )
  }

  async setMode(runId, mode) {
    const rclient = this.getClient()
    if (!rclient) return
    await rclient.aiRunSet(
      this._key(runId),
      'mode',
      normalizeMode(mode),
      'heartbeat',
      Date.now()
    )
  }

  async updateStatus(runId, status, error = null) {
    if (TERMINAL_STATUSES.includes(status)) {
      await this._finish(runId, status, error)
      return
    }
    const rclient = this.getClient()
    if (!rclient) return
    await rclient.aiRunSet(
      this._key(runId),
      'status',
      status,
      'heartbeat',
      Date.now(),
      ...(error ? ['error', JSON.stringify(error)] : [])
    )
  }

  /**
   * Gives the run its final status and takes it off the active indexes. With
   * `onlyIfActive`, a run that already has a final status is left alone. A
   * status that Redis does not take is written with the next lease renewal.
   * @returns {Promise<boolean>} whether the status was set
   */
  async _finish(runId, status, error, { onlyIfActive = false } = {}) {
    this._lastHeartbeats.delete(runId)
    const rclient = this.getClient()
    if (!rclient) return false
    this._unfinished.set(runId, [status, error])
    const userId = await rclient.aiRunFinish(
      this._key(runId),
      ACTIVE_RUNS_KEY,
      runId,
      status,
      Date.now(),
      error ? JSON.stringify(error) : '',
      onlyIfActive ? '1' : ''
    )
    this._unfinished.delete(runId)
    if (userId) await rclient.srem(this._userActiveKey(userId), runId)
    return userId != null
  }

  // `watchers` are editors showing the run: they can compile for it.
  // `followers` are panels following a chat that is not on screen: they only
  // keep the run from being reaped as abandoned, the reaper counts both.
  _watchField(follower) {
    return follower ? 'followers' : 'watchers'
  }

  async addWatcher(runId, { follower = false } = {}) {
    return await this._watch(runId, follower, 1)
  }

  async removeWatcher(runId, { follower = false } = {}) {
    return await this._watch(runId, follower, -1)
  }

  async _watch(runId, follower, by) {
    const rclient = this.getClient()
    if (!rclient) return 0
    return await rclient.aiRunWatch(
      this._key(runId),
      this._watchField(follower),
      this._watchField(!follower),
      by,
      Date.now()
    )
  }

  async getWatcherCount(runId) {
    const rclient = this.getClient()
    if (!rclient) return 0
    return Number((await rclient.hget(this._key(runId), 'watchers')) || 0)
  }

  async setZeroSince(runId, ms) {
    const rclient = this.getClient()
    if (!rclient) return
    await rclient.aiRunSet(this._key(runId), 'zeroSince', ms)
  }

  async clearZeroSince(runId) {
    const rclient = this.getClient()
    if (!rclient) return
    await rclient.aiRunSet(this._key(runId), 'zeroSince', '')
  }

  async getActiveRuns() {
    const rclient = this.getClient()
    if (!rclient) return []
    return await rclient.smembers(ACTIVE_RUNS_KEY)
  }

  async getActiveRunsForUser(userId) {
    const rclient = this.getClient()
    if (!rclient || !userId) return []
    return await rclient.smembers(this._userActiveKey(userId))
  }

  async removeActiveRunForUser(userId, runId) {
    const rclient = this.getClient()
    if (!rclient || !userId) return
    await rclient.srem(this._userActiveKey(userId), runId)
  }

  async reconcileStaleRuns({ heartbeatStaleMs = 1800_000 } = {}) {
    const rclient = this.getClient()
    if (!rclient) return []
    const runIds = await rclient.smembers(ACTIVE_RUNS_KEY)
    const acted = []
    const now = Date.now()
    for (const runId of runIds) {
      const run = await this.getRun(runId)
      // A run missing from its hash is already gone; drop it from the index.
      if (!run) { await rclient.srem(ACTIVE_RUNS_KEY, runId); continue }
      const terminal = TERMINAL_STATUSES.includes(run.status)
      if (terminal) { await rclient.srem(ACTIVE_RUNS_KEY, runId); continue }

      // The owner's lease is gone: its process died. Watchers are irrelevant
      // here (their counts have no TTL and may be stale), only the lease counts.
      if (run.ownerId && !(await this.isOwnerAlive(run.ownerId))) {
        const since = Number(run.ownerMissingSince || 0)
        if (!since) {
          await rclient.aiRunSet(this._key(runId), 'ownerMissingSince', now)
          continue
        }
        if (now - since < ORPHAN_GRACE_MS) continue
        const message = 'This run was interrupted: the server process running it stopped.'
        const claimed = await this._finish(runId, 'error', { message }, { onlyIfActive: true })
        if (claimed) {
          await this.appendEvent(runId, { type: 'error', code: 'runOrphaned', message })
          await this.appendEvent(runId, { type: 'turnFinished', reason: 'stop' })
          acted.push(runId)
        }
        continue
      }
      if (run.ownerMissingSince) {
        await rclient.aiRunSet(this._key(runId), 'ownerMissingSince', '')
      }

      if (now - (run.heartbeat || 0) < heartbeatStaleMs) continue
      // Nothing has emitted for a very long time: the process driving this run
      // is gone. Mark it so a reconnecting client stops showing "thinking"
      // forever. This never aborts a live loop — see the heartbeat trap.
      const claimed = await this._finish(runId, 'interrupted', null, { onlyIfActive: true })
      if (claimed) {
        const events = await this.getEvents(runId)
        const alreadyFinished = events.some(e => e?.event?.type === 'turnFinished')
        if (!alreadyFinished) {
          await this.appendEvent(runId, { type: 'turnFinished', reason: 'interrupted' })
        }
        acted.push(runId)
      }
    }
    return acted
  }

  async touchHeartbeat(runId, minIntervalMs = 3000) {
    const rclient = this.getClient()
    if (!rclient) return
    const now = Date.now()
    const last = this._lastHeartbeats.get(runId) || 0
    if (now - last < minIntervalMs) return
    this._lastHeartbeats.delete(runId)
    // Sweep expired runs only when the map is full: a full scan on every touch is O(runs)
    if (this._lastHeartbeats.size >= MAX_HEARTBEAT_ENTRIES) {
      // Map order is last-touch order, so the expired entries come first
      for (const [cachedRunId, timestamp] of this._lastHeartbeats) {
        if (now - timestamp < RUN_TTL_SECONDS * 1000) break
        this._lastHeartbeats.delete(cachedRunId)
      }
    }
    while (this._lastHeartbeats.size >= MAX_HEARTBEAT_ENTRIES) {
      this._lastHeartbeats.delete(this._lastHeartbeats.keys().next().value)
    }
    this._lastHeartbeats.set(runId, now)
    await rclient.aiRunSet(this._key(runId), 'heartbeat', now)
  }

  async appendEvent(runId, event) {
    const rclient = this.getClient()
    if (!rclient) return 0
    if (event?.type !== 'turnFinished') {
      this.touchHeartbeat(runId).catch(() => {})
    }
    return await rclient.aiRunAppend(
      this._key(runId),
      this._seqKey(runId),
      this._eventsKey(runId),
      this._channel(runId),
      JSON.stringify(event),
      RUN_TTL_SECONDS
    )
  }

  async getEvents(runId, sinceSeq = 0) {
    const rclient = this.getClient()
    if (!rclient) return []
    // Event N is at index N-1: appendEvent numbers and stores it in one step.
    // The version before did it in two, so a run it wrote may have a number
    // missing or out of place: read a little early and keep the seq filter.
    const SLACK = 16
    const since = Math.max(0, Number(sinceSeq) || 0)
    const start = Math.max(0, since - SLACK)
    const rawList = await rclient.lrange(this._eventsKey(runId), start, -1)
    return rawList.map(item => JSON.parse(item)).filter(item => item.seq > since)
  }

  /** False once the events of a finished run have expired. */
  async hasEvents(runId) {
    const rclient = this.getClient()
    if (!rclient) return false
    return Number(await rclient.exists(this._eventsKey(runId))) > 0
  }

  async setPendingApproval(runId, approvalData) {
    const rclient = this.getClient()
    if (!rclient) return
    await rclient.aiRunSet(
      this._key(runId),
      'status',
      'awaitingApproval',
      'pendingApproval',
      JSON.stringify(approvalData),
      'heartbeat',
      Date.now()
    )
  }

  async clearPendingApproval(runId, nextStatus = 'running') {
    const rclient = this.getClient()
    if (!rclient) return
    await rclient.aiRunClearApproval(this._key(runId), nextStatus, Date.now())
  }
}

export default new AiAssistRunStore()
