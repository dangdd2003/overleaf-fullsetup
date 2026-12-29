import { setTimeout as sleep } from 'node:timers/promises'
import logger from '@overleaf/logger'
import OError from '@overleaf/o-error'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'

/**
 * Background jobs of one provider. Two kinds share one runner:
 *   'sync'   "sync the selected projects": items are projects
 *   'import' "import the selected cloud folders": items are cloud folders
 *
 * A job lives in cloudSyncJobs, so it outlives the browser tab and a web restart.
 * It is claimed under a lease, which a restart lets lapse, and the next poll
 * resumes from the first item not yet finished. A partial unique index allows
 * one active job per provider, kind and user.
 */

const LEASE_MS = 3 * 60 * 1000
const HEARTBEAT_MS = 60 * 1000
const POLL_MS = 30 * 1000
const CONCURRENCY = 2
const LOCK_RETRY_ATTEMPTS = 3
const LOCK_RETRY_DELAY_MS = 10 * 1000
const MAX_PROJECTS_PER_JOB = 1000
const MAX_FOLDERS_PER_JOB = 100
const ACCOUNT_TIMEOUT_MS = 120 * 1000
const ITEM_DEADLINE_MS = 10 * 60 * 1000
// Pause between projects, so a long list does not hit the provider's rate limit
const ITEM_GAP_MS = 2 * 1000
// A rate limit without retryAt waits this long
const RATE_LIMIT_PAUSE_MS = 60 * 1000
// Error codes an item can end with, for the page to translate. Any other failure
// is reported as sync_failed. disabled_by_admin and reconnect_required stop the
// whole job instead.
const ITEM_ERRORS = new Set(['busy', 'folder_missing', 'folder_taken', 'rate_limited', 'sync_failed'])

class JobAlreadyRunningError extends OError {}
class InvalidJobRequestError extends OError {}

const ACTIVE_LEASE_FREE = now => [
  { leaseExpiresAt: { $exists: false } },
  { leaseExpiresAt: null },
  { leaseExpiresAt: { $lt: now } },
]
const NOT_PAUSED = now => [{ pausedUntil: { $exists: false } }, { pausedUntil: null }, { pausedUntil: { $lte: now } }]

function serializeSync(job) {
  const items = job.items || []
  const count = status => items.filter(item => item.status === status).length
  return {
    id: String(job._id),
    status: job.status,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt || null,
    total: items.length,
    syncedCount: count('synced'),
    failedCount: count('failed'),
    projects: items.map(item => ({
      projectId: String(item.id),
      name: item.name,
      status: item.status,
      error: item.error || null,
    })),
  }
}

function serializeImport(job) {
  const items = job.items || []
  return {
    id: String(job._id),
    status: job.status,
    total: items.length,
    importedCount: items.filter(item => item.status === 'synced').length,
    failedCount: items.filter(item => item.status === 'failed').length,
    folders: items.map(item => ({
      folderId: String(item.id),
      name: item.name,
      status: item.status,
      projectId: item.projectId ? String(item.projectId) : null,
      error: item.error || null,
    })),
    createdAt: job.createdAt,
    finishedAt: job.finishedAt || null,
    error: job.error || null,
  }
}

/**
 * Runner and store for one kind of job.
 *
 * @param {object} args
 * @param {string} args.provider
 * @param {'sync'|'import'} args.kind
 * @param {() => Promise<any>} args.collection cloudSyncJobs getter
 * @param {(job: object, item: object, signal: AbortSignal) => Promise<any>} args.processItem
 *   resolves with fields to store on the item (for example projectId)
 * @param {(job: object) => object} args.serialize
 */
function createJobRunner({ provider, kind, collection, processItem, serialize }) {
  let pollTimer = null
  let running = 0

  async function claim() {
    const now = new Date()
    const result = await (await collection()).findOneAndUpdate(
      { provider, kind, active: true, $and: [{ $or: ACTIVE_LEASE_FREE(now) }, { $or: NOT_PAUSED(now) }] },
      {
        $set: { status: 'running', leaseExpiresAt: new Date(now.getTime() + LEASE_MS), updatedAt: now },
        $unset: { pausedUntil: '' },
      },
      { sort: { createdAt: 1 }, returnDocument: 'after' }
    )
    return result?.value !== undefined ? result.value : result
  }

  // Returns false once the job is cancelled: the signal to stop
  async function update(job, update) {
    const now = new Date()
    const { matchedCount } = await (await collection()).updateOne(
      { _id: job._id, active: true },
      {
        ...update,
        $set: {
          ...(update.$set || {}),
          leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
          updatedAt: now,
        },
      }
    )
    return matchedCount > 0
  }

  // Only an active job is finished, so a job cancelled meanwhile keeps its status
  async function finish(job, status, extra = {}) {
    const now = new Date()
    await (await collection()).updateOne(
      { _id: job._id, active: true },
      {
        $set: { status, finishedAt: now, updatedAt: now, ...extra },
        $unset: { active: '', leaseExpiresAt: '' },
      }
    )
  }

  async function processItems(job) {
    const items = job.items || []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.status === 'synced' || item.status === 'failed') continue
      const stillActive = await update(job, { $set: { [`items.${i}.status`]: kind === 'sync' ? 'syncing' : 'importing' } })
      if (!stillActive) {
        logger.info({ provider, jobId: job._id }, 'cloud job cancelled, stopping')
        return
      }
      let change
      try {
        const extra = await processWithRetry(job, item)
        change = { $set: { [`items.${i}.status`]: 'synced', ...prefixed(i, extra) } }
      } catch (err) {
        // The provider's limit: the item waits again and the job pauses, it does not fail
        if (err?.status === 429) {
          const retryAt = Date.parse(err.retryAt)
          const pausedUntil = new Date(Number.isNaN(retryAt) ? Date.now() + RATE_LIMIT_PAUSE_MS : retryAt)
          await (await collection()).updateOne(
            { _id: job._id, active: true },
            {
              $set: { status: 'paused', pausedUntil, [`items.${i}.status`]: 'queued' },
              $unset: { leaseExpiresAt: '' },
            }
          )
          logger.info({ provider, jobId: job._id, pausedUntil }, 'cloud job paused by the provider rate limit')
          return
        }
        // A stop for every project: the job fails, and the item that hit it says why
        const revoked = err?.status === 401 || err?.code === 'reconnect_required'
        if (err?.code === 'disabled_by_admin' || revoked) {
          const code = revoked ? 'reconnect_required' : 'disabled_by_admin'
          if (revoked) logger.error({ err, provider, jobId: job._id }, 'cloud job stopped: account needs relinking')
          await finish(job, 'failed', {
            error: code,
            [`items.${i}.status`]: 'failed',
            [`items.${i}.error`]: code,
          })
          return
        }
        logger.warn({ err, provider, jobId: job._id }, 'cloud job item failed')
        change = {
          $set: {
            [`items.${i}.status`]: 'failed',
            [`items.${i}.error`]: ITEM_ERRORS.has(err?.code) ? err.code : 'sync_failed',
          },
        }
      }
      // Recorded even if the job was cancelled meanwhile, so the item is not shown as running
      await (await collection()).updateOne({ _id: job._id }, change)
      if (i < items.length - 1) await sleep(ITEM_GAP_MS)
    }
    await finish(job, 'completed')
    logger.info({ provider, jobId: job._id }, 'cloud job completed')
  }

  async function processWithRetry(job, item) {
    for (let attempt = 1; ; attempt++) {
      try {
        return (await processItem(job, item, AbortSignal.timeout(ITEM_DEADLINE_MS))) ?? {}
      } catch (err) {
        if (err?.code !== 'busy' || attempt >= LOCK_RETRY_ATTEMPTS) throw err
        await sleep(LOCK_RETRY_DELAY_MS)
      }
    }
  }

  function prefixed(index, fields) {
    return Object.fromEntries(Object.entries(fields).map(([key, value]) => [`items.${index}.${key}`, value]))
  }

  async function processJob(job) {
    const heartbeat = setInterval(() => {
      (async () => {
        await (await collection()).updateOne(
          { _id: job._id, active: true },
          { $set: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) } }
        )
      })().catch(err => logger.warn({ err, provider, jobId: job._id }, 'failed to renew cloud job lease'))
    }, HEARTBEAT_MS)
    heartbeat.unref()
    try {
      await processItems(job)
    } finally {
      clearInterval(heartbeat)
    }
  }

  async function fillSlots() {
    while (running < CONCURRENCY) {
      // Reserve the slot before the await, so overlapping kicks cannot both squeeze past the limit
      running++
      let job
      try {
        job = await claim()
      } catch (err) {
        running--
        throw err
      }
      if (!job) {
        running--
        return
      }
      processJob(job)
        .catch(err => logger.error({ err, provider, jobId: job._id }, 'unexpected error in cloud job'))
        .finally(() => {
          running--
          runner.kick()
        })
    }
  }

  const runner = {
    kick() {
      fillSlots().catch(err => logger.error({ err, provider }, 'error claiming cloud job'))
    },
    start() {
      if (pollTimer) return
      runner.kick()
      pollTimer = setInterval(() => runner.kick(), POLL_MS)
      pollTimer.unref()
    },
    stop() {
      clearInterval(pollTimer)
      pollTimer = null
    },
    async create(userId, items, extra = {}) {
      const now = new Date()
      const job = { provider, kind, userId: String(userId), status: 'queued', active: true, items, ...extra, createdAt: now, updatedAt: now }
      try {
        const { insertedId } = await (await collection()).insertOne(job)
        return { ...job, _id: insertedId }
      } catch (err) {
        if (err?.code === 11000) throw new JobAlreadyRunningError('A job is already running')
        throw err
      }
    },
    async latest(userId) {
      const db = await collection()
      const active = await db.findOne({ provider, kind, userId: String(userId), active: true })
      if (active) return active
      return db.findOne({ provider, kind, userId: String(userId) }, { sort: { createdAt: -1 } })
    },
    async cancel(userId) {
      const now = new Date()
      await (await collection()).updateMany(
        { provider, kind, userId: String(userId), active: true },
        {
          $set: { status: 'cancelled', finishedAt: now, updatedAt: now },
          $unset: { active: '', leaseExpiresAt: '' },
        }
      )
    },
    serialize: job => (job ? serialize(job) : null),
  }
  return runner
}

/**
 * @param {object} deps
 * @param {string} deps.provider
 * @param {() => Promise<any>} deps.jobs cloudSyncJobs collection getter
 * @param {() => Promise<any>} deps.links project link collection getter
 * @param {(userId: string) => Promise<{allowed: boolean, identity: string|null}>} deps.userAccess
 * @param {(userId: string, opts: {identity: string, signal: AbortSignal}) => Promise<any>} deps.openAccount
 * @param {(projectId: string, userId: string, opts: {signal: AbortSignal, manual: boolean}) => Promise<void>} deps.syncProject
 * @param {(userId: string, identity: string, folder: {id: string, name: string}, signal: AbortSignal) => Promise<string>} deps.importFolder
 */
export function createCloudJobs({ provider, jobs, links, userAccess, openAccount, syncProject, importFolder }) {
  const syncRunner = createJobRunner({
    provider,
    kind: 'sync',
    collection: jobs,
    serialize: serializeSync,
    async processItem(job, item, signal) {
      // Only an explicit bulk sync revives an unlinked project
      await syncProject(String(item.id), String(job.userId), { signal, manual: true, revive: job.revive === true })
    },
  })
  const importRunner = createJobRunner({
    provider,
    kind: 'import',
    collection: jobs,
    serialize: serializeImport,
    async processItem(job, item, signal) {
      const projectId = await importFolder(String(job.userId), job.identity, { id: item.id, name: item.name }, signal)
      return { projectId }
    },
  })

  async function syncableProjects(userId) {
    const { owned = [] } = await ProjectGetter.promises.findAllUsersProjects(userId, {
      _id: 1,
      name: 1,
      lastUpdated: 1,
      trashed: 1,
      archived: 1,
    })
    // Collaborator projects are left out: a link is one folder per project, so a
    // collaborator's sync would point the owner's project at the collaborator's folder.
    // Trashed and archived projects are left out too.
    const is = list => (list || []).some(id => String(id) === String(userId))
    return owned.filter(project => !is(project.trashed) && !is(project.archived) && project.archived !== true)
  }

  async function listSyncableProjects(userId) {
    const projects = await syncableProjects(userId)
    const rows = await (await links())
      .find({ _id: { $in: projects.map(p => String(p._id)) } }, { projection: { lastSyncedAt: 1, unlinked: 1 } })
      .toArray()
    const byId = new Map(rows.map(row => [String(row._id), row]))
    return projects
      .map(project => {
        const row = byId.get(String(project._id))
        return {
          id: String(project._id),
          name: project.name,
          lastUpdated: project.lastUpdated || null,
          linked: Boolean(row && !row.unlinked),
          lastSyncedAt: row?.lastSyncedAt || null,
        }
      })
      .sort((a, b) => new Date(b.lastUpdated || 0).getTime() - new Date(a.lastUpdated || 0).getTime())
  }

  async function listImportableFolders(userId, identity) {
    const adapter = await openAccount(userId, { identity, signal: AbortSignal.timeout(ACCOUNT_TIMEOUT_MS) })
    const folders = await adapter.listProjectFolders()
    const rows = await (await links())
      .find({ identity, folderId: { $in: folders.map(f => String(f.id)) } }, { projection: { _id: 1, folderId: 1, lastSyncedAt: 1, unlinked: 1 } })
      .toArray()
    const byFolder = new Map(rows.map(row => [row.folderId, row]))
    return folders
      .map(folder => {
        const row = byFolder.get(String(folder.id))
        return {
          folderId: String(folder.id),
          name: folder.name,
          linked: Boolean(row && !row.unlinked),
          projectId: row ? String(row._id) : null,
          lastSyncedAt: row?.lastSyncedAt || null,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  async function createSyncJob(userId, projectIds, revive = false) {
    if (!Array.isArray(projectIds) || projectIds.length === 0) throw new InvalidJobRequestError('No projects selected')
    const requested = [...new Set(projectIds.map(String))]
    if (requested.length > MAX_PROJECTS_PER_JOB)
      throw new InvalidJobRequestError(`Cannot sync more than ${MAX_PROJECTS_PER_JOB} projects at once`)
    const syncable = new Map((await syncableProjects(userId)).map(p => [String(p._id), p]))
    const unknown = requested.filter(id => !syncable.has(id))
    if (unknown.length > 0)
      throw new InvalidJobRequestError('Some selected projects cannot be synced', { projectIds: unknown })
    const items = requested.map(id => ({ id, name: syncable.get(id).name, status: 'queued' }))
    return syncRunner.create(userId, items, { revive })
  }

  async function createImportJob(userId, identity, folderIds) {
    if (!Array.isArray(folderIds) || folderIds.length === 0) throw new InvalidJobRequestError('No folders selected')
    if (folderIds.length > MAX_FOLDERS_PER_JOB)
      throw new InvalidJobRequestError(`Cannot import more than ${MAX_FOLDERS_PER_JOB} folders at once`)
    const requested = [...new Set(folderIds.map(String))]
    const available = new Map((await listImportableFolders(userId, identity)).map(f => [f.folderId, f]))
    const items = requested.map(id => {
      const folder = available.get(id)
      if (!folder) throw new InvalidJobRequestError(`Selected folder does not exist in the cloud: ${id}`)
      return { id, name: folder.name, status: 'queued' }
    })
    return importRunner.create(userId, items, { identity })
  }

  /**
   * Starts one sync job for the user's owned projects, when an account is linked.
   * Unlinked projects stay off. A job already running is kept as it is.
   */
  async function startOwnedSync(userId) {
    const off = new Set(
      (await (await links()).find({ userId: String(userId), unlinked: true }, { projection: { _id: 1 } }).toArray()).map(row =>
        String(row._id)
      )
    )
    const ids = (await syncableProjects(userId))
      .map(project => String(project._id))
      .filter(id => !off.has(id))
      .slice(0, MAX_PROJECTS_PER_JOB)
    if (ids.length === 0) return
    try {
      await createSyncJob(userId, ids)
    } catch (err) {
      if (!(err instanceof JobAlreadyRunningError)) throw err
    }
    syncRunner.kick()
  }

  function handle(action) {
    return async (req, res) => {
      const userId = String(SessionManager.getLoggedInUserId(req.session))
      try {
        const body = await action(userId, req)
        res.status(body.status ?? 200).json(body.json)
      } catch (err) {
        if (err instanceof InvalidJobRequestError) return res.status(400).json({ code: 'bad_request', message: err.message })
        if (err instanceof JobAlreadyRunningError) return res.status(409).json({ code: 'already_running', message: err.message })
        if (err?.code === 'disabled_by_admin') return res.status(403).json({ code: 'disabled_by_admin', message: err.message })
        if (err?.code === 'not_linked') return res.status(400).json({ code: 'not_linked', message: err.message })
        logger.error({ err, userId, provider }, 'cloud job request failed')
        res.status(500).json({ code: 'error', message: err.message })
      }
    }
  }

  async function requireLinked(userId) {
    const { allowed, identity } = await userAccess(userId)
    if (!allowed) throw Object.assign(new Error('Sync is turned off for this account'), { code: 'disabled_by_admin' })
    if (!identity) throw Object.assign(new Error('Account is not linked'), { code: 'not_linked' })
    return identity
  }

  function apply(router) {
    const base = `/auth/${provider}`
    const login = AuthenticationController.requireLogin()
    // The routes that ask the provider for something
    const providerLimit = RateLimiterMiddleware.rateLimit(new RateLimiter(`${provider}-jobs`, { points: 20, duration: 60 }))
    router.get(`${base}/projects`, login, handle(async userId => ({ json: { projects: await listSyncableProjects(userId) } })))
    router.get(`${base}/bulk-sync`, login, handle(async userId => ({ json: { job: syncRunner.serialize(await syncRunner.latest(userId)) } })))
    router.post(
      `${base}/bulk-sync`,
      login,
      providerLimit,
      handle(async (userId, req) => {
        await requireLinked(userId)
        const job = await createSyncJob(userId, req.body?.projectIds, true)
        syncRunner.kick()
        return { status: 202, json: { job: syncRunner.serialize(job) } }
      })
    )
    router.post(
      `${base}/bulk-sync/cancel`,
      login,
      handle(async userId => {
        await syncRunner.cancel(userId)
        return { json: { job: syncRunner.serialize(await syncRunner.latest(userId)) } }
      })
    )
    router.get(
      `${base}/import-folders`,
      login,
      providerLimit,
      handle(async userId => ({ json: { folders: await listImportableFolders(userId, await requireLinked(userId)) } }))
    )
    router.get(`${base}/import-job`, login, handle(async userId => ({ json: { job: importRunner.serialize(await importRunner.latest(userId)) } })))
    router.post(
      `${base}/import-job`,
      login,
      providerLimit,
      handle(async (userId, req) => {
        const identity = await requireLinked(userId)
        const job = await createImportJob(userId, identity, req.body?.folderIds)
        importRunner.kick()
        return { status: 202, json: { job: importRunner.serialize(job) } }
      })
    )
    router.post(
      `${base}/import-job/cancel`,
      login,
      handle(async userId => {
        await importRunner.cancel(userId)
        return { json: { job: importRunner.serialize(await importRunner.latest(userId)) } }
      })
    )
  }

  return {
    apply,
    start() {
      syncRunner.start()
      importRunner.start()
    },
    stop() {
      syncRunner.stop()
      importRunner.stop()
    },
    startOwnedSync,
    async cancelAll(userId) {
      await syncRunner.cancel(userId)
      await importRunner.cancel(userId)
    },
    async ensureIndexes() {
      const db = await jobs()
      await db.createIndex(
        { provider: 1, kind: 1, userId: 1 },
        { unique: true, partialFilterExpression: { active: true } }
      )
      // Covers latest(userId) sorted by createdAt descending
      await db.createIndex({ provider: 1, kind: 1, userId: 1, createdAt: -1 })
      // Covers claim() over active jobs ordered by createdAt ascending
      await db.createIndex(
        { provider: 1, kind: 1, createdAt: 1 },
        { partialFilterExpression: { active: true } }
      )
      // Active jobs have no finishedAt, so they never expire
      await db.createIndex({ finishedAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 })
    },
  }
}
