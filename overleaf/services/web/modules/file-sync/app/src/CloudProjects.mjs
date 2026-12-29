/*
 * Cloud sync for one provider (Google Drive, Dropbox or Nextcloud). The
 * provider module supplies only account linking, its API client, the remote
 * adapter and its webhook. This module does the rest: per-project links, the
 * sync run, account checks, scheduling, bulk sync and import jobs, routes and
 * module hooks.
 *
 * createCloudProjects({
 *   id,            route slug and write source: 'dropbox' | 'nextcloud' | 'google-drive'
 *   label,         provider name in conflict copy names
 *   links,         collection of project links, e.g. 'dropboxProjectLinks'
 *   feature,       admin override key: dropboxSync | nextcloudSync | googleDrive
 *   root,          folder that holds the project folders
 *   folderUrl(identity, folder, folderId) -> url
 *   account: { hasAccess(userId, user), identity(userId) -> string|null,
 *              isLinked(userId) -> boolean, also true while the account needs a reconnect }
 *   reconnect(userId, since)     marks the grant as revoked
 *   remote(userId, {folder, folderId, checkpoint, identity, signal}) -> project adapter (may be async)
 *   openAccount(userId, {identity, signal}) -> account adapter (may be async)
 *   isEnabled()
 * })
 *
 * Project adapter (remote half), see runListing in FileSyncCore.mjs for the
 * list and read/write operations. Besides those:
 *   ensureFolder() -> {id}   creates or adopts the folder; the id is stored as folderId
 *   moveFolder(newFolder, {resume}) -> {status: 'moved'|'adopted'|'taken'|'missing', versions?}
 *   folderMissing?() -> boolean
 *   listingProvesDeletion?, concurrency?, keepsRemoteFolders?   (see runListing)
 *   checkpoint() -> any          stored after a complete run
 *
 * Account adapter:
 *   checkAccount({cursor, links}) -> {
 *     cursor,                       stored last; null on the first check, which returns only a cursor
 *     changes: Map<projectId, null | Array<{remoteId?, path?, version: string|null}>>,
 *                                   null = changed, details unknown; version null = removed
 *     moved: [{projectId, folder, folderId}],
 *     newFolders: [{id, name}],     top-level folders that became projects
 *     nextCheckMs?                  time to the next check; default 5 min
 *   }
 *   links = [{projectId, folder, folderId, folderVersion}]
 *   listProjectFolders() -> [{id, name}]   top-level folders under root, for import
 *   Each link also has pathOf(remoteId) -> string|undefined: the path of a file or folder the project already has.
 *
 * Returns { apply(router), start(), stop(), modified(projectId), checkChanges,
 * pollUser(userId), accountLinked(userId), startSync(userId), removeProject(projectId),
 * removeUser(userId), accountUnlinked(userId), hooks }. hooks is a flat map of
 * promise hooks (edits, renames, owner change, project expiry) to spread into the
 * provider module's hooks.promises. User deletion stays in the provider.
 *
 * remote() gets full: true for a manual "Sync now", so an adapter can ignore its
 * cached tree. Background syncs and bulk jobs pass full: false.
 */
import logger from '@overleaf/logger'
import { getCollectionInternal, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import { createProjectQueue, runAccounts } from './FileSyncCore.mjs'
import { createChangeHooks } from './ProjectChanges.mjs'
import { createOwnerChangeHook } from './OwnerChange.mjs'
import { createProjectRunner, failure, linkProject, localPending } from './CloudRun.mjs'
import { createCloudAccounts } from './CloudAccounts.mjs'
import { createCloudJobs } from './CloudJobs.mjs'
import { createProjectFromFolder } from './CloudFolders.mjs'

const DEADLINE_MS = 120_000
const POLL_MS = 30_000
const RECOVER_MS = 60 * 60 * 1000
const PROJECTS_PER_POLL = 32
// When a project that could not start is tried again
const BLOCKED_MS = 5 * 60_000
// A link left in one of these waits for the user, so no timer makes it due
const NO_TIMER = ['reconnect_required', 'folder_missing']

/**
 * @param {object} args see the header
 */
export function createCloudProjects({
  id,
  label,
  links: linksName,
  feature,
  root,
  folderUrl,
  account,
  remote,
  openAccount,
  reconnect,
  isEnabled,
}) {
  const links = () => getCollectionInternal(linksName)
  const accounts = () => getCollectionInternal('cloudSyncAccounts')
  const jobs = () => getCollectionInternal('cloudSyncJobs')
  const queue = createProjectQueue()
  let timer = null
  let recoverTimer = null
  let again = false

  async function userAccess(userId) {
    const user = await UserGetter.promises.getUser(userId, {
      suspended: 1,
      featuresOverrides: 1,
    })
    const [hasAccess, identity] = await Promise.all([
      account.hasAccess(userId, user),
      account.identity(userId),
    ])
    // Background sync has no session to end when an account is suspended
    return { allowed: hasAccess && !user?.suspended, identity, user }
  }

  // Only owners can link. A transfer must never export the new owner's files.
  async function access(projectId, userId) {
    const project = await ProjectGetter.promises.getProject(projectId, {
      owner_ref: 1,
      name: 1,
    })
    if (!project?.owner_ref || String(project.owner_ref) !== userId)
      throw failure('forbidden', 403)
    const { allowed, identity, user } = await userAccess(userId)
    return { allowed, identity, user, name: project.name }
  }

  function kick() {
    poll()
  }

  const syncProject = createProjectRunner({
    provider: id,
    label,
    root,
    collection: links,
    access,
    remote,
    reconnect,
  })

  const accountRunner = createCloudAccounts({
    provider: id,
    root,
    links,
    accounts,
    openAccount,
    // Same gate as a project sync, and the provider must be on
    usable: async userId => isEnabled() && (await userAccess(userId)).allowed,
    reconnect: (userId, since) => reconnect?.(userId, since),
    kick,
  })

  async function importFolder(userId, identity, folder, signal) {
    const projectId = await createProjectFromFolder({
      root,
      links: await links(),
      identity,
      userId,
      provider: id,
      folder,
    })
    await syncProject(projectId, userId, { signal, manual: true, revive: true })
    return projectId
  }

  const jobRunner = createCloudJobs({
    provider: id,
    jobs,
    links,
    userAccess,
    openAccount,
    syncProject,
    importFolder,
  })

  // Accounts are checked first, so the projects they make due are synced in the same pass
  async function pollOnce() {
    if (!isEnabled()) return
    await accountRunner.checkDue()
    const now = new Date()
    const db = await links()
    const rows = await db
      .find(
        {
          due: { $lte: now },
          unlinked: { $ne: true },
          held: { $ne: true },
          $or: [{ token: null }, { expires: { $lte: now } }],
        },
        { projection: { _id: 1, userId: 1, due: 1 } }
      )
      .sort({ due: 1 })
      .limit(PROJECTS_PER_POLL)
      .toArray()
    await runAccounts(
      rows,
      (row, signal) =>
        queue.run(String(row._id), async () => {
          try {
            await syncProject(String(row._id), String(row.userId), {
              signal,
              remoteOnly: true,
            })
          } catch (err) {
            // A project that could not start, for example while sync is turned off, is
            // still due. It moves back so that it does not block the others.
            await db.updateOne({ _id: row._id, due: row.due }, { $set: { due: new Date(Date.now() + BLOCKED_MS) } })
            throw err
          }
        }),
      { deadlineMs: DEADLINE_MS }
    )
  }

  // One pass at a time. A call during a pass returns that pass, and asks for one
  // more after it, so an edit made meanwhile is not left waiting for the timer.
  let current = null
  function poll() {
    if (current) {
      again = true
      return current
    }
    current = (async () => {
      try {
        do {
          again = false
          await pollOnce()
        } while (again)
      } catch (err) {
        logger.warn({ err, provider: id }, 'cloud sync poll failed')
      } finally {
        current = null
      }
    })()
    return current
  }

  /**
   * A local edit. The edit is always recorded, so a sync never skips it. The
   * project is made due now, unless the provider asked for a later retry or the
   * project waits for the user: then the retry time, or the user's action, makes
   * it due.
   */
  async function modified(projectId) {
    const now = new Date()
    const db = await links()
    const id = String(projectId)
    const row = await db.findOne({ _id: id, unlinked: { $ne: true } }, { projection: { lastError: 1 } })
    if (!row) return
    const code = row.lastError?.code
    const retryAt = new Date(row.lastError?.retryAt ?? 0)
    if (NO_TIMER.includes(code)) {
      await db.updateOne({ _id: id }, { $set: { localEditAt: now } })
      return
    }
    if (retryAt > now) {
      await db.updateOne({ _id: id }, { $set: { localEditAt: now }, $min: { due: retryAt } })
      return
    }
    await db.updateOne({ _id: id }, { $set: { due: now, localEditAt: now } })
    kick()
  }

  // Runs once edits have settled (see createChangeHooks). A document at the
  // revision of the last sync was written or already sent by that sync.
  async function checkChanges(projectId, { docIds, changedAt }) {
    const db = await links()
    const row = await db.findOne(
      { _id: projectId },
      {
        projection: {
          files: 1,
          due: 1,
          expires: 1,
          syncedFrom: 1,
          lastError: 1,
          localEditAt: 1,
          unlinked: 1,
        },
      }
    )
    if (!row || row.unlinked) return 'unlinked'
    const now = new Date()
    if (row.expires > now) return 'busy'
    // Already queued with this edit recorded
    if (row.due <= now && localPending(row)) return
    if (NO_TIMER.includes(row.lastError?.code)) return
    if (new Date(row.lastError?.retryAt ?? 0) > now) return
    let changed = Boolean(changedAt) && !(changedAt <= row.syncedFrom)
    const versions = new Map((row.files || []).map(([, file]) => [file.localId, file.localVersion]))
    for (const docId of docIds) {
      if (changed) break
      changed = !versions.has(docId) || versions.get(docId) !== (await docVersion(projectId, docId))
    }
    if (changed) await modified(projectId)
  }

  async function docVersion(projectId, docId) {
    try {
      const { rev } = await DocstoreManager.promises.getDoc(projectId, docId)
      return String(rev)
    } catch (err) {
      if (err instanceof Errors.NotFoundError) return null
      throw err
    }
  }

  // Database only, so it costs no provider request: finds projects edited after
  // their last sync began, for example when the edit's hook was lost in a restart.
  async function recoverMissedEdits() {
    const db = await links()
    const rows = (
      await db
        .find(
          {
            unlinked: { $ne: true },
            due: { $exists: false },
            syncedFrom: { $exists: true },
            'lastError.code': { $nin: NO_TIMER },
          },
          { projection: { _id: 1, syncedFrom: 1 } }
        )
        .toArray()
    ).filter(row => ObjectId.isValid(row._id))
    if (rows.length === 0) return
    const projects = await (await getCollectionInternal('projects'))
      .find(
        { _id: { $in: rows.map(row => new ObjectId(row._id)) } },
        { projection: { lastUpdated: 1 } }
      )
      .toArray()
    const lastUpdated = new Map(projects.map(p => [String(p._id), p.lastUpdated]))
    const stale = rows
      .filter(row => lastUpdated.get(String(row._id)) > row.syncedFrom)
      .map(row => row._id)
    if (stale.length === 0) return
    const now = new Date()
    await db.updateMany({ _id: { $in: stale } }, { $set: { due: now, localEditAt: now } })
    kick()
  }

  async function removeProject(projectId) {
    await (await links()).deleteOne({ _id: String(projectId) })
  }

  // The user linked or relinked the account: check it now, and sync the projects
  // that were waiting for it. A newly linked account syncs its projects only once
  // the user starts it (see startSync); one that was only reconnected goes on.
  async function accountLinked(userId) {
    const identity = await account.identity(userId)
    const awaitingStart = identity ? await accountRunner.ensure(userId, identity) : false
    await (await links()).updateMany(
      { userId: String(userId), unlinked: { $ne: true } },
      { $set: { due: new Date() } }
    )
    const { allowed } = await userAccess(userId)
    if (isEnabled() && identity && allowed && !awaitingStart) await jobRunner.startOwnedSync(userId)
    kick()
  }

  // The user agreed to sync all the projects they own with a newly linked account
  async function startSync(userId) {
    const { allowed, identity } = await userAccess(userId)
    if (!allowed) throw failure('disabled_by_admin', 403)
    if (!identity) throw failure('reconnect_required', 401)
    if (!(await accountRunner.isAwaitingStart(userId))) return
    await (await links()).updateMany({ userId: String(userId), held: true }, { $unset: { held: '' } })
    await jobRunner.startOwnedSync(userId)
    await accountRunner.markStarted(userId)
    kick()
  }

  // A project that a linked owner creates is linked to a cloud folder of its name,
  // and the next pass syncs it. Only the link row is written here: no provider request.
  async function linkNewProject(projectId, userId) {
    const { allowed, identity } = await userAccess(userId)
    if (!allowed || !identity || (await accountRunner.isAwaitingStart(userId))) return
    const project = await ProjectGetter.promises.getProject(projectId, { name: 1 })
    if (!project) return
    await linkProject({ root, db: await links(), projectId, userId, name: project.name, identity })
  }

  async function pollUser(userId) {
    await accountRunner.pollUser(userId)
    kick()
  }

  // Without an account the projects are not due, so no timer retries them
  async function accountUnlinked(userId) {
    await accountRunner.remove(userId)
    await jobRunner.cancelAll(userId)
    await (await links()).updateMany({ userId: String(userId) }, { $unset: { due: '' } })
  }

  async function removeUser(userId) {
    await (await links()).deleteMany({ userId: String(userId) })
    await accountUnlinked(userId)
  }

  // Readable by every collaborator. Only the owner gets the folder, the account
  // name and the sync controls; the others get the state of the sync.
  async function projectStatus(req, res) {
    const userId = String(req.user._id)
    const projectId = req.params.projectId
    if (!/^[a-f0-9]{24}$/.test(projectId)) return res.sendStatus(400)
    try {
      // Access first: a project that does not exist reads like one without access
      const canRead = await AuthorizationManager.promises
        .canUserReadProject(userId, projectId, null)
        .catch(err => {
          if (err instanceof Errors.NotFoundError) return false
          throw err
        })
      if (!canRead) return res.sendStatus(403)
      const project = await ProjectGetter.promises.getProject(projectId, { owner_ref: 1 })
      if (!project) return res.sendStatus(404)
      const isOwner = String(project.owner_ref) === userId
      const { allowed, identity, user } = await userAccess(userId)
      const row = await (await links()).findOne({ _id: projectId }, { projection: { files: 0, folders: 0, checkpoint: 0 } })
      const linked = Boolean(row && !row.unlinked && !row.held)
      const changed = linked && row.identity !== identity
      const busy = row?.expires > new Date()
      const { isTurnedOff } = await import('../../../admin-user-management/app/src/AdminUserFeatures.mjs')
      const owner = isOwner
        ? {
            reconnectRequired: !identity || changed,
            canSync: allowed && !!identity && !changed,
            canUnlink: linked,
          }
        : { reconnectRequired: false, canSync: false, canUnlink: false }
      return res.json({
        isOwner,
        ...owner,
        linked,
        ...(row?.unlinked && { stopped: true }),
        ...((await isTurnedOff(user ?? userId, feature)) && { turnedOff: true }),
        ...(linked && {
          syncState: busy ? 'syncing' : row.lastError ? 'error' : 'idle',
          pending: Boolean(row.due),
          lastSyncedAt: row.lastSyncedAt,
          lastError: row.lastError,
          warnings: row.warnings,
          conflicts: row.conflicts,
          ...(isOwner &&
            !changed && {
              folder: row.folder,
              folderUrl:
                row.initialized && row.lastError?.code !== 'folder_missing'
                  ? folderUrl?.(row.identity, row.folder, row.folderId)
                  : undefined,
            }),
        }),
      })
    } catch (err) {
      logger.error({ err, provider: id }, 'project sync status failed')
      return res.status(500).json({ code: 'sync_failed' })
    }
  }

  // The account's sync state for the settings page. Only the database is read.
  async function accountSyncState(req, res) {
    try {
      const userId = String(req.user._id)
      const now = new Date()
      const [rows, activeJob, awaitingStart] = await Promise.all([
        (await links())
          .find({ userId, unlinked: { $ne: true }, held: { $ne: true } }, { projection: { lastSyncedAt: 1, lastError: 1, due: 1, expires: 1 } })
          .toArray(),
        (await jobs()).findOne({ provider: id, userId, active: true }, { projection: { _id: 1 } }),
        accountRunner.isAwaitingStart(userId),
      ])
      const syncing = Boolean(activeJob) || rows.some(row => row.expires > now || (row.due && row.due <= now))
      const failed = rows.filter(row => row.lastError).length
      const lastSyncedAt = rows.reduce((latest, row) => (row.lastSyncedAt > latest ? row.lastSyncedAt : latest), null)
      res.json({ state: syncing ? 'syncing' : failed ? 'error' : 'idle', failed, lastSyncedAt, awaitingStart })
    } catch (err) {
      logger.error({ err, provider: id }, 'account sync state failed')
      res.status(500).json({ code: 'sync_failed' })
    }
  }

  async function startAccountSync(req, res) {
    try {
      if (!isEnabled()) return res.sendStatus(404)
      await startSync(String(req.user._id))
      res.json({ ok: true })
    } catch (err) {
      const known = [401, 403].includes(err.status)
      if (!known) logger.error({ err, provider: id }, 'could not start the account sync')
      res.status(known ? err.status : 500).json({ code: known ? err.code : 'sync_failed' })
    }
  }

  // The user's projects for the sync management page, stopped ones included.
  // Only the database is read.
  async function listProjects(userId) {
    const rows = await (await links())
      .find({ userId: String(userId) }, { projection: { files: 0, folders: 0, checkpoint: 0 } })
      .toArray()
    if (rows.length === 0) return []
    const { allowed, identity, user } = await userAccess(userId)
    // The user unlinked the account: nothing syncs, and that is not an error. The
    // links are kept for a later relink.
    if (!identity && !(await account.isLinked(userId))) return []
    const { isTurnedOff } = await import('../../../admin-user-management/app/src/AdminUserFeatures.mjs')
    if (await isTurnedOff(user ?? userId, feature)) return []
    const now = new Date()
    const blocked = !allowed ? 'disabled_by_admin' : !identity ? 'reconnect_required' : null
    return rows.map(row => {
      const base = { provider: id, projectId: String(row._id), folder: row.folder, canSync: !blocked }
      if (row.unlinked || row.held) return { ...base, state: 'stopped' }
      const error = blocked ? { code: blocked } : row.lastError
      const syncing = row.expires > now || (!blocked && row.due <= now)
      return {
        ...base,
        state: syncing ? 'syncing' : error ? 'failed' : 'up_to_date',
        error,
        lastSyncedAt: row.lastSyncedAt ?? null,
        conflicts: row.conflicts?.length ?? 0,
        skipped: row.warnings?.length ?? 0,
        url:
          row.initialized && row.identity === identity && row.lastError?.code !== 'folder_missing'
            ? folderUrl?.(row.identity, row.folder, row.folderId)
            : undefined,
      }
    })
  }

  function apply(router) {
    const base = `/project/:projectId/${id}`
    const login = AuthenticationController.requireLogin()
    const syncLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter(`${id}-project-sync`, { points: 20, duration: 60 })
    )
    const handle = action => async (req, res) => {
      const userId = String(req.user._id)
      const projectId = req.params.projectId
      if (!/^[a-f0-9]{24}$/.test(projectId)) return res.sendStatus(400)
      try {
        const db = await links()
        const { allowed, identity, user } = await access(projectId, userId)
        let row = await db.findOne({ _id: projectId }, { projection: { files: 0, folders: 0, checkpoint: 0 } })
        // Left over from before the project changed owner
        if (row && row.userId !== userId) {
          await db.deleteOne({ _id: projectId, userId: row.userId })
          row = null
        }
        const busy = row?.expires > new Date()
        if (action === 'unlink') {
          // A tombstone keeps the folder, so a later import does not make it a new project
          if (row) {
            const { matchedCount } = await db.updateOne(
              { _id: projectId, $or: [{ token: null }, { expires: { $lte: new Date() } }] },
              {
                $set: { unlinked: true },
                $unset: {
                  files: '',
                  folders: '',
                  checkpoint: '',
                  initialized: '',
                  due: '',
                  localEditAt: '',
                  syncedFrom: '',
                  lastSyncedAt: '',
                  warnings: '',
                  conflicts: '',
                  lastError: '',
                  failures: '',
                  nextFolder: '',
                  rootPending: '',
                },
              }
            )
            if (!matchedCount) throw failure('busy', 409)
          }
        } else if (action === 'dismiss') {
          await db.updateOne({ _id: projectId, userId }, { $set: { conflicts: [] } })
        } else {
          // An account change is fine: the run links the project to the new account as a first sync
          if (busy) throw failure('busy', 409)
          await syncProject(projectId, userId, { signal: AbortSignal.timeout(DEADLINE_MS), manual: true, revive: true, full: true })
        }
        res.json({ ok: true })
      } catch (err) {
        const known = [401, 403, 409, 429, 503].includes(err.status)
        res.status(known ? err.status : 500).json({ code: known ? err.code : 'sync_failed', retryAt: err.retryAt })
      }
    }
    router.get(`${base}/status`, login, projectStatus)
    router.get(`/auth/${id}/sync-state`, login, accountSyncState)
    router.post(`/auth/${id}/start-sync`, login, syncLimit, startAccountSync)
    router.post(`${base}/sync`, login, syncLimit, handle('sync'))
    router.post(`${base}/unlink`, login, handle('unlink'))
    router.post(`${base}/conflicts/dismiss`, login, handle('dismiss'))
    jobRunner.apply(router)
  }

  const changeHooks = createChangeHooks({
    source: id,
    isEnabled,
    check: checkChanges,
  })
  const ownerChangeHook = createOwnerChangeHook({
    source: id,
    isEnabled,
    unlink: removeProject,
  })

  return {
    apply,
    modified,
    checkChanges,
    // Runs one scheduling pass now and waits for it
    pollNow: poll,
    pollUser,
    accountLinked,
    startSync,
    removeProject,
    removeUser,
    accountUnlinked,
    hooks: {
      ...changeHooks,
      ...ownerChangeHook,
      async projectModified({ projectId }) {
        if (isEnabled()) await modified(projectId)
      },
      async projectRenamed(projectId) {
        if (isEnabled()) await modified(projectId)
      },
      async projectCreated(projectId, userId) {
        if (isEnabled()) await linkNewProject(String(projectId), String(userId))
      },
      async projectExpired(projectId) {
        if (isEnabled()) await removeProject(projectId)
      },
      async listSyncedProjects(userId) {
        return isEnabled() ? await listProjects(userId) : []
      },
    },
    async start() {
      if (timer) return
      const db = await links()
      await db.createIndex({ due: 1 })
      await db.createIndex({ userId: 1 })
      await db.createIndex(
        { identity: 1, folderKeys: 1 },
        { unique: true, partialFilterExpression: { folderKeys: { $exists: true } } }
      )
      await db.createIndex(
        { identity: 1, folderId: 1 },
        { unique: true, partialFilterExpression: { folderId: { $type: 'string' } } }
      )
      const accountDb = await accounts()
      await accountDb.createIndex({ provider: 1, due: 1 })
      await accountDb.createIndex({ userId: 1 })
      await jobRunner.ensureIndexes()
      await recoverMissedEdits().catch(err => logger.warn({ err, provider: id }, 'cloud sync recovery failed'))
      timer = setInterval(() => poll(), POLL_MS)
      timer.unref()
      recoverTimer = setInterval(() => {
        recoverMissedEdits().catch(err => logger.warn({ err, provider: id }, 'cloud sync recovery failed'))
      }, RECOVER_MS)
      recoverTimer.unref()
      jobRunner.start()
    },
    stop() {
      clearInterval(timer)
      clearInterval(recoverTimer)
      timer = null
      recoverTimer = null
      jobRunner.stop()
    },
  }
}
