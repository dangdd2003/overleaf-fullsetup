import path from 'node:path'
import SafePath from '../../../../app/src/Features/Project/SafePath.mjs'
import { isIgnoredFile } from './IgnoredFiles.mjs'

/**
 * Provider-neutral two-way file sync between an Overleaf project and a cloud
 * folder. A provider supplies an adapter (see runListing); this module decides
 * what to do with each path and carries the decisions out through the adapter.
 *
 * Per-path state, stored by the caller:
 *   { localId, localVersion, remoteId, remoteVersion }
 * localVersion and remoteVersion are opaque strings the adapter reports for the
 * content at last sync (a rev, a hash, an md5, an ETag). The core only checks
 * them for equality.
 */

export const ACTIONS = Object.freeze({
  NOOP: 'noop',
  ADOPT: 'adopt',
  PUSH: 'push',
  PULL: 'pull',
  CONFLICT: 'conflict',
  DELETE_LOCAL: 'delete_local',
  DELETE_REMOTE: 'delete_remote',
  FORGET: 'forget',
  UNMAP: 'unmap',
})

const REMOVAL_ACTIONS = new Set([
  ACTIONS.DELETE_LOCAL,
  ACTIONS.DELETE_REMOTE,
  ACTIONS.FORGET,
])

export const LOCK_LOST = 'lock_lost'

/**
 * Deletion needs proof. A probe is { state: 'present' | 'gone' | 'error',
 * reason? }, where a 'gone' reason is 'trashed' or 'not_found'. A trashed file
 * is proof. A 'not_found' reply is proof only when the container (the linked
 * folder) is confirmed accessible in the same run, because providers answer
 * 404 for a file we lost access to as well as for a deleted one.
 *
 * @param {{ state: string, reason?: string }} probe
 * @param {boolean} containerAccessible
 * @returns {boolean}
 */
export function hasDeletionProof(probe, containerAccessible = false) {
  if (probe?.state !== 'gone') return false
  if (probe.reason === 'trashed') return true
  return probe.reason === 'not_found' && containerAccessible === true
}

/**
 * A folder is removed only when every file under it is deleted on both sides
 * with proof. Any pending push, pull or conflict under
 * the folder keeps it.
 *
 * @param {string[]} childActions actions decided for the files under the folder
 * @returns {boolean}
 */
export function canRemoveFolder(childActions) {
  return childActions.every(action => REMOVAL_ACTIONS.has(action))
}

/**
 * Name and path check for one path. Returns a skip reason or null.
 *
 * @param {string} relPath
 * @param {(relPath: string) => boolean} [isIgnored]
 * @returns {'invalid_name' | 'ignored' | null}
 */
export function checkPath(relPath, isIgnored = isIgnoredFile) {
  if (!SafePath.isCleanPath(String(relPath))) return 'invalid_name'
  if (isIgnored(relPath)) return 'ignored'
  return null
}

/**
 * Whether the project copy changed since the last sync. A doc's version is a
 * revision number, which another doc at the same path can share, so the doc has
 * to be the same one too.
 *
 * @param {object} mapped last synced state for the path
 * @param {{id: string, version: string, kind?: string}} local
 */
function isLocalChanged(mapped, local) {
  return (
    local.version !== mapped.localVersion ||
    (local.kind === 'doc' &&
      mapped.localId != null &&
      String(local.id) !== String(mapped.localId))
  )
}

/**
 * Three-way decision for one path.
 *
 * @param {object} input
 * @param {object|null} input.mapped last synced state for the path
 * @param {{id: string, version: string}|null} input.local current Overleaf entry
 * @param {{id: string, version: string}|null} input.remote current remote entry
 * @param {boolean} [input.remoteGone] true when deletion of the remote file is proven
 * @returns {string} one of ACTIONS. CONFLICT means both copies differ or have no
 *   base. The caller compares the content and turns an identical pair into ADOPT.
 */
export function decideEntry({
  mapped = null,
  local = null,
  remote = null,
  remoteGone = false,
}) {
  if (!mapped) {
    if (local && remote) return ACTIONS.CONFLICT
    if (local) return ACTIONS.PUSH
    if (remote) return ACTIONS.PULL
    return ACTIONS.NOOP
  }
  const localChanged = Boolean(local) && isLocalChanged(mapped, local)
  const remoteChanged =
    Boolean(remote) && remote.version !== mapped.remoteVersion
  if (local && remote) {
    if (localChanged && remoteChanged) return ACTIONS.CONFLICT
    if (remoteChanged) return ACTIONS.PULL
    if (localChanged) return ACTIONS.PUSH
    return ACTIONS.NOOP
  }
  if (!local && !remote) return ACTIONS.FORGET
  if (!local) {
    // Removed in Overleaf: keep a remote edit by importing it, else delete it.
    return remoteChanged ? ACTIONS.PULL : ACTIONS.DELETE_REMOTE
  }
  // Removed on the remote side. Delete locally only with proof and no unsynced
  // local edit; otherwise recreate the remote copy from the project.
  return remoteGone && !localChanged ? ACTIONS.DELETE_LOCAL : ACTIONS.PUSH
}

/**
 * Conflict copy name: `<base> (<label> Conflict YYYY-MM-DD-HHmm).<ext>`, UTC.
 *
 * @param {string} relPath
 * @param {string} label provider name, for example "Google Drive"
 * @param {Date} [date]
 * @returns {string}
 */
export function conflictPathFor(relPath, label, date = new Date()) {
  const dir = path.posix.dirname(relPath)
  const ext = path.posix.extname(relPath)
  const base = path.posix.basename(relPath, ext)
  const pad = n => String(n).padStart(2, '0')
  const stamp = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}`
  const name = `${base} (${label} Conflict ${stamp})${ext}`
  return dir === '.' ? name : `${dir}/${name}`
}

/**
 * Per-key serial queue. Jobs for one key run in order, and different keys run
 * independently. A failed job does not block the jobs queued after it.
 *
 * @returns {{ run: (key: string, job: () => Promise<any>) => Promise<any> }}
 */
export function createProjectQueue() {
  const tails = new Map()
  return {
    run(key, job) {
      const previous = tails.get(key) || Promise.resolve()
      const next = previous.then(job)
      const tail = next.catch(() => {})
      tails.set(key, tail)
      tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key)
      })
      return next
    },
  }
}

/**
 * Runs job under a lease on key. The store is { acquire(key) -> token|null,
 * renew(key, token) -> boolean, release(key, token) }. When a renewal reports
 * that the lease was lost (or fails), ctx.assertHeld() throws LOCK_LOST, so no
 * further writes start. Returns { busy: true } when another holder has the lease.
 *
 * @param {object} store
 * @param {string} key
 * @param {(ctx: {assertHeld: () => void}) => Promise<any>} job
 * @param {{ heartbeatMs?: number }} [options]
 */
export async function withProjectLock(
  store,
  key,
  job,
  { heartbeatMs = 20_000 } = {}
) {
  const token = await store.acquire(key)
  if (!token) return { busy: true }
  let lost = false
  const timer = setInterval(() => {
    store.renew(key, token).then(
      ok => {
        if (!ok) lost = true
      },
      () => {
        lost = true
      }
    )
  }, heartbeatMs)
  timer.unref?.()
  const ctx = {
    assertHeld() {
      if (lost) {
        const err = new Error('Project lock was lost during sync')
        err.code = LOCK_LOST
        throw err
      }
    },
  }
  try {
    return { busy: false, value: await job(ctx) }
  } finally {
    clearInterval(timer)
    await store.release(key, token)
  }
}

/**
 * Runs workers with bounded concurrency. Each account gets its own
 * deadline. When it passes, the account's signal aborts and the account is
 * reported as failed, while the other accounts keep going.
 *
 * @param {Array<any>} accounts
 * @param {(account: any, signal: AbortSignal) => Promise<any>} worker
 * @param {{ deadlineMs: number }} options
 * @returns {Promise<Array<{ account: any, ok: boolean, value?: any, error?: Error }>>}
 */
export async function runAccounts(
  accounts,
  worker,
  { deadlineMs, concurrency = 4 }
) {
  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new RangeError('concurrency must be a positive integer')
  const results = new Array(accounts.length)
  let index = 0
  async function consume() {
    while (index < accounts.length) {
      const current = index++
      const account = accounts[current]
      const controller = new AbortController()
      let timer
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error('Account sync exceeded its deadline')
          err.code = 'deadline_exceeded'
          controller.abort()
          reject(err)
        }, deadlineMs)
      })
      try {
        const value = await Promise.race([
          worker(account, controller.signal),
          deadline,
        ])
        results[current] = { account, ok: true, value }
      } catch (error) {
        results[current] = { account, ok: false, error }
      } finally {
        clearTimeout(timer)
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, accounts.length) }, consume)
  )
  return results
}

/** One run's bookkeeping. `files` is the caller's state object, updated in place. */
function makeRun(adapter, files, save, assertHeld, label) {
  let containerOk = null
  return {
    adapter,
    label,
    assertHeld,
    files,
    decided: [],
    blocked: new Set(),
    skipped: [],
    conflicts: [],
    errors: [],
    skip(relPath, reason) {
      this.skipped.push({ path: relPath, reason })
    },
    // Asked at most once per run
    containerAccessible() {
      containerOk ??= Promise.resolve(adapter.containerAccessible())
      return containerOk
    },
    record(relPath, entry) {
      this.assertHeld()
      if (entry && files[relPath] === entry) return undefined
      if (entry) files[relPath] = entry
      else delete files[relPath]
      if (save) return save(relPath, entry)
      return undefined
    },
  }
}

/** Carries out one decided action and returns the path's new state (or null). */
async function apply(run, relPath, action, { mapped, local, remote }) {
  const { adapter } = run
  run.decided.push({ path: relPath, action })
  run.assertHeld()
  switch (action) {
    case ACTIONS.NOOP:
      return mapped
    case ACTIONS.ADOPT:
      return {
        localId: local.id,
        localVersion: local.version,
        remoteId: remote.id,
        remoteVersion: remote.version,
      }
    case ACTIONS.PUSH: {
      const content = await adapter.readLocal(local.id)
      run.assertHeld()
      const written = await adapter.writeRemote(relPath, content, {
        remoteId: remote?.id ?? null,
        expectedVersion: remote ? remote.version : null,
      })
      return {
        localId: local.id,
        localVersion: local.version,
        remoteId: written.id,
        remoteVersion: written.version,
      }
    }
    case ACTIONS.PULL: {
      const content = await adapter.readRemote(remote.id)
      run.assertHeld()
      const written = await adapter.writeLocal(relPath, content, {
        localId: local?.id ?? null,
        expectedVersion: local ? local.version : null,
      })
      return {
        localId: written.id,
        localVersion: written.version,
        remoteId: remote.id,
        remoteVersion: remote.version,
      }
    }
    case ACTIONS.CONFLICT: {
      // Keep the remote copy as a conflict file, then push the project copy
      // over the remote file. Nothing is lost on either side.
      const basePath = conflictPathFor(relPath, run.label)
      const remoteContent = await adapter.readRemote(remote.id)
      let conflictPath = basePath
      for (let attempt = 0; ; attempt++) {
        if (attempt > 0) {
          const ext = path.posix.extname(basePath)
          conflictPath = `${basePath.slice(0, basePath.length - ext.length)} ${attempt}${ext}`
        }
        if (checkPath(conflictPath)) throw new Error('Invalid conflict path')
        run.assertHeld()
        try {
          await adapter.writeLocal(conflictPath, remoteContent, {
            expectedVersion: null,
          })
          break
        } catch (err) {
          if (err?.code !== 'local_changed' || attempt >= 99) throw err
        }
      }
      run.conflicts.push({ path: relPath, conflictPath })
      const content = await adapter.readLocal(local.id)
      run.assertHeld()
      const written = await adapter.writeRemote(relPath, content, {
        remoteId: remote.id,
        expectedVersion: remote.version,
      })
      return {
        localId: local.id,
        localVersion: local.version,
        remoteId: written.id,
        remoteVersion: written.version,
      }
    }
    case ACTIONS.DELETE_LOCAL:
      await adapter.deleteLocal(local.id, relPath, {
        expectedVersion: local.version,
      })
      return null
    case ACTIONS.DELETE_REMOTE:
      await adapter.deleteRemote(remote.id, { expectedVersion: remote.version })
      return null
    case ACTIONS.UNMAP:
    case ACTIONS.FORGET:
      return null
    default:
      throw new Error(`Unknown sync action ${action}`)
  }
}

/**
 * Records an error against one path. Lost locks, revoked access and rate limits
 * stop the run (they are rethrown); everything else skips the path.
 */
function failPath(run, relPath, err) {
  run.assertHeld()
  if (
    err?.code === LOCK_LOST ||
    err?.code === 'reconnect_required' ||
    err?.status === 401 ||
    err?.status === 429
  )
    throw err
  if (err?.code === 'local_changed' || err?.code === 'remote_changed') {
    return run.skip(relPath, 'changed_during_sync')
  }
  if (err?.code === 'too_large') return run.skip(relPath, 'too_large')
  run.errors.push({ path: relPath, error: err })
  return run.skip(relPath, 'error')
}

/**
 * Decides one path, probing the remote only when the listing cannot prove the
 * deletion. Returns the decision, or null when the path is skipped.
 */
async function decidePath(run, relPath, mapped, local, remote, complete) {
  run.assertHeld()
  const reason = checkPath(relPath)
  if (reason) {
    run.skip(relPath, reason)
    return null
  }
  if (!remote && mapped && !complete) {
    run.skip(relPath, 'listing_incomplete')
    return null
  }
  try {
    let remoteGone = false
    if (!remote && mapped?.remoteId) {
      if (complete && run.adapter.listingProvesDeletion) {
        remoteGone = true
      } else {
        const probe = await run.adapter.probeRemote(mapped.remoteId)
        if (probe.state === 'error') {
          run.skip(relPath, 'remote_check_failed')
          return null
        }
        // Still exists but outside the synced area: keep the project copy, unmap it.
        if (probe.state === 'present') {
          return { relPath, action: ACTIONS.UNMAP, mapped, local, remote: null }
        }
        const accessible =
          probe.reason === 'not_found' ? await run.containerAccessible() : false
        remoteGone = hasDeletionProof(probe, accessible)
        if (!remoteGone) {
          run.skip(relPath, 'container_unreachable')
          return null
        }
      }
    }
    let action = decideEntry({ mapped, local, remote, remoteGone })
    if (!complete && REMOVAL_ACTIONS.has(action)) {
      run.skip(relPath, 'listing_incomplete')
      return null
    }
    // Identical copies need no conflict copy. This also covers a crash after the
    // remote write but before the state was saved.
    if (
      action === ACTIONS.CONFLICT &&
      (await run.adapter.sameContent(local, remote))
    ) {
      action = ACTIONS.ADOPT
    }
    return { relPath, action, mapped, local, remote }
  } catch (err) {
    failPath(run, relPath, err)
    return null
  }
}

/** Carries out a decided path and records its new state. */
async function applyPath(run, decision) {
  try {
    await run.record(
      decision.relPath,
      await apply(run, decision.relPath, decision.action, decision)
    )
  } catch (err) {
    failPath(run, decision.relPath, err)
  }
}

/**
 * Renames and moves found by entity id, before the decisions. The provider's own
 * move is used, never delete plus upload. A path moved on both sides is skipped.
 */
async function applyMoves(run, files, local, remote) {
  const localById = new Map([...local].map(([p, e]) => [e.id, p]))
  const remoteById = new Map([...remote].map(([p, e]) => [e.id, p]))
  for (const [oldPath, entry] of Object.entries(files)) {
    run.assertHeld()
    if (!entry || (local.has(oldPath) && remote.has(oldPath))) continue
    const remoteTarget =
      entry.remoteId && !remote.has(oldPath)
        ? remoteById.get(entry.remoteId)
        : undefined
    const localTarget =
      entry.localId && !local.has(oldPath)
        ? localById.get(entry.localId)
        : undefined
    if (!remoteTarget && !localTarget) continue
    const moving = [oldPath, remoteTarget, localTarget].filter(Boolean)
    if (moving.some(p => run.blocked.has(p))) {
      for (const p of moving) run.blocked.add(p)
      continue
    }
    if (checkPath(oldPath) || checkPath(remoteTarget || localTarget)) {
      for (const p of [oldPath, remoteTarget, localTarget])
        if (p) run.blocked.add(p)
      run.skip(oldPath, 'invalid_name')
      continue
    }
    if (remoteTarget && localTarget) {
      for (const p of [oldPath, remoteTarget, localTarget]) run.blocked.add(p)
      run.skip(oldPath, 'moved_on_both_sides')
      continue
    }
    try {
      if (remoteTarget) {
        if (local.has(remoteTarget)) {
          // It took the place of another file, so the target path is decided on
          // its own. The old project copy goes too, unless it has edits: then it
          // is kept, and uploaded as a new file.
          const left = local.get(oldPath)
          if (left && !isLocalChanged(entry, left)) {
            await apply(run, oldPath, ACTIONS.DELETE_LOCAL, {
              local: left,
            })
            local.delete(oldPath)
          }
          await run.record(oldPath, null)
          continue
        }
        let next = entry
        if (local.has(oldPath)) {
          const unchanged = !isLocalChanged(entry, local.get(oldPath))
          run.assertHeld()
          const moved = await run.adapter.moveLocal(
            local.get(oldPath).id,
            remoteTarget
          )
          local.delete(oldPath)
          local.set(remoteTarget, { id: moved.id, version: moved.version })
          next = {
            ...entry,
            localId: moved.id,
            localVersion: unchanged ? moved.version : entry.localVersion,
          }
        }
        await run.record(remoteTarget, next)
        await run.record(oldPath, null)
      } else {
        // It took the place of another file: both paths are decided on their own
        if (remote.has(localTarget)) continue
        let next = entry
        if (remote.has(oldPath)) {
          const unchanged = remote.get(oldPath).version === entry.remoteVersion
          run.assertHeld()
          const moved = await run.adapter.moveRemote(
            remote.get(oldPath).id,
            localTarget
          )
          remote.delete(oldPath)
          remote.set(localTarget, { id: moved.id, version: moved.version })
          next = {
            ...entry,
            remoteId: moved.id,
            remoteVersion: unchanged ? moved.version : entry.remoteVersion,
          }
        }
        await run.record(localTarget, next)
        await run.record(oldPath, null)
      }
    } catch (err) {
      run.assertHeld()
      if (err.code === LOCK_LOST || err.status === 401 || err.status === 429)
        throw err
      run.blocked.add(oldPath)
      run.blocked.add(remoteTarget || localTarget)
      run.errors.push({ path: oldPath, error: err })
      run.skip(oldPath, 'error')
    }
  }
}

/**
 * Folder removal in both directions, with the same proof rule. A folder that is
 * gone on one side is removed on the other only when canRemoveFolder allows it.
 * Returns the folder map to store: folders present on both sides.
 */
async function reconcileFolders(run, folders, local, remote, complete) {
  const next = {}
  const safeChildren = folder =>
    !run.skipped.some(s => s.path.startsWith(`${folder}/`)) &&
    canRemoveFolder(
      run.decided
        .filter(d => d.path.startsWith(`${folder}/`))
        .map(d => d.action)
    )
  const ordered = Object.entries(folders).sort(
    ([a], [b]) => b.split('/').length - a.split('/').length
  )
  for (const [folder, state] of ordered) {
    run.assertHeld()
    const localFolder = local.get(folder)
    const remoteFolder = remote.get(folder)
    const reason = checkPath(folder)
    if (reason) {
      run.skip(folder, reason)
      next[folder] = state
    } else if (
      (localFolder && localFolder.kind !== 'folder') ||
      (remoteFolder && remoteFolder.kind !== 'folder')
    ) {
      run.skip(folder, 'folder_has_unsynced_content')
      next[folder] = state
    } else if (localFolder && remoteFolder) {
      next[folder] = { localId: localFolder.id, remoteId: remoteFolder.id }
    } else if (!complete) {
      run.skip(folder, 'listing_incomplete')
      next[folder] = state
    } else if (!localFolder && !remoteFolder) {
      if (!safeChildren(folder)) {
        run.skip(folder, 'folder_has_unsynced_content')
        next[folder] = state
      }
    } else {
      try {
        if (!safeChildren(folder)) {
          run.skip(folder, 'folder_has_unsynced_content')
          next[folder] = state
          continue
        }
        if (remoteFolder) {
          // Left empty by a provider that can only delete folders recursively
          if (run.adapter.keepsRemoteFolders) continue
          run.assertHeld()
          await run.adapter.deleteRemote(remoteFolder.id, {
            expectedVersion: remoteFolder.version,
          })
        } else {
          // The complete listing already proves the folder exists, so an absent
          // folder is gone without a probe
          const proven = Boolean(run.adapter.listingProvesDeletion)
          const probe = proven
            ? { state: 'gone', reason: 'not_found' }
            : await run.adapter.probeRemote(state.remoteId)
          if (probe.state === 'present') continue
          let accessible = proven
          if (!accessible && probe.reason === 'not_found')
            accessible = await run.containerAccessible()
          if (!hasDeletionProof(probe, accessible)) {
            run.skip(
              folder,
              probe.state === 'error'
                ? 'remote_check_failed'
                : 'container_unreachable'
            )
            next[folder] = state
            continue
          }
          run.assertHeld()
          await run.adapter.deleteLocal(localFolder.id, folder, {
            expectedVersion: localFolder.version,
          })
        }
      } catch (err) {
        run.assertHeld()
        if (
          err?.code === LOCK_LOST ||
          err?.code === 'reconnect_required' ||
          err?.status === 401 ||
          err?.status === 429
        )
          throw err
        run.errors.push({ path: folder, error: err })
        run.skip(folder, 'error')
        next[folder] = state
      }
    }
  }
  for (const [folder, localFolder] of local) {
    const remoteFolder = remote.get(folder)
    if (
      !checkPath(folder) &&
      localFolder.kind === 'folder' &&
      remoteFolder?.kind === 'folder' &&
      !next[folder]
    ) {
      next[folder] = { localId: localFolder.id, remoteId: remoteFolder.id }
    }
  }
  return next
}

/** Whether the remote listing is exactly what was stored at the last sync. */
function remoteMatchesState(files, folders, remote) {
  const remoteFiles = [...remote].filter(([, e]) => e.kind !== 'folder')
  const storedFiles = Object.entries(files).filter(([, e]) => e)
  if (remoteFiles.length !== storedFiles.length) return false
  for (const [relPath, entry] of storedFiles) {
    const current = remote.get(relPath)
    if (
      !current ||
      current.kind === 'folder' ||
      String(current.id) !== String(entry.remoteId) ||
      String(current.version) !== String(entry.remoteVersion)
    )
      return false
  }
  const remoteFolders = [...remote].filter(([, e]) => e.kind === 'folder')
  const storedFolders = Object.keys(folders)
  return (
    remoteFolders.length === storedFolders.length &&
    storedFolders.every(folder => remote.get(folder)?.kind === 'folder')
  )
}

// Runs the uploads one after another, or with the adapter's concurrency
// After one job fails, no worker starts another. The rejection waits for the
// running jobs, so nothing writes after the caller releases the lease.
export async function runPool(items, concurrency, job) {
  let next = 0
  let failed = null
  await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (!failed && next < items.length) {
        try {
          await job(items[next++])
        } catch (err) {
          failed ??= { err }
        }
      }
    })
  )
  if (failed) throw failed.err
}

/**
 * List-and-compare sync. The core decides every path, then carries the
 * decisions out. Everything that writes to the project runs one step at a time.
 * Uploads (PUSH) only read the project and write the remote, so they run
 * concurrently, up to adapter.concurrency.
 *
 * The adapter provides:
 *   listLocal() -> Map<path, {id, version, kind: 'file'|'doc'|'folder'}>
 *     Documents come with their content, so readLocal needs no second read.
 *   listRemote() -> {complete, entries: Map<path, {id, version, kind}>,
 *     skipped?: Array<{path, reason}>}
 *     Remote files that cannot sync (for example Google Docs: 'not_syncable', or
 *     a second file with the same name in one folder: 'name_collision') are
 *     reported as skipped. Nothing at those paths changes on either side. A
 *     listing that cannot be completed says complete: false.
 *   readLocal(id) -> Buffer, served from the last listLocal at the version it
 *     listed. A fetch from history is used for binary files only.
 *   readRemote(id) -> Buffer
 *   writeLocal(path, content, {localId?, expectedVersion?}) -> {id, version}
 *   writeRemote(path, content, {remoteId?, expectedVersion?}) -> {id, version}
 *     Both reject with code 'local_changed' or 'remote_changed' when the version
 *     they were given no longer matches, so an edit made during a sync is never
 *     overwritten.
 *   deleteLocal(id, path, {expectedVersion}) / deleteRemote(id, {expectedVersion})
 *     Folders must also be checked empty by the adapter at deletion time.
 *   moveLocal(id, newPath) / moveRemote(id, newPath) -> {id, version}
 *   probeRemote(id) -> {state: 'present'|'gone'|'error', reason?: 'trashed'|'not_found'}
 *   containerAccessible() -> boolean. Asked at most once per run.
 *   sameContent(local, remote) -> boolean (used only when there is no base)
 *   findCollisions?(paths) -> paths that the remote side cannot tell apart
 *   keepsRemoteFolders?: true when a folder removed in the project stays, empty
 *   listingProvesDeletion?: true when a complete listing already confirmed the
 *     project folder exists. An absent file or folder is then gone, with no probe.
 *   concurrency?: number of uploads run in parallel (default 1)
 *
 * Reads and writes may reject with code 'too_large', which skips the path.
 * An absent remote path counts as deleted only when listRemote().complete is
 * true. A partial or failed listing never deletes anything.
 *
 * Options:
 *   noLocalEdits: true when the caller knows nothing in the project changed
 *     since the last sync. The remote is listed first, and when it is exactly
 *     the stored state, the run stops without reading the project.
 *
 * @param {object} args
 * @param {object} args.adapter
 * @param {object} [args.files] per-path state (see the header); updated in place
 * @param {object} [args.folders] per-folder state { localId, remoteId }
 * @param {(path: string, entry: object|null) => any} [args.save] called after each path
 * @param {string} args.label provider name, used in conflict copy names
 * @param {() => void} [args.assertHeld] throws when the project lock is lost
 * @param {AbortSignal} [args.signal]
 * @param {boolean} [args.noLocalEdits]
 * @returns {Promise<{files: object, folders: object, skipped: Array, conflicts: Array, errors: Array, actions: Array}>}
 */
export async function runListing({
  adapter,
  files = {},
  folders = {},
  save = null,
  label,
  assertHeld = () => {},
  signal,
  noLocalEdits = false,
}) {
  const guard = () => {
    signal?.throwIfAborted()
    assertHeld()
  }
  guard()
  const remoteListing = await adapter.listRemote()
  const remote = new Map(remoteListing.entries)
  const complete = remoteListing.complete === true
  const run = makeRun(adapter, files, save, guard, label)
  for (const { path: skippedPath, reason } of remoteListing.skipped ?? []) {
    run.blocked.add(skippedPath)
    run.skip(skippedPath, reason)
  }
  const result = () => ({
    files,
    folders: folders,
    skipped: run.skipped,
    conflicts: run.conflicts,
    errors: run.errors,
    actions: run.decided,
  })
  if (
    noLocalEdits &&
    complete &&
    run.skipped.length === 0 &&
    remoteMatchesState(files, folders, remote)
  ) {
    return result()
  }

  const local = new Map(await adapter.listLocal())
  const isFile = e => e.kind !== 'folder'
  const fileLocal = new Map([...local].filter(([, e]) => isFile(e)))
  const fileRemote = new Map([...remote].filter(([, e]) => isFile(e)))
  for (const p of adapter.findCollisions?.([...fileLocal.keys()]) ?? []) {
    run.blocked.add(p)
    run.skip(p, 'name_collision')
  }
  await applyMoves(run, files, fileLocal, fileRemote)

  const paths = new Set([
    ...fileLocal.keys(),
    ...fileRemote.keys(),
    ...Object.keys(files),
  ])
  const uploads = []
  for (const relPath of paths) {
    if (run.blocked.has(relPath)) continue
    const decision = await decidePath(
      run,
      relPath,
      files[relPath] ?? null,
      fileLocal.get(relPath) ?? null,
      fileRemote.get(relPath) ?? null,
      complete
    )
    if (!decision) continue
    if (decision.action === ACTIONS.PUSH) uploads.push(decision)
    else await applyPath(run, decision)
  }
  await runPool(uploads, Math.max(1, adapter.concurrency ?? 1), decision =>
    applyPath(run, decision)
  )

  const nextFolders = await reconcileFolders(
    run,
    folders,
    local,
    remote,
    complete
  )
  return {
    files,
    folders: nextFolders,
    skipped: run.skipped,
    conflicts: run.conflicts,
    errors: run.errors,
    actions: run.decided,
  }
}
