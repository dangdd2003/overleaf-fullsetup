/**
 * An in-memory stand-in for the Redis commands and scripts the run store uses.
 * AiAssistRunStoreRedis.test.mjs runs the scripts themselves.
 */
export function fakeRedis() {
  const hashes = new Map()
  const sets = new Map()
  const strings = new Map()
  const lists = new Map()
  const expireCalls = []
  const setCalls = []
  const hash = key => {
    if (!hashes.has(key)) hashes.set(key, {})
    return hashes.get(key)
  }
  const api = {
    hashes,
    strings,
    lists,
    expireCalls,
    setCalls,
    hset: async (key, fields) => void Object.assign(hash(key), fields),
    hget: async (key, field) => hashes.get(key)?.[field] ?? null,
    hmget: async (key, ...fields) =>
      fields.map(field => hashes.get(key)?.[field] ?? null),
    hgetall: async key => ({ ...hashes.get(key) }),
    sadd: async (key, member) => {
      if (!sets.has(key)) sets.set(key, new Set())
      sets.get(key).add(member)
    },
    srem: async (key, ...members) => {
      for (const member of members) sets.get(key)?.delete(member)
    },
    smembers: async key => [...(sets.get(key) ?? [])],
    expire: async (key, ttl) => {
      expireCalls.push({ key, ttl })
      return 1
    },
    set: async (key, value, ...args) => {
      if (args.includes('NX') && strings.has(key)) return null
      setCalls.push({ key, value, args })
      strings.set(key, value)
      return 'OK'
    },
    exists: async key => (strings.has(key) || lists.has(key) ? 1 : 0),
    lrange: async (key, start) => (lists.get(key) ?? []).slice(start),
    unlink: async (...keys) => {
      for (const key of keys) {
        for (const map of [hashes, sets, strings, lists]) map.delete(key)
      }
    },

    async aiRunSet(key, ...fields) {
      if (!hashes.has(key)) return 0
      for (let i = 0; i < fields.length; i += 2) {
        hash(key)[fields[i]] = String(fields[i + 1])
      }
      return 1
    },
    async aiRunAppend(key, seqKey, eventsKey, channel, event, ttl) {
      if (!hashes.has(key)) return 0
      const seq = Number(strings.get(seqKey) || 0) + 1
      strings.set(seqKey, String(seq))
      if (!lists.has(eventsKey)) lists.set(eventsKey, [])
      lists.get(eventsKey).push(`{"seq":${seq},"event":${event}}`)
      if (seq === 1) {
        await api.expire(seqKey, ttl)
        await api.expire(eventsKey, ttl)
      }
      return seq
    },
    async aiRunFinish(key, activeKey, runId, status, now, error, onlyIfActive) {
      const run = hashes.get(key)
      const over = ['done', 'stopped', 'error', 'interrupted'].includes(run?.status)
      if (onlyIfActive && (!run || over)) return null
      await api.srem(activeKey, runId)
      if (!run) return null
      Object.assign(run, { status, heartbeat: String(now), ...(error && { error }) })
      return run.userId ?? ''
    },
    async aiRunWatch(key, field, otherField, by, now) {
      const run = hashes.get(key)
      if (!run) return 0
      const count = Number(run[field] || 0) + by
      run[field] = String(Math.max(0, count))
      if (count > 0) run.zeroSince = ''
      else if (count === 0 && !Number(run[otherField] || 0)) run.zeroSince = String(now)
      return Math.max(0, count)
    },
    async aiRunClearApproval(key, status, now) {
      const run = hashes.get(key)
      if (!run) return 0
      if (run.status === 'awaitingApproval') run.status = status
      Object.assign(run, { pendingApproval: '', heartbeat: String(now) })
      return 1
    },
    async aiLockRelease(key, runId) {
      if (strings.get(key) === runId) strings.delete(key)
    },
    async aiLockRenew(key, runId, ttl) {
      if (strings.has(key) && strings.get(key) !== runId) return 0
      await api.set(key, runId, 'EX', ttl)
      return 1
    },

    multi() {
      const ops = []
      const pipeline = {
        hset: (...args) => (ops.push(() => api.hset(...args)), pipeline),
        expire: (...args) => (ops.push(() => api.expire(...args)), pipeline),
        sadd: (...args) => (ops.push(() => api.sadd(...args)), pipeline),
        exec: async () => {
          const out = []
          for (const op of ops) out.push([null, await op()])
          return out
        },
      }
      return pipeline
    },
  }
  return api
}
