import { randomUUID } from 'node:crypto'
import logger from '@overleaf/logger'
import { runAccounts } from './FileSyncCore.mjs'
import { backoffMs } from './CloudRun.mjs'
import { createProjectFromFolder, folderKey } from './CloudFolders.mjs'

const LEASE_MS = 90_000
const DEADLINE_MS = 120_000
const DEFAULT_CHECK_MS = 5 * 60_000
const CHECK_LIMIT = 32
// A project waiting for the user to relink or to recreate its folder is not
// made due by the account
const NO_TIMER = ['reconnect_required', 'folder_missing']

/**
 * What the stored state of a project knows, by remote id and by path. Dropbox
 * reports a removed path in lower case, so byPath holds folderKey values.
 */
function knownRemotes(row) {
  const byId = new Map()
  const byPath = new Set()
  for (const [path, file] of row.files || []) {
    byPath.add(folderKey(path))
    if (file?.remoteId != null) {
      byId.set(String(file.remoteId), {
        path,
        version: file.remoteVersion != null ? String(file.remoteVersion) : null,
      })
    }
  }
  for (const [path, folder] of row.folders || []) {
    byPath.add(folderKey(path))
    if (folder?.remoteId != null) byId.set(String(folder.remoteId), { path, version: 'folder' })
  }
  return { byId, byPath }
}

/**
 * Own uploads come back in the account check. A change whose version is the one
 * this sync stored, under the same path, is ours: it is dropped and costs no
 * request. A removal is ours only when the project knows neither its id nor its
 * path. Anything else is a change, and makes the project due.
 */
function isOwnUpload(known, change) {
  const id = change.remoteId != null ? String(change.remoteId) : null
  const path = change.path ?? null
  if (id == null && path == null) return false
  if (change.version == null) {
    return !(id != null && known.byId.has(id)) && !(path != null && known.byPath.has(folderKey(path)))
  }
  if (id == null) return false
  const stored = known.byId.get(id)
  if (!stored || stored.version !== String(change.version)) return false
  return path == null || stored.path === path
}

/**
 * Periodic checks of a user's cloud account. One check covers every project the
 * user linked, so an idle account costs one request however many projects it has.
 *
 * @param {object} deps
 * @param {string} deps.provider
 * @param {string} deps.root
 * @param {() => Promise<any>} deps.links project link collection getter
 * @param {() => Promise<any>} deps.accounts account collection getter
 * @param {(userId: string, identity: string) => Promise<any>} deps.openAccount
 * @param {(userId: string) => Promise<boolean>} deps.usable the provider is on and the user may sync
 * @param {(userId: string, since: Date) => Promise<void>} [deps.reconnect]
 * @param {() => void} deps.kick run the project queue now
 */
export function createCloudAccounts({ provider, root, links, accounts, openAccount, usable, reconnect, kick }) {
  const accountId = userId => `${provider}:${userId}`

  /**
   * Makes sure the user's account exists and is due. A new identity starts from no
   * cursor and waits for the user: until they start the sync, their projects are held.
   *
   * @returns {Promise<boolean>} whether the account waits for the user
   */
  async function ensure(userId, identity) {
    const db = await accounts()
    const _id = accountId(userId)
    const current = await db.findOne({ _id }, { projection: { identity: 1, awaitingStart: 1 } })
    const changed = Boolean(current) && current.identity !== identity
    const isNew = !current || changed
    // Held first, so that a failure in between never leaves the projects syncing
    if (isNew) await (await links()).updateMany({ userId: String(userId) }, { $set: { held: true } })
    await db.updateOne(
      { _id },
      {
        $set: { provider, userId: String(userId), identity, due: new Date(), ...(isNew && { awaitingStart: true }) },
        ...(changed && { $unset: { cursor: '' } }),
      },
      { upsert: true }
    )
    return isNew || Boolean(current.awaitingStart)
  }

  async function isAwaitingStart(userId) {
    const row = await (await accounts()).findOne({ _id: accountId(userId) }, { projection: { awaitingStart: 1 } })
    return Boolean(row?.awaitingStart)
  }

  async function markStarted(userId) {
    await (await accounts()).updateOne({ _id: accountId(userId) }, { $unset: { awaitingStart: '' } })
  }

  async function markDue(projectId) {
    await (await links()).updateOne(
      { _id: projectId, unlinked: { $ne: true }, 'lastError.code': { $nin: NO_TIMER } },
      { $set: { due: new Date() } }
    )
  }

  async function applyState(userId, identity, state, linkRows) {
    const db = await links()
    const byId = new Map(linkRows.map(row => [String(row._id), row]))
    for (const [projectId, changes] of state.changes ?? []) {
      const row = byId.get(projectId)
      if (!row || row.unlinked) continue
      const known = knownRemotes(row)
      // An empty list means nothing changed
      if (changes && changes.every(change => isOwnUpload(known, change))) continue
      await markDue(projectId)
    }
    for (const { projectId, folder, folderId } of state.moved ?? []) {
      const row = byId.get(projectId)
      if (!row || row.unlinked || row.folder === folder) continue
      // The run moves the stored state with the folder (see moveToNextFolder), so
      // the old and the new folder are both claimed until then
      const patch = { nextFolder: folder, folderKeys: [folderKey(row.folder), folderKey(folder)], due: new Date() }
      if (folderId != null) patch.folderId = String(folderId)
      try {
        await db.updateOne({ _id: projectId, unlinked: { $ne: true } }, { $set: patch })
      } catch (err) {
        if (err.code !== 11000) throw err
        logger.warn({ provider, projectId }, 'cloud folder moved onto another project folder')
      }
    }
    // createProjectFromFolder returns the project of a folder already linked, and
    // refuses a folder another project holds, so neither makes a new project
    for (const folder of state.newFolders ?? []) {
      try {
        await createProjectFromFolder({ root, links: db, identity, userId, provider, folder })
        kick()
      } catch (err) {
        logger.warn({ err, provider, userId }, 'could not create a project for a new cloud folder')
      }
    }
  }

  /** Checks one account. Its lease keeps two processes from checking it at once. */
  async function check(_id, signal) {
    const db = await accounts()
    const lease = randomUUID()
    const at = new Date()
    const got = await db.findOneAndUpdate(
      { _id, $or: [{ token: null }, { expires: { $lte: at } }] },
      { $set: { token: lease, expires: new Date(at.getTime() + LEASE_MS) } },
      { returnDocument: 'after' }
    )
    const account = got?.value !== undefined ? got.value : got
    if (!account) return
    const { userId, identity } = account
    const held = { _id, token: lease }
    const release = { $unset: { token: '', expires: '' } }
    const startedAt = new Date()
    try {
      // Checked before any provider request. A user who may not sync, or a provider
      // that is off, is looked at again after the usual interval.
      if (!(await usable(userId))) {
        await db.updateOne(held, { $set: { due: new Date(Date.now() + DEFAULT_CHECK_MS) }, ...release })
        return
      }
      const linkRows = await (await links())
        .find({ userId }, { projection: { folder: 1, folderId: 1, files: 1, folders: 1, unlinked: 1 } })
        .toArray()
      const adapter = await openAccount(userId, { identity, signal })
      const state = await adapter.checkAccount({
        cursor: account.cursor ?? null,
        links: linkRows
          .filter(row => !row.unlinked)
          .map(row => {
            const known = knownRemotes(row)
            return {
              projectId: String(row._id),
              folder: row.folder,
              folderId: row.folderId ?? null,
              folderVersion: null,
              // The path of a file or folder this project already has
              pathOf: remoteId => known.byId.get(String(remoteId))?.path,
            }
          }),
      })
      // Before the user starts the sync, a new cloud folder does not become a project
      if (account.awaitingStart) state.newFolders = []
      await applyState(userId, identity, state, linkRows)
      // The cursor is stored last: a check that stops halfway is repeated
      await db.updateOne(held, {
        $set: {
          cursor: state.cursor ?? null,
          due: new Date(Date.now() + (state.nextCheckMs ?? DEFAULT_CHECK_MS)),
          failures: 0,
        },
        ...release,
      })
    } catch (err) {
      if (err.status === 401 || err.code === 'reconnect_required') {
        await reconnect?.(userId, startedAt)
        await db.updateOne(held, { $unset: { due: '', token: '', expires: '' } })
        return
      }
      const failures = (account.failures ?? 0) + 1
      const retryAt = err.status === 429 && err.retryAt ? Date.parse(err.retryAt) : 0
      const next = new Date(Math.max(Date.now() + backoffMs(failures), retryAt))
      await db.updateOne(held, { $set: { due: next, failures }, ...release })
      logger.warn({ err, provider, userId }, 'cloud account check failed')
    }
  }

  return {
    ensure,
    isAwaitingStart,
    markStarted,
    async checkDue(signal) {
      const db = await accounts()
      const now = new Date()
      const due = await db
        .find(
          { provider, due: { $lte: now }, $or: [{ token: null }, { expires: { $lte: now } }] },
          { projection: { _id: 1, userId: 1 } }
        )
        .sort({ due: 1 })
        .limit(CHECK_LIMIT)
        .toArray()
      await runAccounts(due, acc => check(acc._id, signal), { deadlineMs: DEADLINE_MS })
    },
    check,
    async remove(userId) {
      await (await accounts()).deleteOne({ _id: accountId(userId) })
    },
    async pollUser(userId) {
      await (await accounts()).updateOne({ _id: accountId(userId) }, { $set: { due: new Date() } })
    },
  }
}
