import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import logger from '@overleaf/logger'
import OError from '@overleaf/o-error'
import SyncEngine from './SyncEngine.mjs'
import { validateRepoRef } from './RepoRef.mjs'
import { classifyGitError } from './GitErrors.mjs'
import SyncFileOps from './SyncFileOps.mjs'
import { isExcludedSyncPath } from './Exclusions.mjs'
import ProjectContentIO from './ProjectContentIO.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectCreationHandler from '../../../../app/src/Features/Project/ProjectCreationHandler.mjs'
import ProjectDeleter from '../../../../app/src/Features/Project/ProjectDeleter.mjs'
import ProjectRootDocManager from '../../../../app/src/Features/Project/ProjectRootDocManager.mjs'
import { DeletedProjectReasons } from '../../../../app/src/Features/Project/DeletedProjectReasons.mjs'

export const LOCK_TTL_MS = 10 * 60 * 1000
// The lock is renewed well inside its TTL, so a slow clone or push never lets it lapse
export const LOCK_RENEW_MS = Math.floor(LOCK_TTL_MS / 3)
// Cap on what one clone or fetch may write to disk before git is stopped. Fixed
// in code: a huge or hostile repository must not fill the server's disk.
export const MAX_CLONE_BYTES = 1024 * 1024 * 1024
// A clone is a cache that the next sync can make again, so a large one is not kept
export const MAX_KEPT_CLONE_BYTES = 50 * 1024 * 1024
export const STATUS_CACHE_MS = 60 * 1000
const DEFAULT_COMMIT_MESSAGE = 'Update from Overleaf'
// Used when git reports a rate limit that carries no reset time
const GIT_RATE_LIMIT_RETRY_MS = 15 * 60 * 1000

const TEX_GITIGNORE =
  '## Core latex/pdflatex auxiliary files:\n*.aux\n*.log\n*.out\n*.toc\n' +
  '*.synctex.gz\n*.fls\n*.fdb_latexmk\n'

async function _exists(filePath) {
  try {
    await fs.stat(filePath)
    return true
  } catch {
    return false
  }
}

function _err(code, message, status) {
  const err = new Error(message)
  err.code = code
  if (status) err.status = status
  return err
}

/**
 * Remote changes to apply, as single-path operations. A rename becomes a delete
 * of the old path and an add of the new one, so each path is checked on its own.
 * A path whose content in Overleaf changed since the working tree was written
 * is skipped: the editor's version wins and the next push sends it.
 */
export function planRemoteApply(changes, before, now) {
  const ops = []
  for (const change of changes) {
    if (change.type === 'R') {
      ops.push({ type: 'D', path: change.oldPath })
      ops.push({ type: 'A', path: change.path })
    } else {
      ops.push(change)
    }
  }
  const apply = []
  const skipped = []
  for (const op of ops) {
    if (!isDeepStrictEqual(before.get(op.path), now.get(op.path))) {
      skipped.push({ path: op.path, code: 'edited_during_sync' })
    } else if (op.type === 'D' && !now.has(op.path)) {
      continue
    } else {
      apply.push(op)
    }
  }
  return { apply, skipped }
}

// Paths skipped before the apply or refused by a precondition during it
function hasEditConflict(warnings) {
  return warnings.some(w => w.code === 'edited_during_sync')
}

function updateRefusedPaths(previous, changes, warnings, remoteChanges = changes) {
  const refused = new Set(previous || [])
  const warned = new Set(warnings.map(w => w.path))
  const skipped = new Set(warnings.filter(w => w.code === 'edited_during_sync').map(w => w.path))
  for (const change of remoteChanges) {
    const deleted = change.type === 'D' ? change.path : change.type === 'R' ? change.oldPath : null
    if (deleted && !skipped.has(deleted)) refused.delete(deleted)
  }
  for (const change of changes) {
    if (change.type === 'D' || !warned.has(change.path)) refused.delete(change.path)
  }
  const removed = new Set(changes.filter(change => change.type === 'D').map(change => change.path))
  for (const warning of warnings) {
    if (String(warning.code).endsWith('_invalid_name_error') && !removed.has(warning.path)) {
      refused.add(warning.path)
    }
  }
  return [...refused]
}

// What a finished sync leaves in the project, for checkProjectChanges: the
// documents it read, replaced by the ones it wrote.
function localBase(readAt, before, written) {
  const docs = {}
  for (const { id, hash } of before.values()) {
    if (hash.startsWith('doc:')) docs[id] = hash
  }
  for (const [id, hash] of written) docs[id] = hash
  return { readAt, docs }
}

// Extends the lock only while this sync still holds it. False means the lock
// was taken over (it expired) and the caller must stop before writing.
export async function renewLock(States, projectId, token) {
  const res = await States.updateOne(
    { project_id: projectId, 'syncLock.token': token },
    { $set: { 'syncLock.expiresAt': new Date(Date.now() + LOCK_TTL_MS) } }
  )
  return (res?.matchedCount ?? res?.modifiedCount ?? 0) > 0
}

// Git jobs (clone, fetch, push) running in this process, for all providers. A
// user's own server can be slow on purpose, so those servers have their own places.
const CLOUD_SERVERS = ['https://github.com', 'https://gitlab.com', 'https://gitea.com']
export const MAX_JOBS_PER_USER = 2
export const MAX_JOBS = 10
const runningJobs = []

async function _runJob(userId, serverUrl, fn) {
  const job = { id: String(userId), cloud: !serverUrl || CLOUD_SERVERS.includes(serverUrl) }
  if (
    runningJobs.filter(({ cloud }) => cloud === job.cloud).length >= MAX_JOBS ||
    runningJobs.filter(({ id }) => id === job.id).length >= MAX_JOBS_PER_USER
  ) {
    throw _err('busy', 'too many syncs are running, try again in a moment', 409)
  }
  runningJobs.push(job)
  try {
    return await fn()
  } finally {
    runningJobs.splice(runningJobs.indexOf(job), 1)
  }
}

// Everyone who can read the project sees the last error. One without a code of
// ours may name files of this server, so its text stays in the log.
function _publicError({ code, message, at, retryAt }) {
  const own = code !== 'error' && !/^E[A-Z0-9]+$/.test(code)
  return { code, ...(own && message && { message }), ...(at && { at }), ...(retryAt && { retryAt }) }
}

// A continue that died leaves 'syncing' with its conflict still recorded
function _diedContinue({ syncState, lastError, syncLock }) {
  return (
    syncState === 'syncing' &&
    lastError?.code === 'conflict' &&
    !(syncLock?.expiresAt && new Date(syncLock.expiresAt) >= new Date())
  )
}

/**
 * Builds the sync manager for one git provider. The provider supplies what
 * differs between git hosts: credential and state storage, API calls, the
 * server a token belongs to, and the git transport settings. Locks, base
 * commits, merges and the outgoing flag are shared.
 *
 * Provider shape (see GitHubProvider.mjs for a full example):
 *   id, label, source, codePrefix, codes {emptyRepository, noDefaultBranch, ownerOnlyLink}
 *   States, routeBase, routePrefixes, rateLimitPrefix
 *   credentials {hasAccess, requireAccess, getCredentials, getAccessToken,
 *     touch, markReconnectRequired, deleteCredentials}
 *   settings() -> {reposDir, maxCloneBytes}
 *   serverUrl(creds) -> the server these credentials belong to
 *   cloudUrl?: the provider's own cloud, for providers that also allow own servers
 *   partialClone?: false for providers whose clones must be complete (see notes),
 *     or a function of the session
 *   gitConfig(session) -> Promise<string[]>, extra `-c` entries for every remote call
 *   gitUsername(creds), commitIdentity(creds) -> {name, email}, usernameOf(creds)
 *   oauthConfigured?() -> false when the sign-in to the provider's cloud is not set up
 *   repoUrl(session, repo), validateRepoRef(ref)
 *   api {getRepo, getUser, createRepo, compareCommits, listRepos, listBranches, listOrgs}
 *     each takes session first; createRepo throws code 'repo_exists' when the name is taken
 *   api.openMergeRequest?(session, repo, {title, source, target}) -> its web address
 *   audit?(action, {userId, projectId, repo})
 *
 * session(userId) is {userId, token, creds, serverUrl}. It is built only after
 * the server check passes, so a token is never sent to another server.
 */
export { validateRepoRef }

export function createGitSyncManager(provider) {
  const States = provider.States
  const codes = provider.codes
  // Project ids whose link is being created in this process
  const creatingProjects = new Set()

  function getState(projectId) {
    return States.findOne({ project_id: projectId })
  }

  // Blob-less unless the provider needs complete clones, for all or this session
  function _blobless(session) {
    const { partialClone } = provider
    return typeof partialClone === 'function' ? partialClone(session) : partialClone !== false
  }

  async function _session(userId, expectedServerUrl, existingCredentials) {
    const creds = existingCredentials || await provider.credentials.getCredentials(userId)
    if (!creds) {
      throw _err('reconnect_required', `the ${provider.label} account is not linked`, 401)
    }
    const serverUrl = provider.serverUrl(creds)
    if (expectedServerUrl && expectedServerUrl !== serverUrl) {
      throw _err(
        'server_changed',
        `the project was linked to another ${provider.label} server; link it again`,
        409
      )
    }
    const token = await provider.credentials.getAccessToken(userId, creds)
    return { userId, token, creds, serverUrl }
  }

  // Takes the project lock and returns its token, or null when a live lock is
  // held. The outgoing flag is cleared for the sync, but the value it had is
  // kept in the lock (outgoingBefore), so a failed or taken-over sync can put
  // it back. A conditional update catches an edit made between the read and
  // the claim; that case is retried.
  async function claimLock(projectId) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const now = new Date()
      const prev = await getState(projectId)
      if (!prev) return null
      if (prev.syncLock && prev.syncLock.expiresAt && new Date(prev.syncLock.expiresAt) >= now) {
        return null
      }
      const token = crypto.randomUUID()
      const outgoingBefore =
        Boolean(prev.outgoing) || Boolean(prev.syncLock?.outgoingBefore)
      const doc = await States.findOneAndUpdate(
        {
          project_id: projectId,
          $or: [
            { 'syncLock.expiresAt': { $exists: false } },
            { syncLock: null },
            { 'syncLock.expiresAt': { $lt: now } },
          ],
          outgoing: prev.outgoing ? true : { $ne: true },
        },
        {
          $set: {
            syncLock: {
              lockedAt: now,
              expiresAt: new Date(now.getTime() + LOCK_TTL_MS),
              token,
              outgoingBefore,
            },
            syncState: 'syncing',
            outgoing: false,
            updatedAt: now,
          },
        },
        { new: true }
      )
      if (doc) return token
    }
    return null
  }

  async function releaseLock(projectId, token, patch = {}) {
    await States.findOneAndUpdate(
      { project_id: projectId, 'syncLock.token': token },
      { $set: { syncLock: null, ...patch, updatedAt: new Date() } }
    )
  }

  // The outgoing value to keep when a sync ends without pushing: what it was
  // before the lock, or an edit marked while the sync ran.
  async function _outgoingAfterFailure(projectId, token) {
    const doc = await States.findOne({ project_id: projectId, 'syncLock.token': token })
    return Boolean(doc?.outgoing) || Boolean(doc?.syncLock?.outgoingBefore)
  }

  // Renews the lock on a timer during long git calls, and again at each
  // checkpoint before a write, so a lost lock stops the sync before it writes.
  function _startLock(projectId, token) {
    const lock = { lost: false }
    const timer = setInterval(() => {
      renewLock(States, projectId, token)
        .then(held => {
          if (!held) lock.lost = true
        })
        .catch(err => logger.warn({ err, projectId }, 'git sync lock renewal failed'))
    }, LOCK_RENEW_MS)
    timer.unref?.()
    lock.stop = () => clearInterval(timer)
    lock.check = async () => {
      if (lock.lost || !(await renewLock(States, projectId, token))) {
        lock.lost = true
        throw _err('lock_lost', 'the sync lock was taken over; nothing was written', 409)
      }
    }
    return lock
  }

  // Records a failure and normalises the error the route sends: git output is
  // mapped to a code, a rate limit gets a retry time, and a dead grant is marked.
  // A failed continue stays in conflict and keeps what is recorded about it.
  async function _failSync(projectId, token, userId, err, afterConflict) {
    const mapped = classifyGitError(err)
    if (!err.code && mapped) err.code = mapped.code
    if (!err.status && mapped) err.status = mapped.status
    if (err.code === 'rate_limited' && !err.retryAt) {
      err.retryAt = new Date(Date.now() + GIT_RATE_LIMIT_RETRY_MS).toISOString()
    }
    if (err.code === 'reconnect_required' && userId) {
      await provider.credentials
        .markReconnectRequired(userId)
        .catch(markErr => logger.warn({ err: markErr }, 'failed to mark reconnect'))
    }
    const lastError = {
      code: err.code || 'error',
      message: err.message,
      at: new Date(),
      ...(err.retryAt ? { retryAt: new Date(err.retryAt) } : {}),
    }
    await releaseLock(projectId, token, {
      ...(afterConflict ? { syncState: 'conflict' } : { syncState: 'error', lastError }),
      outgoing: await _outgoingAfterFailure(projectId, token),
    })
  }

  // Runs fn under the sync lock. fn releases the lock itself on success; any
  // error is recorded and rethrown here.
  async function _runLocked(projectId, userId, fn, { afterConflict = false } = {}) {
    const token = await claimLock(projectId)
    if (!token) {
      throw _err('busy', 'a sync is already in progress', 409)
    }
    const lock = _startLock(projectId, token)
    const repoDir = SyncEngine.promises.repoDirFor(provider.settings().reposDir, projectId)
    try {
      return await fn({ token, lock })
    } catch (err) {
      await _failSync(projectId, token, userId, err, afterConflict).catch(recordErr =>
        logger.error({ err: recordErr, projectId }, 'failed to record git sync error')
      )
      throw err
    } finally {
      lock.stop()
      await SyncEngine.promises.clearRepoAuth(repoDir)
      // The link was removed while this sync ran (project expired or changed owner): nothing keeps the clone
      if (!(await getState(projectId))) {
        await SyncEngine.promises.deleteRepoDir(repoDir).catch(() => {})
      } else if (await SyncEngine.promises.isOverCap(repoDir, MAX_KEPT_CLONE_BYTES)) {
        // Under the lock again, as the next sync may have started
        await _deleteCloneIfIdle(projectId).catch(err =>
          logger.warn({ err, projectId }, 'failed to remove a large git clone')
        )
      }
    }
  }

  async function _requireState(projectId) {
    const stateDoc = await getState(projectId)
    if (!stateDoc) {
      throw new OError(`project is not linked to ${provider.label}`, { projectId })
    }
    return stateDoc
  }

  async function _checkSyncAccess(projectId, stateDoc) {
    const project = await ProjectGetter.promises.getProject(projectId, { owner_ref: 1 })
    if (!project?.owner_ref) {
      const err = new Error('project not found')
      err.status = 404
      throw err
    }
    // Left over from before the project changed owner
    if (String(project.owner_ref) !== String(stateDoc.user_id)) {
      await removeProjectLink(projectId)
      throw _err(codes.ownerOnlyLink, 'the project was linked by a previous owner', 403)
    }
    await provider.credentials.requireAccess(stateDoc.user_id)
  }

  // The commit pushed to the conflict branch: the project as it was when the
  // conflict was found. Null when it is gone from both sides.
  async function _conflictCommit(repoDir, lastError) {
    // Conflicts recorded before the sha was stored have only the branch name
    const ref = lastError?.sha || lastError?.message
    return ref ? SyncEngine.promises.findCommit(repoDir, ref) : null
  }

  // Brings the clone to a known state: the commit the project was last equal
  // to, with the origin branch fetched. That is the last synced commit or, once
  // a conflict was merged by hand, the commit on the conflict branch.
  // onOrigin tells whether the origin branch still contains it. base is null
  // when the last synced commit no longer exists anywhere.
  // died: the sync before this one never ended and may have left a damaged clone.
  async function _prepareRepo(projectId, stateDoc, { afterConflict = false, died = false } = {}) {
    // The server check happens inside _session, before any token is fetched
    const session = await _session(stateDoc.user_id, stateDoc.serverUrl)
    const { token, creds } = session
    await provider.credentials.touch(stateDoc.user_id)
    const repoDir = SyncEngine.promises.repoDirFor(provider.settings().reposDir, projectId)
    const gitConfig = await provider.gitConfig(session)
    const username = provider.gitUsername(creds)
    const maxBytes = provider.settings().maxCloneBytes || MAX_CLONE_BYTES
    const remote = { gitConfig, username, maxBytes }
    const branch = stateDoc.repoDefaultBranch
    // Blob-less clones fetch missing file contents during checkout and merge.
    // Those lazy fetches inherit gitConfig from setRepoAuth.
    const repoUrl = provider.repoUrl(session, stateDoc.repo)
    if (died || (await SyncEngine.promises.isInterrupted(repoDir))) {
      await SyncEngine.promises.deleteRepoDir(repoDir)
    }
    const exists = await SyncEngine.promises.ensureRepoExists(repoDir)
    if (exists) {
      const origin = await SyncEngine.promises.runGit(repoDir, ['config', '--get-all', 'remote.origin.url'])
      if (origin.stdout.trim() !== repoUrl) {
        throw _err('remote_url_changed', 'the cached repository origin does not match the linked repository', 409)
      }
    }
    await SyncEngine.promises.setRepoAuth(repoDir, { token, username, gitConfig, maxBytes })
    if (!exists) {
      await SyncEngine.promises.cloneRepo(repoDir, repoUrl, branch, token, {
        ...remote,
        blobless: _blobless(session),
      })
    }
    await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
    await SyncEngine.promises.fetchOrigin(repoDir, token, remote)
    await SyncEngine.promises.checkTreeSize(repoDir, `origin/${branch}`)
    if (!stateDoc.lastSyncedCommitSha) {
      throw _err('no_sync_base', 'the project has no last synced commit; link it again', 409)
    }
    const conflictSha = afterConflict
      ? await _conflictCommit(repoDir, stateDoc.lastError)
      : null
    let base = conflictSha || stateDoc.lastSyncedCommitSha
    const onOrigin = await SyncEngine.promises.isAncestor(repoDir, base, `origin/${branch}`)
    if (!onOrigin && !conflictSha) base = await SyncEngine.promises.findCommit(repoDir, base)
    await SyncEngine.promises.resetToCommit(repoDir, branch, base || `origin/${branch}`)
    return { session, token, creds, repoDir, remote, branch, base, onOrigin, conflictSha }
  }

  // Combines the local commit with origin. A base that is not on origin gives
  // git no common history to merge from, so the local commit is replayed there.
  // Without any base the two sides cannot be compared: a difference is a conflict.
  async function _mergeWithOrigin({ repoDir, branch, base, onOrigin }) {
    if (onOrigin) return SyncEngine.promises.mergeOrigin(repoDir, branch)
    if (base) return SyncEngine.promises.replayOnOrigin(repoDir, branch, base)
    return { conflict: !(await SyncEngine.promises.sameTree(repoDir, `origin/${branch}`)) }
  }

  // Opens a merge request for the conflict branch, where the provider has them.
  // The branch alone is enough to continue, so a failure here is only logged.
  async function _openMergeRequest(session, stateDoc, source) {
    try {
      return await provider.api.openMergeRequest?.(session, stateDoc.repo, {
        title: DEFAULT_COMMIT_MESSAGE,
        source,
        target: stateDoc.repoDefaultBranch,
      })
    } catch (err) {
      logger.warn({ err, projectId: stateDoc.project_id }, 'failed to open a merge request')
    }
  }

  /**
   * One sync: write Overleaf content into the clone on top of the stored base,
   * merge origin, apply what the remote added, then push and store the
   * merged commit as the new base. Each step is written so that a failure at any
   * point leaves the base where it was, and a retry never reverts either side.
   * afterConflict continues once the conflict branch was merged by hand.
   */
  async function _sync(projectId, { commitMessage, afterConflict = false }) {
    const stateDoc = await _requireState(projectId)
    await _checkSyncAccess(projectId, stateDoc)
    const userId = stateDoc.user_id
    // Only an expired lock can be taken over
    const died = Boolean(stateDoc.syncLock)
    return _runLocked(projectId, userId, async ({ token: lockToken, lock }) => {
      const prepared = await _prepareRepo(projectId, stateDoc, { afterConflict, died })
      const { session, token, creds, repoDir, remote, branch, onOrigin, conflictSha } = prepared
      const originSha = (
        await SyncEngine.promises.runGit(repoDir, ['rev-parse', `origin/${branch}`])
      ).stdout.trim()
      const conflictBranch = stateDoc.lastError?.message
      // Nothing reached the branch since the conflict, so nothing was merged.
      // Continuing would drop the project's side of the conflict.
      if (conflictSha && !onOrigin && stateDoc.lastError.remoteSha === originSha) {
        await releaseLock(projectId, lockToken, {
          syncState: 'conflict',
          outgoing: await _outgoingAfterFailure(projectId, lockToken),
        })
        return { code: 'notMerged', branchName: conflictBranch }
      }
      const notes = {
        ...(!onOrigin && !conflictSha && { historyRewritten: true }),
        // Merged without its commit (squash), or not merged at all: say where it is
        ...(!onOrigin && conflictSha && { keptBranch: conflictBranch }),
      }
      const identity = provider.commitIdentity(creds)
      const before = new Map()
      const written = new Map()
      const readAt = new Date()
      await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
      await ProjectContentIO.promises.materializeProject(projectId, repoDir, {
        snapshot: before,
        keep: new Set(stateDoc.refusedPaths || []),
      })
      await lock.check()
      await SyncEngine.promises.commitAll(
        repoDir,
        commitMessage || DEFAULT_COMMIT_MESSAGE,
        identity.name,
        identity.email,
        isExcludedSyncPath
      )
      const localHead = await SyncEngine.promises.getHeadSha(repoDir)
      let { conflict } = await _mergeWithOrigin(prepared)
      // Git follows renames: an edit of a file that the remote moved into a CI
      // folder lands in the CI file. Only a person may merge that.
      if (
        !conflict &&
        (await SyncEngine.promises.changedPaths(repoDir, `origin/${branch}`, 'HEAD')).some(isExcludedSyncPath)
      ) {
        await SyncEngine.promises.runGit(repoDir, ['reset', '--hard', localHead, '--'])
        conflict = true
      }
      if (conflict) {
        const branchName = await SyncEngine.promises.pushRescueBranch(repoDir, token, remote)
        const mergeRequestUrl = await _openMergeRequest(session, stateDoc, branchName)
        await releaseLock(projectId, lockToken, {
          syncState: 'conflict',
          outgoing: await _outgoingAfterFailure(projectId, lockToken),
          lastError: {
            code: 'conflict',
            message: branchName,
            at: new Date(),
            sha: localHead,
            remoteSha: originSha,
            mergeRequestUrl,
          },
        })
        return { code: 'conflict', branchName, mergeRequestUrl, ...notes }
      }
      const mergedSha = await SyncEngine.promises.getHeadSha(repoDir)
      const changes = await SyncEngine.promises.diffChangeSet(repoDir, localHead, mergedSha)
      await lock.check()
      await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
      const now = await ProjectContentIO.promises.snapshotProject(projectId)
      const { apply, skipped } = planRemoteApply(changes, before, now)
      const ctx = { source: provider.source, codePrefix: provider.codePrefix, expected: now, written }
      const warnings = apply.length
        ? await SyncFileOps.promises.applyChangeSet(projectId, userId, repoDir, apply, ctx)
        : []
      warnings.push(...skipped)
      // Paths Overleaf refused stay in the repo; they are recorded so that later
      // commits keep them too, and they never block the base from advancing.
      const refused = updateRefusedPaths(stateDoc.refusedPaths, apply, warnings, changes)
      await lock.check()

      const patch = {
        syncState: 'idle',
        lastError: null,
        refusedPaths: refused,
        status: { incomingCommits: 0, checkedAt: new Date() },
      }
      // A path the editor changed during the sync was not applied. The base stays
      // where it was, so the next merge sees the conflict and nothing is reverted.
      const advance = !hasEditConflict(warnings)
      if (advance) patch.localBase = localBase(readAt, before, written)
      else patch.outgoing = true
      // Both sides can hold the same content already, e.g. after a sync that failed
      // midway. Pushing would only add an empty merge commit.
      const pushed =
        mergedSha !== originSha &&
        !(await SyncEngine.promises.sameTree(repoDir, `origin/${branch}`))
      if (pushed) await SyncEngine.promises.pushRef(repoDir, 'HEAD', branch, token, remote)
      if (advance) patch.lastSyncedCommitSha = pushed ? mergedSha : originSha
      await releaseLock(projectId, lockToken, patch)
      return {
        code: pushed || apply.length ? 'ok' : 'upToDate',
        sha: mergedSha,
        warnings,
        ...notes,
      }
    }, { afterConflict })
  }

  async function sync(projectId, commitMessage) {
    const stateDoc = await _requireState(projectId)
    const { syncState, lastError } = stateDoc
    // The open conflict comes first: another sync would only push a second
    // branch and open a second merge request for it
    if ((syncState === 'conflict' || _diedContinue(stateDoc)) && lastError?.code === 'conflict') {
      return {
        code: 'conflict',
        branchName: lastError.message,
        mergeRequestUrl: lastError.mergeRequestUrl,
      }
    }
    return _runJob(stateDoc.user_id, stateDoc.serverUrl, () => _sync(projectId, { commitMessage }))
  }

  async function continueAfterManualMerge(projectId) {
    const stateDoc = await _requireState(projectId)
    if (stateDoc.syncState !== 'conflict' && !_diedContinue(stateDoc)) {
      const err = new Error('project is not awaiting a manual merge')
      err.code = 'notInConflict'
      throw err
    }
    return _runJob(stateDoc.user_id, stateDoc.serverUrl, () => _sync(projectId, { afterConflict: true }))
  }

  async function _accountServer(userId) {
    const creds = await provider.credentials.getCredentials(userId)
    return creds && provider.serverUrl(creds)
  }

  async function importProject(userId, params) {
    return _runJob(userId, await _accountServer(userId), () => _importProject(userId, params))
  }

  async function _importProject(userId, { repoOwner, repoName, branch, projectName }) {
    provider.validateRepoRef({ owner: repoOwner, name: repoName, branch })
    const session = await _session(userId)
    const repoInfo = await provider.api.getRepo(session, repoOwner, repoName)
    if (repoInfo.size === 0) {
      const err = new Error('repository is empty')
      err.code = codes.emptyRepository
      throw err
    }
    const targetBranch = branch || repoInfo.default_branch
    if (!targetBranch) {
      const err = new Error('repository has no default branch')
      err.code = codes.noDefaultBranch
      throw err
    }
    const project = await ProjectCreationHandler.promises.createBlankProject(
      userId,
      projectName || repoName
    )
    const repoDir = SyncEngine.promises.repoDirFor(provider.settings().reposDir, project._id)
    const repo = { owner: repoOwner, name: repoName }
    const username = provider.gitUsername(session.creds)
    const gitConfig = await provider.gitConfig(session)
    const written = new Map()
    const ctx = { source: provider.source, codePrefix: provider.codePrefix, written }
    try {
      await SyncEngine.promises.setRepoAuth(repoDir, {
        token: session.token,
        username,
        gitConfig,
        maxBytes: provider.settings().maxCloneBytes || MAX_CLONE_BYTES,
      })
      await SyncEngine.promises.cloneRepo(
        repoDir,
        provider.repoUrl(session, repo),
        targetBranch,
        session.token,
        {
          gitConfig,
          username,
          maxBytes: provider.settings().maxCloneBytes || MAX_CLONE_BYTES,
          blobless: _blobless(session),
        }
      )
      const readAt = new Date()
      const warnings = await SyncFileOps.promises.applyImportTree(project._id, userId, repoDir, ctx)
      await SyncEngine.promises.clearRepoAuth(repoDir)
      const headSha = await SyncEngine.promises.getHeadSha(repoDir)
      await States.create({
        project_id: project._id,
        user_id: userId,
        repo,
        repoDefaultBranch: targetBranch,
        serverUrl: session.serverUrl,
        lastSyncedCommitSha: headSha,
        syncState: 'idle',
        refusedPaths: updateRefusedPaths([], [], warnings),
        localBase: localBase(readAt, new Map(), written),
      })
      await ProjectRootDocManager.promises
        .setRootDocAutomatically(project._id)
        .catch(err => logger.warn({ err, projectId: project._id }, 'could not set the root document'))
      // The first sync clones again, so imports that are never synced use no disk
      await SyncEngine.promises.deleteRepoDir(repoDir).catch(() => {})
      await provider.audit?.('link', { userId, projectId: project._id, repo })
      return { projectId: project._id.toString(), warnings }
    } catch (err) {
      await SyncEngine.promises.clearRepoAuth(repoDir)
      await ProjectDeleter.promises
        .deleteProject(project._id, {
          deletedReason: DeletedProjectReasons.GITHUB_IMPORT_FAILURE,
        })
        .catch(deleteErr => logger.err({ err: deleteErr }, 'failed to delete failed import project'))
      await SyncEngine.promises.deleteRepoDir(repoDir).catch(() => {})
      throw err
    }
  }

  // The repository a link was made to, or the one a retry can adopt: an empty
  // repository with the requested name, owned by the same account.
  async function _repoForLink(session, { name, isPrivate, orgLogin, ownerLogin }) {
    try {
      return await provider.api.createRepo(session, { name, isPrivate, orgLogin })
    } catch (err) {
      if (err.code !== 'repo_exists') throw err
      const existing = await provider.api.getRepo(session, ownerLogin, name)
      if (existing.size !== 0) {
        throw _err(
          'repo_name_taken',
          `the repository ${ownerLogin}/${name} already exists and is not empty; choose another name`,
          409
        )
      }
      return existing
    }
  }

  async function createRepoAndLink(userId, projectId, params) {
    return _runJob(userId, await _accountServer(userId), () => _createRepoAndLink(userId, projectId, params))
  }

  async function _createRepoAndLink(userId, projectId, { name, owner, isPrivate }) {
    if (owner) provider.validateRepoRef({ owner, name })
    if (creatingProjects.has(String(projectId))) {
      throw _err('busy', 'a link for this project is already being created', 409)
    }
    creatingProjects.add(String(projectId))
    try {
      const existing = await getState(projectId)
      if (existing) {
        const err = new Error('project is already linked')
        err.code = 'alreadyLinked'
        throw err
      }
      const project = await ProjectGetter.promises.getProject(projectId, { owner_ref: 1 })
      if (!project || String(project.owner_ref) !== String(userId)) {
        const err = new Error(`only the project owner can link to ${provider.label}`)
        err.code = codes.ownerOnlyLink
        throw err
      }
      const session = await _session(userId)
      const { creds } = session
      const me = await provider.api.getUser(session)
      provider.validateRepoRef({ owner: owner || me.login, name })
      const orgLogin = owner && owner !== me.login ? owner : null
      const repo = await _repoForLink(session, {
        name,
        isPrivate,
        orgLogin,
        ownerLogin: orgLogin || me.login,
      })
      const repoRef = { owner: repo.owner.login, name: repo.name }
      const defaultBranch = repo.default_branch || 'main'
      const repoDir = `${SyncEngine.promises.repoDirFor(provider.settings().reposDir, projectId)}-${crypto.randomUUID()}`
      const gitConfig = await provider.gitConfig(session)
      const username = provider.gitUsername(creds)
      const identity = provider.commitIdentity(creds)
      try {
        await SyncEngine.promises.createRepo(repoDir, provider.repoUrl(session, repoRef), defaultBranch)
        const before = new Map()
        const readAt = new Date()
        await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
        await ProjectContentIO.promises.materializeProject(projectId, repoDir, {
          snapshot: before,
        })
        // After materialize, not before: materializeProject prunes the working tree
        // down to Overleaf's content, which would drop a .gitignore written first.
        // Skip it when the project already ships one of its own.
        if (!(await _exists(`${repoDir}/.gitignore`))) {
          await fs.writeFile(`${repoDir}/.gitignore`, TEX_GITIGNORE)
        }
        await SyncEngine.promises.commitAll(repoDir, 'Import from Overleaf', identity.name, identity.email)
        await SyncEngine.promises.pushRef(repoDir, 'HEAD', defaultBranch, session.token, {
          gitConfig,
          username,
        })
        const headSha = await SyncEngine.promises.getHeadSha(repoDir)
        await States.create({
          project_id: projectId,
          user_id: userId,
          repo: repoRef,
          repoDefaultBranch: defaultBranch,
          serverUrl: session.serverUrl,
          lastSyncedCommitSha: headSha,
          syncState: 'idle',
          localBase: localBase(readAt, before, new Map()),
        })
        await provider.audit?.('link', { userId, projectId, repo: repoRef })
        await SyncEngine.promises.deleteRepoDir(repoDir).catch(() => {})
        return { repo: repoRef }
      } catch (err) {
        // The remote repository is never deleted here: it may hold pushed work.
        // A retry adopts it if it is still empty, or reports it by name.
        await SyncEngine.promises.deleteRepoDir(repoDir).catch(() => {})
        // The route sees only the wrapped error, so a refused token is marked here
        if ((err.code || classifyGitError(err)?.code) === 'reconnect_required') {
          await provider.credentials
            .markReconnectRequired(userId)
            .catch(markErr => logger.warn({ err: markErr }, 'failed to mark reconnect'))
        }
        const wrapped = _err(
          'repo_created_not_linked',
          `${repoRef.owner}/${repoRef.name} was created but the project could not be linked (${err.message}); retry the link to continue with it`,
          409
        )
        wrapped.repo = repoRef
        throw wrapped
      }
    } finally {
      creatingProjects.delete(String(projectId))
    }
  }

  async function unlinkProject(projectId) {
    const stateDoc = await getState(projectId)
    if (!stateDoc) return
    const token = await claimLock(projectId)
    if (!token) {
      const err = new Error('cannot unlink while a sync is in progress')
      err.code = 'busy'
      throw err
    }
    await States.deleteOne({ project_id: projectId })
    const repoDir = SyncEngine.promises.repoDirFor(provider.settings().reposDir, projectId)
    await SyncEngine.promises.deleteRepoDir(repoDir).catch(() => {})
    await provider.audit?.('unlink', {
      userId: stateDoc.user_id,
      projectId,
      repo: stateDoc.repo,
    })
  }

  // Deletes a clone only when no sync holds the project lock. The lock is taken
  // without touching `outgoing` or syncState, so pending edits stay flagged.
  async function _deleteCloneIfIdle(projectId) {
    const now = new Date()
    const token = crypto.randomUUID()
    const claimed = await States.findOneAndUpdate(
      {
        project_id: projectId,
        $or: [
          { 'syncLock.expiresAt': { $exists: false } },
          { syncLock: null },
          { 'syncLock.expiresAt': { $lt: now } },
        ],
      },
      {
        $set: {
          syncLock: { lockedAt: now, expiresAt: new Date(now.getTime() + LOCK_TTL_MS), token },
        },
      },
      { new: true }
    )
    if (!claimed) return false
    try {
      await SyncEngine.promises.deleteRepoDir(
        SyncEngine.promises.repoDirFor(provider.settings().reposDir, projectId)
      )
    } finally {
      await releaseLock(projectId, token)
    }
    return true
  }

  async function _deleteClonesForUser(userId) {
    const states = await States.find({ user_id: userId })
    for (const stateDoc of states) {
      await _deleteCloneIfIdle(stateDoc.project_id).catch(err =>
        logger.warn({ err, projectId: stateDoc.project_id }, 'failed to remove git clone')
      )
    }
  }

  // Account unlinked (user, admin or removeGithub): credentials go, project links
  // stay with their last synced commit, so syncing resumes after a relink.
  async function unlinkAccount(userId) {
    await _deleteClonesForUser(userId)
    await provider.credentials.deleteCredentials(userId)
  }

  // Account deleted: links and clones go as well
  async function unlinkAllForUser(userId) {
    await _deleteClonesForUser(userId)
    await States.deleteMany({ user_id: userId })
    await provider.credentials.deleteCredentials(userId)
  }

  async function getStatus(projectId) {
    const stateDoc = await getState(projectId)
    if (!stateDoc) return { linked: false }
    const project = await ProjectGetter.promises.getProject(projectId, { owner_ref: 1 }).catch(() => null)
    const ownerId = project?.owner_ref
    // Left over from before the project changed owner
    if (ownerId && String(ownerId) !== String(stateDoc.user_id)) {
      await removeProjectLink(projectId)
      return { linked: false }
    }
    const creds = await provider.credentials.getCredentials(stateDoc.user_id)
    const allowed = await provider.credentials.hasAccess(stateDoc.user_id)
    // No credentials means the account is unlinked: the UI offers a relink
    const reconnectRequired = !creds || Boolean(creds.reconnectRequired)
    const serverChanged =
      Boolean(creds) && Boolean(stateDoc.serverUrl) && stateDoc.serverUrl !== provider.serverUrl(creds)
    const base = {
      linked: true,
      reconnectRequired,
      serverChanged,
      canSync: allowed && !reconnectRequired && !serverChanged,
      repo: stateDoc.repo,
      branch: stateDoc.repoDefaultBranch,
      syncState: _diedContinue(stateDoc) ? 'conflict' : stateDoc.syncState,
      outgoing: Boolean(stateDoc.outgoing),
      lastError: stateDoc.lastError ? _publicError(stateDoc.lastError) : null,
      conflictBranch:
        stateDoc.lastError?.code === 'conflict' ? stateDoc.lastError.message : null,
      mergeRequestUrl: stateDoc.lastError?.mergeRequestUrl,
    }
    const cache = stateDoc.status
    if (
      stateDoc.lastSyncedCommitSha &&
      cache?.checkedAt &&
      Date.now() - new Date(cache.checkedAt).getTime() < STATUS_CACHE_MS
    ) {
      return { ...base, incoming: cache.incomingCommits || 0 }
    }
    // A token is used only for the server the link was made on
    if (!base.canSync) return { ...base, incoming: cache?.incomingCommits || 0 }
    try {
      if (!ownerId) return { ...base, incoming: cache?.incomingCommits || 0 }
      const session = await _session(stateDoc.user_id, stateDoc.serverUrl, creds)
      const cmp = await provider.api.compareCommits(
        session,
        stateDoc.repo.owner,
        stateDoc.repo.name,
        stateDoc.lastSyncedCommitSha,
        stateDoc.repoDefaultBranch
      )
      await States.updateOne(
        { project_id: projectId },
        { $set: { status: { incomingCommits: cmp.ahead_by, checkedAt: new Date() } } }
      )
      return { ...base, incoming: cmp.ahead_by }
    } catch (err) {
      logger.warn({ err, projectId }, 'git status compare failed')
      // Also cached, or a failing server would be asked on every read
      await States.updateOne(
        { project_id: projectId },
        { $set: { status: { incomingCommits: cache?.incomingCommits || 0, checkedAt: new Date() } } }
      )
      return { ...base, incoming: cache?.incomingCommits || 0 }
    }
  }

  // The user's linked projects for the sync management page. Only the database is
  // read, so new commits on the server are not counted here.
  async function listProjects(userId) {
    const rows = await States.find(
      { user_id: userId },
      {
        project_id: 1,
        repo: 1,
        repoDefaultBranch: 1,
        serverUrl: 1,
        syncState: 1,
        syncLock: 1,
        outgoing: 1,
        lastError: 1,
        'localBase.readAt': 1,
      }
    ).lean()
    if (rows.length === 0) return []
    const creds = await provider.credentials.getCredentials(userId)
    // No credentials: the user unlinked the account. The links are kept for a
    // later relink and listed as stopped, which is not an error.
    const blocked =
      creds &&
      (!(await provider.credentials.hasAccess(userId))
        ? 'disabled_by_admin'
        : creds.reconnectRequired
          ? 'reconnect_required'
          : null)
    const now = new Date()
    return rows.map(row => {
      // Linked on another server than the account is on now
      const moved = creds && row.serverUrl && row.serverUrl !== provider.serverUrl(creds)
      let state = row.outgoing ? 'pending' : 'up_to_date'
      if (!creds) state = 'stopped'
      else if (row.syncLock?.expiresAt > now) state = 'syncing'
      else if (moved) state = 'failed'
      else if (row.syncState === 'conflict' || _diedContinue(row)) state = 'conflict'
      else if (blocked || row.syncState === 'error') state = 'failed'
      return {
        provider: provider.id,
        projectId: String(row.project_id),
        folder: `${row.repo.owner}/${row.repo.name}`,
        branch: row.repoDefaultBranch,
        canSync: false,
        state,
        error:
          state !== 'failed'
            ? undefined
            : moved
              ? { code: 'server_changed' }
              : blocked
                ? { code: blocked }
                : row.lastError && _publicError(row.lastError),
        // Set by a sync that succeeded, and kept through a conflict or a failure
        lastSyncedAt: row.localBase?.readAt,
        conflicts: 0,
        skipped: 0,
        url: row.serverUrl ? `${row.serverUrl}/${row.repo.owner}/${row.repo.name}` : undefined,
      }
    })
  }

  // Always recorded, also during a sync: claimLock clears the flag at the start of
  // a sync, so an edit made while the sync runs survives to the next one.
  async function markProjectModified(projectId) {
    await States.updateOne({ project_id: projectId }, { $set: { outgoing: true } })
  }

  // Runs once edits have settled (see createChangeHooks). A document with the
  // content of the last sync was written or already sent by that sync.
  async function checkProjectChanges(projectId, { docIds, changedAt }) {
    const stateDoc = await States.findOne(
      { project_id: projectId },
      { outgoing: 1, syncLock: 1, localBase: 1 }
    )
    if (!stateDoc) return 'unlinked'
    const lockedUntil = stateDoc.syncLock?.expiresAt
    if (lockedUntil && new Date(lockedUntil) >= new Date()) return 'busy'
    if (stateDoc.outgoing) return
    const base = stateDoc.localBase
    let changed = !base || (Boolean(changedAt) && changedAt > base.readAt)
    for (const docId of docIds) {
      if (changed) break
      // Mongoose does not store an empty docs
      changed = (await ProjectContentIO.promises.getDocHash(projectId, docId)) !== base.docs?.[docId]
    }
    if (changed) await markProjectModified(projectId)
  }

  // The clone is only a cache: removing it while a sync runs would break that sync
  async function onProjectInactive(projectId) {
    await _deleteCloneIfIdle(projectId).catch(err =>
      logger.warn({ err, projectId }, 'failed to remove idle git clone')
    )
  }

  // For a purged project, or one that changed owner. A running sync stops at its
  // next lock check (the link is gone) and removes its clone when it ends.
  async function removeProjectLink(projectId) {
    await _deleteCloneIfIdle(projectId).catch(err =>
      logger.warn({ err, projectId }, 'failed to remove idle git clone')
    )
    await States.deleteOne({ project_id: projectId })
  }

  async function onUserRemoved(userId) {
    await unlinkAllForUser(userId)
  }

  return {
    LOCK_TTL_MS,
    LOCK_RENEW_MS,
    STATUS_CACHE_MS,
    promises: {
      getState,
      sync,
      continueAfterManualMerge,
      importProject,
      createRepoAndLink,
      unlinkProject,
      unlinkAccount,
      unlinkAllForUser,
      getStatus,
      listProjects,
      markProjectModified,
      checkProjectChanges,
      onProjectInactive,
      removeProjectLink,
      onUserRemoved,
    },
  }
}
