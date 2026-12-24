import { randomUUID } from 'node:crypto'
import logger from '@overleaf/logger'
import { getCollectionInternal } from '../../../../app/src/infrastructure/mongodb.mjs'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import { createProjectAdapter } from './ProjectAdapter.mjs'
import {
  createProjectQueue,
  runAccounts,
  runListing,
  withProjectLock,
} from './FileSyncCore.mjs'

const deadlineMs = 120_000
const expiry = () => new Date(Date.now() + 90_000)
function failure(code, status) {
  return Object.assign(new Error(code), { code, status })
}

export function createCloudProjects({ id, label, account, remote, reconnect }) {
  const collection = () => getCollectionInternal(`${id}ProjectLinks`)
  const queue = createProjectQueue()
  let polling = false
  let timer

  async function access(projectId, userId) {
    const project = await ProjectGetter.promises.getProject(projectId, {
      owner_ref: 1,
    })
    if (!project?.owner_ref || String(project.owner_ref) !== userId)
      throw failure('forbidden', 403)
    // Only owners can link. A transfer must never export the new owner's files.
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

  async function sync(projectId, userId, signal, manual = false) {
    const db = await collection()
    const { allowed, identity } = await access(projectId, userId)
    if (!allowed) throw failure('disabled_by_admin', 403)
    if (!identity) throw failure('reconnect_required', 401)
    const key = { _id: projectId, userId, identity }
    if (manual) {
      await db.updateOne(
        key,
        { $setOnInsert: { folder: `Overleaf-${projectId}`, due: new Date() } },
        { upsert: true }
      )
    }
    const held = token => ({ ...key, token, expires: { $gt: new Date() } })
    let lease
    let row
    const store = {
      async acquire() {
        signal.throwIfAborted()
        lease = randomUUID()
        const result = await db.findOneAndUpdate(
          { ...key, $or: [{ token: null }, { expires: { $lte: new Date() } }] },
          {
            $set: {
              token: lease,
              expires: expiry(),
              due: new Date(Date.now() + 300_000),
            },
          },
          { returnDocument: 'after' }
        )
        row = result?.value !== undefined ? result.value : result
        return row ? lease : null
      },
      async renew(_, token) {
        return (
          !signal.aborted &&
          (await db.updateOne(held(token), { $set: { expires: expiry() } }))
            .matchedCount > 0
        )
      },
      release: (_, token) =>
        db.updateOne({ ...key, token }, { $unset: { token: '', expires: '' } }),
    }
    const result = await withProjectLock(store, projectId, async ctx => {
      const assertHeld = () => {
        signal.throwIfAborted()
        ctx.assertHeld()
      }
      const save = async patch => {
        assertHeld()
        if (!(await db.updateOne(held(lease), { $set: patch })).matchedCount)
          throw failure('lock_lost', 409)
      }
      try {
        const syncedFrom = new Date()
        const local = await createProjectAdapter(projectId, userId, id, signal)
        const cloud = await remote(
          userId,
          row.folder,
          signal,
          row.checkpoint ?? {},
          identity
        )
        assertHeld()
        if (!row.initialized) {
          await cloud.ensureFolder()
          await save({ initialized: true })
        }
        // Store paths as values rather than Mongo field names (periods and dollar signs).
        const files = Object.fromEntries(row.files || [])
        const adapter = {
          ...local,
          ...cloud,
          async sameContent(a, b) {
            if (cloud.sameContent) return cloud.sameContent.call(this, a, b)
            const bytes = await local.readLocal(a.id)
            return bytes.equals(await cloud.readRemote(b.id))
          },
        }
        const report = await runListing({
          adapter,
          files,
          folders: Object.fromEntries(row.folders || []),
          label,
          signal,
          assertHeld,
          save: () => save({ files: Object.entries(files) }),
        })
        const warnings = report.skipped.map(({ path, reason }) => ({
          code: reason,
          path,
          message: `${path}: ${reason}`,
        }))
        const conflicts = report.conflicts.map(({ path, conflictPath }) => ({
          path,
          copyPath: conflictPath,
        }))
        const incomplete =
          report.errors.length ||
          warnings.some(w =>
            [
              'remote_check_failed',
              'container_unreachable',
              'listing_incomplete',
              'changed_during_sync',
            ].includes(w.code)
          )
        await save({
          warnings,
          conflicts,
          folders: Object.entries(report.folders),
          ...(!incomplete && {
            lastSyncedAt: new Date(),
            syncedFrom,
            lastError: null,
            checkpoint: (await cloud.checkpoint?.()) ?? null,
          }),
        })
        if (incomplete) throw failure('sync_incomplete', 409)
      } catch (err) {
        const revoked = err.status === 401 || err.code === 'reconnect_required'
        if (revoked) await reconnect?.(userId)
        const code = revoked
          ? 'reconnect_required'
          : err.status === 429
            ? 'rate_limited'
            : 'sync_failed'
        const retryAt = err.status === 429
          ? new Date(err.retryAt || Date.now() + (err.retryAfterMs ?? 60_000)).toISOString()
          : undefined
        await db.updateOne(held(lease), { $set: { lastError: { code, retryAt } } })
        throw Object.assign(failure(code, revoked ? 401 : err.status === 429 ? 429 : 502), { retryAt })
      }
    })
    if (result.busy) throw failure('busy', 409)
  }

  function apply(router) {
    const base = `/project/:projectId/${id}`
    const login = AuthenticationController.requireLogin()
    const handle = action => async (req, res) => {
      const userId = String(req.user._id)
      const projectId = req.params.projectId
      if (!/^[a-f0-9]{24}$/.test(projectId)) return res.sendStatus(400)
      try {
        const db = await collection()
        const { allowed, identity, user } = await access(projectId, userId)
        let row = await db.findOne(
          { _id: projectId },
          { projection: { files: 0, folders: 0, checkpoint: 0 } }
        )
        // Left over from before the project changed owner
        if (row && row.userId !== userId) {
          await db.deleteOne({ _id: projectId, userId: row.userId })
          row = null
        }
        const busy = row?.expires > new Date()
        if (action === 'status') {
          // Loaded here, so importing this module does not open Mongo
          const { isTurnedOff } = await import('../../../admin-user-management/app/src/AdminUserFeatures.mjs')
          const changed = row && row.identity !== identity
          return res.json({
            linked: Boolean(identity || row),
            folder: row?.folder,
            reconnectRequired: !identity || Boolean(changed),
            canSync: allowed && !!identity && !changed,
            ...((await isTurnedOff(user ?? userId, `${id}Sync`)) && { turnedOff: true }),
            ...(!changed &&
              row && {
                warnings: row.warnings,
                conflicts: row.conflicts,
                lastSyncedAt: row.lastSyncedAt,
                lastError: row.lastError,
                syncState: busy ? 'syncing' : row.lastError ? 'error' : 'idle',
              }),
          })
        }
        if (action === 'unlink') {
          if (
            row &&
            !(
              await db.deleteOne({
                _id: projectId,
                $or: [{ token: null }, { expires: { $lte: new Date() } }],
              })
            ).deletedCount
          )
            throw failure('busy', 409)
        } else {
          if (busy || (row && row.identity !== identity))
            throw failure('busy', 409)
          await sync(projectId, userId, AbortSignal.timeout(deadlineMs), true)
        }
        res.json({ ok: true })
      } catch (err) {
        const known = [401, 403, 409, 429, 502].includes(err.status)
        res
          .status(known ? err.status : 500)
          .json({ code: known ? err.code : 'sync_failed', retryAt: err.retryAt })
      }
    }
    router.get(`${base}/status`, login, handle('status'))
    router.post(`${base}/sync`, login, handle('sync'))
    router.post(`${base}/unlink`, login, handle('unlink'))
  }

  async function pollUser(userId) {
    await (
      await collection()
    ).updateMany({ userId: String(userId) }, { $set: { due: new Date() } })
  }
  async function poll() {
    if (polling) return
    polling = true
    try {
      const db = await collection()
      const rows = await db
        .find({ due: { $lte: new Date() } }, { projection: { userId: 1 } })
        .sort({ due: 1 })
        .limit(32)
        .toArray()
      await runAccounts(
        rows,
        ({ _id, userId }, signal) =>
          queue.run(_id, async () => {
            await db.updateOne(
              { _id, userId },
              { $set: { due: new Date(Date.now() + 300_000) } }
            )
            await sync(_id, userId, signal)
          }),
        { deadlineMs }
      )
    } catch {
      logger.warn({ provider: id }, 'Cloud sync poll failed')
    } finally {
      polling = false
    }
  }
  async function modified(projectId) {
    await (
      await collection()
    ).updateOne({ _id: String(projectId) }, { $set: { due: new Date() } })
  }

  // Runs once edits have settled (see createChangeHooks). A document at the
  // revision of the last sync was written or already sent by that sync.
  async function checkChanges(projectId, { docIds, changedAt }) {
    const db = await collection()
    const row = await db.findOne(
      { _id: projectId },
      { projection: { files: 1, due: 1, expires: 1, syncedFrom: 1, lastError: 1 } }
    )
    if (!row) return 'unlinked'
    const now = new Date()
    if (row.expires > now) return 'busy'
    // Already waiting for the poll, or the provider cannot be used yet
    if (row.due <= now) return
    if (row.lastError?.code === 'reconnect_required') return
    if (new Date(row.lastError?.retryAt ?? 0) > now) return
    let changed = Boolean(changedAt) && !(changedAt <= row.syncedFrom)
    const versions = new Map(
      (row.files || []).map(([, file]) => [file.localId, file.localVersion])
    )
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

  return {
    apply,
    pollUser,
    modified,
    checkChanges,
    async start() {
      if (timer) return
      const db = await collection()
      await db.createIndex({ due: 1 })
      await db.createIndex({ userId: 1 })
      timer = setInterval(poll, 30_000)
      timer.unref()
    },
    async removeUser(userId) {
      await (await collection()).deleteMany({ userId: String(userId) })
    },
    async removeProject(projectId) {
      await (await collection()).deleteOne({ _id: String(projectId) })
    },
  }
}
