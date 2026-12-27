import { randomUUID } from 'node:crypto'
import logger from '@overleaf/logger'
import ProjectRootDocManager from '../../../../app/src/Features/Project/ProjectRootDocManager.mjs'
import { createProjectAdapter } from './ProjectAdapter.mjs'
import { runListing, withProjectLock } from './FileSyncCore.mjs'
import { claimFolder, folderKey, moveToNextFolder } from './CloudFolders.mjs'

const LEASE_MS = 90_000
const BACKOFF_MIN_MS = 5 * 60_000
const BACKOFF_MAX_MS = 60 * 60_000
const MAX_CONFLICTS = 20
// Files are saved after this many paths, or after this long. The path count
// grows with the project, so a large project is not rewritten every 25 paths.
const SAVE_EVERY_PATHS = 25
const SAVE_PARTS = 10
const SAVE_EVERY_MS = 5_000
// Errors that wait for a user action, so no timer retries them
const NO_TIMER = new Set(['reconnect_required', 'folder_missing'])
// Warnings that mean the run did not finish, so the cursor is not stored
const INCOMPLETE = [
  'remote_check_failed',
  'container_unreachable',
  'listing_incomplete',
  'changed_during_sync',
]

export function failure(code, status) {
  return Object.assign(new Error(code), { code, status })
}

/** Paths synced before the per-path state is saved: a tenth of the files, at least 25. */
export function saveThreshold(fileCount) {
  return Math.max(SAVE_EVERY_PATHS, Math.ceil(fileCount / SAVE_PARTS))
}

/** Retry delay after the nth failure in a row: 5 min, doubling, at most 60 min. */
export function backoffMs(failures) {
  return Math.min(BACKOFF_MIN_MS * 2 ** (failures - 1), BACKOFF_MAX_MS)
}

// Clocks of different web processes can differ, so an edit stamped shortly before
// a sync began still counts as pending
const CLOCK_SKEW_MS = 60_000

/**
 * Whether the project must be read before a sync can trust its stored state: a
 * first sync, an edit stamped near or after the last sync began, or a last run
 * that did not finish (it may have changed the remote side without saving).
 */
export function localPending(row) {
  if (!row.syncedFrom || row.lastError) return true
  return Boolean(row.localEditAt && row.localEditAt > new Date(row.syncedFrom.getTime() - CLOCK_SKEW_MS))
}

/**
 * Links the project to the folder of its name. A row left by another cloud
 * account, or a tombstone from an unlink, starts as a first sync: its stored
 * files and checkpoint describe another folder, so they must not make a file
 * missing from this one count as deleted. A folder taken by another project
 * is refused by claimFolder, and the next name is tried.
 *
 * Without `revive`, a tombstone is left as it is and false is returned. The
 * tombstone check and the write are one update, so an unlink just before is
 * respected.
 *
 * @returns {Promise<boolean>} false when the project stays unlinked
 */
export async function linkProject({ root, db, projectId, userId, name, identity, revive = true }) {
  const current = await db.findOne({ _id: projectId }, { projection: { identity: 1, unlinked: 1, held: 1 } })
  if (current && current.identity === identity && !current.unlinked) {
    // Asked for by the user, so it no longer waits for the account's first sync
    if (current.held) await db.updateOne({ _id: projectId }, { $unset: { held: '' } })
    return true
  }
  if (current?.unlinked && !revive) return false
  const guard = current && !revive ? { unlinked: { $ne: true } } : {}
  try {
    await claimFolder({
      root,
      name,
      projectId,
      async claim(folder) {
        const { matchedCount, upsertedCount } = await db.updateOne(
          { _id: projectId, ...guard },
          {
            $set: {
              userId: String(userId),
              identity,
              folder,
              folderKeys: [folderKey(folder)],
              projectName: name,
              due: new Date(),
            },
            $unset: {
              unlinked: '',
              held: '',
              files: '',
              folders: '',
              checkpoint: '',
              folderId: '',
              initialized: '',
              nextFolder: '',
              syncedFrom: '',
              lastSyncedAt: '',
              warnings: '',
              conflicts: '',
              lastError: '',
              failures: '',
              localEditAt: '',
            },
          },
          { upsert: !current }
        )
        if (!matchedCount && !upsertedCount) throw failure('unlinked', 409)
        return true
      },
    })
  } catch (err) {
    if (err.code === 'unlinked') return false
    throw err
  }
  return true
}

/**
 * One sync of one project: the lease, the folder moves and renames, the
 * reconciliation, and the bookkeeping that decides when the project is due next.
 *
 * @param {object} deps
 * @param {string} deps.provider
 * @param {string} deps.label
 * @param {string} deps.root
 * @param {() => Promise<any>} deps.collection link collection getter
 * @param {(projectId: string, userId: string) => Promise<{allowed: boolean, identity: string|null, name: string}>} deps.access
 * @param {Function} deps.remote
 * @param {Function} [deps.reconnect]
 */
export function createProjectRunner({ provider, label, root, collection, access, remote, reconnect }) {
  /**
   * Runs one sync. `manual` also creates the link. `revive` also links a project
   * that was unlinked, which only an explicit request may do.
   * `remoteOnly` means the sync was asked for by the provider's account check,
   * so the project is read only when it has edits since the last sync.
   */
  return async function runProject(projectId, userId, { signal, manual = false, revive = false, remoteOnly = false, full = false }) {
    const db = await collection()
    const { allowed, identity, name } = await access(projectId, userId)
    if (!allowed) throw failure('disabled_by_admin', 403)
    if (!identity) throw failure('reconnect_required', 401)
    if (manual && !(await linkProject({ root, db, projectId, userId, name, identity, revive }))) return
    const key = { _id: projectId, userId, identity }
    const held = token => ({ ...key, token, expires: { $gt: new Date() } })
    let lease
    let row
    let files = {}
    const store = {
      async acquire() {
        signal.throwIfAborted()
        lease = randomUUID()
        const at = new Date()
        const result = await db.findOneAndUpdate(
          {
            ...key,
            unlinked: { $ne: true },
            $or: [{ token: null }, { expires: { $lte: at } }],
          },
          {
            $set: { token: lease, expires: new Date(at.getTime() + LEASE_MS) },
            // A project that is not due yet is due now. A crash leaves it due,
            // so the next poll retries it once the lease has run out.
            $min: { due: at },
          },
          { returnDocument: 'after' }
        )
        row = result?.value !== undefined ? result.value : result
        return row ? lease : null
      },
      async renew(_, token) {
        return (
          !signal.aborted &&
          (await db.updateOne(held(token), { $set: { expires: new Date(Date.now() + LEASE_MS) } })).matchedCount > 0
        )
      },
      release: (_, token) => db.updateOne({ ...key, token }, { $unset: { token: '', expires: '' } }),
    }
    const result = await withProjectLock(store, projectId, async ctx => {
      const assertHeld = () => {
        signal.throwIfAborted()
        ctx.assertHeld()
      }
      const saveState = async (patch, conflicts = []) => {
        assertHeld()
        const update = { $set: patch }
        if (conflicts.length) update.$push = { conflicts: { $each: conflicts, $slice: -MAX_CONFLICTS } }
        if (!(await db.updateOne(held(lease), update)).matchedCount) throw failure('lock_lost', 409)
        Object.assign(row, patch)
      }

      // Per-path state is saved in batches. The writes are queued, so two
      // saves never overtake each other.
      let unsaved = 0
      let savedAt = Date.now()
      let chain = Promise.resolve()
      const flushFiles = () => {
        unsaved = 0
        savedAt = Date.now()
        const entries = Object.entries(files)
        chain = chain.then(() => saveState({ files: entries }))
        return chain
      }
      const saveFile = () => {
        unsaved++
        if (unsaved >= saveThreshold(Object.keys(files).length) || Date.now() - savedAt >= SAVE_EVERY_MS) return flushFiles()
        return undefined
      }
      const finalFlush = async () => {
        if (unsaved) await flushFiles()
      }

      const dueAtStart = row.due
      const syncedFrom = new Date()
      try {
        const local = await createProjectAdapter(projectId, userId, provider, signal)
        const connect = () =>
          remote(userId, {
            folder: row.folder,
            folderId: row.folderId,
            checkpoint: row.checkpoint ?? {},
            identity,
            signal,
            full,
          })
        let cloud = await connect()
        assertHeld()
        const resumed = Boolean(row.nextFolder)
        if (resumed) {
          await moveToNextFolder({ cloud, row, save: saveState, resume: true, provider })
          cloud = await connect()
        }
        // The user deleted or moved the folder and asks for a new one. The old
        // state has to go first: with it, the new empty folder would read as if
        // every file had been deleted, and the project would be emptied.
        if (manual && row.initialized && (await cloud.folderMissing?.())) {
          await saveState({ initialized: false, files: [], folders: [], checkpoint: null })
        }
        // A link made before folders followed the project name keeps its folder.
        // A folder that was only moved in the cloud keeps the name the user gave it.
        if (row.projectName !== undefined && row.projectName !== name) {
          let renamed = true
          await claimFolder({
            root,
            name,
            projectId,
            async claim(folder) {
              const keys = [folderKey(row.folder), folderKey(folder)]
              if (keys[0] === keys[1]) return true
              if (!row.initialized) {
                await saveState({ folder, folderKeys: [keys[1]] })
                cloud = await connect()
                return true
              }
              await saveState({ nextFolder: folder, folderKeys: keys })
              const status = await moveToNextFolder({ cloud, row, save: saveState, resume: false, provider })
              if (status === 'missing') throw failure('folder_missing', 409)
              renamed = status !== 'refused'
              return status !== 'taken'
            },
          })
          if (renamed) await saveState({ projectName: name })
        }
        if (!row.initialized) {
          const created = await cloud.ensureFolder()
          await saveState({
            initialized: true,
            ...(created?.id != null && { folderId: String(created.id) }),
          })
        }

        // Store paths as values rather than Mongo field names (periods and dollar signs).
        files = Object.fromEntries(row.files || [])
        const adapter = {
          ...local,
          ...cloud,
          concurrency: cloud.concurrency ?? 1,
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
          save: saveFile,
          noLocalEdits: remoteOnly && !localPending(row),
        })
        await finalFlush()
        // Ignored files are left out on purpose, so they are not warnings. They stay in
        // report.skipped, which keeps their folders from being removed.
        const warnings = report.skipped.filter(({ reason }) => reason !== 'ignored').map(({ path, reason }) => ({
          code: reason,
          path,
          message: `${path}: ${reason}`,
        }))
        // Conflicts stay until the user dismisses them
        const known = new Set((row.conflicts ?? []).map(({ copyPath }) => copyPath))
        const conflicts = report.conflicts
          .map(({ path, conflictPath }) => ({ path, copyPath: conflictPath }))
          .filter(({ copyPath }) => !known.has(copyPath))
        const incomplete =
          report.errors.length || warnings.some(w => INCOMPLETE.includes(w.code))
        await saveState(
          {
            warnings,
            folders: Object.entries(report.folders),
            ...(!incomplete && {
              lastSyncedAt: new Date(),
              syncedFrom,
              lastError: null,
              failures: 0,
              checkpoint: (await cloud.checkpoint?.()) ?? null,
            }),
          },
          conflicts
        )
        if (incomplete) {
          // No paths: they hold users' file names
          throw Object.assign(failure('sync_incomplete', 409), {
            details: {
              error: report.errors[0]?.error,
              failedFiles: report.errors.length,
              reasons: [...new Set(warnings.map(w => w.code))],
            },
          })
        }
        // Done. The project is not due again unless it was marked due during the run.
        await db.updateOne({ _id: projectId, due: dueAtStart }, { $unset: { due: '' } })
        if (row.rootPending) {
          await ProjectRootDocManager.promises
            .setRootDocAutomatically(projectId)
            .catch(err => logger.warn({ err, projectId, provider }, 'could not set the root document'))
          await saveState({ rootPending: false })
        }
      } catch (err) {
        await finalFlush().catch(flushErr => {
          logger.warn({ err: flushErr, projectId, provider }, 'could not save sync state')
        })
        const revoked = err.status === 401 || err.code === 'reconnect_required'
        if (revoked) await reconnect?.(userId, syncedFrom)
        const code = revoked
          ? 'reconnect_required'
          : err.status === 429
            ? 'rate_limited'
            : err.code === 'folder_missing'
              ? 'folder_missing'
              : 'sync_failed'
        if (code === 'sync_failed') {
          const { error, ...details } = err.details ?? {}
          logger.warn({ err: error ?? err, ...details, provider, projectId }, 'cloud sync failed')
        }
        const retryAt =
          err.status === 429
            ? new Date(err.retryAt || Date.now() + (err.retryAfterMs ?? 60_000)).toISOString()
            : undefined
        const failures = (row.failures ?? 0) + 1
        await db.updateOne(held(lease), { $set: { lastError: { code, retryAt }, failures } })
        const next = NO_TIMER.has(code)
          ? null
          : new Date(Math.max(Date.now() + backoffMs(failures), retryAt ? Date.parse(retryAt) : 0))
        await db.updateOne(
          { _id: projectId, due: dueAtStart },
          next ? { $set: { due: next } } : { $unset: { due: '' } }
        )
        throw Object.assign(
          // Not 502: Cloudflare replaces its body, so the code would be lost
          failure(code, revoked ? 401 : err.status === 429 ? 429 : 503),
          { retryAt }
        )
      }
    })
    if (result.busy) {
      // An unlink that landed after the link step is not an error for an automatic run
      if (manual && !revive && (await db.findOne({ _id: projectId, unlinked: true }, { projection: { _id: 1 } }))) return
      throw failure('busy', 409)
    }
  }
}
