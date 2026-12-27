import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import logger from '@overleaf/logger'

// One expiring snapshot per worker. Keep the index and snapshots in one Redis
// cluster slot. A crashed worker disappears without a database cleanup job.
const WORKERS = 'ai-assist:{request-monitor}:workers'
const TTL_SECONDS = 60
const snapshotKey = owner => `${WORKERS}:${owner}`

function callFeature(url, options, parent) {
  if (!options.trustedEndpoint || options.aiSearch) return 'web_search'
  if (/(?:\/count_tokens|\/input_tokens|:countTokens)$/.test(url.pathname))
    return 'tokens'
  if (
    /\/(?:models|api\/tags|api\/show)$/.test(url.pathname) ||
    options.method === 'GET'
  )
    return 'models'
  if (parent?.compacting) return 'compact'
  return parent?.row.feature ?? 'provider'
}

export class AiAssistRequestRegistry {
  active = new Map()
  scope = new AsyncLocalStorage()

  start(control, owner) {
    this.control = control
    this.owner = owner
    const heartbeat = setInterval(() => {
      if (this.active.size) this.scheduleSnapshot()
    }, 20_000)
    heartbeat.unref()
    return async () => {
      clearInterval(heartbeat)
      this.stopLocal()
      this.active.clear()
      clearImmediate(this.pending)
      this.pending = null
      await this.saveSnapshot()
      this.control = null
    }
  }

  // Coalesce synchronous changes (including stop-all). Monitoring must not
  // block or fail generation, credit settlement, or response cleanup.
  scheduleSnapshot() {
    if (this.pending) return
    this.pending = setImmediate(() => {
      this.pending = null
      this.saveSnapshot().catch(err =>
        logger.warn({ err }, '[AiAssist] monitor snapshot failed')
      )
    })
  }

  async saveSnapshot() {
    const key = snapshotKey(this.owner)
    const tx = this.control.client.multi()
    if (this.active.size) {
      const now = Date.now()
      const rows = Array.from(this.active.values(), entry => entry.row)
      tx.set(key, JSON.stringify(rows), 'EX', TTL_SECONDS)
        .zremrangebyscore(WORKERS, '-inf', now - TTL_SECONDS * 1000)
        .zadd(WORKERS, now, this.owner)
        .expire(WORKERS, TTL_SECONDS * 2)
    } else {
      tx.del(key).zrem(WORKERS, this.owner)
    }
    await tx.exec()
  }

  async list() {
    const client = this.control.client
    const owners = await client.zrangebyscore(
      WORKERS,
      Date.now() - TTL_SECONDS * 1000,
      '+inf'
    )
    if (!owners.length) return []
    const snapshots = await client.mget(...owners.map(snapshotKey))
    const rows = snapshots
      .filter(Boolean)
      .flatMap(snapshot => JSON.parse(snapshot))
    const byId = new Map(
      rows.map(row => [row.requestId, { ...row, children: [] }])
    )
    const roots = []
    for (const row of byId.values()) {
      const parent = byId.get(row.parentId)
      if (parent) parent.children.push(row)
      else roots.push(row) // A detached token count can outlive its run.
      delete row.parentId
    }
    for (const row of roots) {
      if (row.status === 'waiting' && row.children.length) {
        row.status = row.children.some(call => call.status === 'streaming')
          ? 'streaming'
          : 'connecting'
      }
    }
    return roots.sort((a, b) => a.startedAt - b.startedAt)
  }

  add(user, feature, isCall) {
    const row = {
      requestId: randomUUID(),
      user,
      feature,
      isCall,
      startedAt: Date.now(),
      hostname: '',
      model: '',
      status: isCall ? 'connecting' : 'waiting',
      attempt: 1,
    }
    const entry = { row, controller: new AbortController() }
    this.active.set(row.requestId, entry)
    this.scheduleSnapshot()
    return entry
  }

  remove(entry) {
    if (this.active.delete(entry.row.requestId)) this.scheduleSnapshot()
  }

  current() {
    return this.active.get(this.scope.getStore())
  }

  async operation(user, feature, signal, execute) {
    if (!this.control) return execute(signal)
    const entry = this.add(user, feature, false)
    const combined = AbortSignal.any([signal, entry.controller.signal])
    try {
      return await this.scope.run(entry.row.requestId, () => execute(combined))
    } finally {
      if (!entry.stopRun) this.remove(entry)
    }
  }

  // The HTTP response only acknowledges creation. Keep the parent alive until
  // the detached run actually exits, including tool and approval waits.
  followRun(background, stopRun) {
    const entry = this.current()
    if (!entry) return background
    entry.stopRun = stopRun
    return background.finally(() => this.remove(entry))
  }

  editorFeature(feature) {
    const entry = this.current()
    if (entry) {
      entry.row.feature = feature
      this.scheduleSnapshot()
    }
  }

  phase(name, attempt) {
    const entry = this.current()
    if (!entry || entry.controller.signal.aborted) return
    const retry = name.startsWith('retry:')
    if (!retry) entry.compacting = name === 'compaction'
    entry.row.status = retry
      ? 'retrying'
      : name === 'approval'
        ? 'approval'
        : name.startsWith('tool:') || name === 'compileWait'
          ? 'tool'
          : 'waiting'
    if (retry) entry.row.attempt = Number(name.slice(6)) + 1
    else if (attempt) entry.row.attempt = attempt
    this.scheduleSnapshot()
  }

  // Called at the actual HTTP boundary. No paths, query strings, headers,
  // credentials, prompts, tool names or request bodies enter a snapshot.
  openCall(url, options) {
    const parent = this.current()
    if (!this.control || (!parent && !options.trustedEndpoint)) return null
    const feature = callFeature(url, options, parent)
    const entry = this.add(parent?.row.user ?? '', feature, true)
    const { row, controller } = entry
    row.hostname = url.hostname
    if (
      typeof options.aiModel === 'string' &&
      /^[\w./:@+-]{1,160}$/.test(options.aiModel)
    ) {
      row.model = options.aiModel
    }
    if (parent) {
      row.parentId = parent.row.requestId
      row.attempt = parent.row.attempt
      if (
        !parent.row.hostname ||
        !['models', 'tokens', 'web_search'].includes(feature)
      ) {
        parent.row.hostname = row.hostname
        parent.row.model = row.model
      }
      if (parent.row.status === 'retrying') parent.row.status = 'waiting'
    }
    return {
      signal: parent
        ? AbortSignal.any([controller.signal, parent.controller.signal])
        : controller.signal,
      streaming: () => {
        if (row.status === 'connecting') {
          row.status = 'streaming'
          this.scheduleSnapshot()
        }
      },
      finish: () => this.remove(entry),
    }
  }

  stopLocal(requestId) {
    for (const entry of this.active.values()) {
      const { row, controller } = entry
      if (
        requestId &&
        row.requestId !== requestId &&
        row.parentId !== requestId
      )
        continue
      if (controller.signal.aborted) continue
      row.status = 'stopping'
      controller.abort()
      entry.stopRun?.()
      this.scheduleSnapshot()
    }
  }

  async stop(requestId) {
    if (requestId !== undefined) {
      const rows = await this.list()
      if (
        !rows.some(
          row =>
            row.requestId === requestId ||
            row.children.some(c => c.requestId === requestId)
        )
      )
        return false
    }
    await this.control.publish(null, { action: 'stopRequests', requestId })
    return true
  }
}

export default new AiAssistRequestRegistry()
