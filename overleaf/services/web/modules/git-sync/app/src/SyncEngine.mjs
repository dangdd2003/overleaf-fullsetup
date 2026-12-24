import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import logger from '@overleaf/logger'
import { classifyGitError, gitError } from './GitErrors.mjs'

export const GIT_OP_TIMEOUT_MS = 5 * 60 * 1000
export const RESCUE_BRANCH_PREFIX = 'overleaf-sync-'

// The server's environment holds its secrets (database URLs, session and
// OAuth secrets), so git only gets what it needs: its path, home and proxy
// settings, and no system or user git configuration.
const GIT_ENV_KEYS = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
]

// Transport policy for every git call: only https remotes, and no redirect to
// another host, so a repository URL can never make the server read a local path
// or follow a redirect to a host it was not configured with.
const TRANSPORT_CONFIG = [
  'http.followRedirects=false',
  'protocol.allow=never',
  'protocol.https.allow=always',
]

function _configEnv(entries) {
  const env = { GIT_CONFIG_COUNT: String(entries.length) }
  entries.forEach((entry, index) => {
    const separator = entry.indexOf('=')
    env[`GIT_CONFIG_KEY_${index}`] = entry.slice(0, separator)
    env[`GIT_CONFIG_VALUE_${index}`] = entry.slice(separator + 1)
  })
  return env
}

function _gitEnv(extra = {}, gitConfig = []) {
  const env = {}
  for (const key of GIT_ENV_KEYS) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  return {
    ...env,
    ..._configEnv([...TRANSPORT_CONFIG, ...gitConfig]),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    ...extra,
  }
}

// Per-repository auth for git calls that reach the network without an explicit
// token: a blob-less clone fetches missing blobs during checkout, merge and reset.
const repoAuth = new Map()

// The token travels only in the child's environment. The askpass script on disk
// reads it from there, so no file in the clone or the temp dir holds the secret.
// gitConfig is kept too, so git calls that reach the remote later (lazy blob
// fetches) run under the same transport limits as the explicit ones.
async function setRepoAuth(repoDir, { token, username, gitConfig = [], maxBytes }) {
  await clearRepoAuth(repoDir)
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghsync-askpass-'))
  const scriptPath = await writeAskpassScript(tmpDir)
  repoAuth.set(repoDir, {
    dir: tmpDir,
    env: _authEnv(scriptPath, token, username),
    gitConfig,
    maxBytes,
  })
}

async function clearRepoAuth(repoDir) {
  const entry = repoAuth.get(repoDir)
  if (!entry) return
  repoAuth.delete(repoDir)
  await fs.rm(entry.dir, { recursive: true, force: true }).catch(() => {})
}

// Bytes under dir, walked without following symlinks
async function _dirBytes(dir) {
  let total = 0
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      total += await _dirBytes(abs)
    } else if (entry.isFile()) {
      total += (await fs.stat(abs).catch(() => ({ size: 0 }))).size
    }
  }
  return total
}

function _tooLarge(maxBytes) {
  const err = new Error(`repository exceeds the sync size limit of ${maxBytes} bytes`)
  err.code = 'project_too_large'
  err.status = 413
  return err
}

async function runGit(repoDir, args, opts = {}) {
  const auth = repoAuth.get(repoDir)
  const authWatch = auth?.maxBytes && { dir: repoDir, maxBytes: auth.maxBytes }
  const watch = authWatch && (!opts.watch || authWatch.maxBytes <= opts.watch.maxBytes)
    ? authWatch
    : opts.watch
  return new Promise((resolve, reject) => {
    let tooLarge = false
    let timer = null
    let checking = Promise.resolve()
    const child = execFile(
      'git',
      args,
      {
        cwd: repoDir,
        env: _gitEnv(
          { ...(auth?.env || {}), ...(opts.env || {}) },
          opts.gitConfig ?? auth?.gitConfig
        ),
        timeout: opts.timeoutMs || GIT_OP_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        detached: Boolean(watch) && process.platform !== 'win32',
      },
      async (error, stdout, stderr) => {
        if (timer) clearInterval(timer)
        await checking
        // Check even on failure: a fast lazy fetch may finish between polls.
        if (watch && (tooLarge || (await _dirBytes(watch.dir)) > watch.maxBytes)) {
          await fs.rm(watch.dir, { recursive: true, force: true }).catch(() => {})
          reject(_tooLarge(watch.maxBytes))
          return
        }
        if (error) {
          const message = (stderr || stdout || error.message || '').trim()
          logger.warn({ args: args[0], repoDir, stderr: message }, 'git command failed')
          const exitCode = typeof error.code === 'number' ? error.code : null
          reject(gitError({ stdout, stderr, output: message, exitCode }))
          return
        }
        resolve({ stdout, stderr })
      }
    )
    // Any git command can spawn a lazy fetch. Kill its whole process group so
    // subprocesses cannot continue downloading after the parent is stopped.
    if (watch) {
      timer = setInterval(() => {
        checking = checking.then(async () => {
          if ((await _dirBytes(watch.dir)) > watch.maxBytes && !tooLarge) {
            tooLarge = true
            try {
              if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
              else child.kill('SIGKILL')
            } catch {
              child.kill('SIGKILL')
            }
          }
        })
      }, watch.intervalMs || 250)
      timer.unref?.()
    }
  })
}

async function writeAskpassScript(dir) {
  const targetDir = dir || (await fs.mkdtemp(path.join(os.tmpdir(), 'ghsync-askpass-')))
  const scriptPath = path.join(targetDir, 'gh-askpass.sh')
  // git asks for the username and the password through the same script
  await fs.writeFile(
    scriptPath,
    '#!/bin/sh\ncase "$1" in\nUsername*) printf "%s" "$GH_SYNC_USERNAME" ;;\n*) printf "%s" "$GH_SYNC_TOKEN" ;;\nesac\n',
    { mode: 0o700 }
  )
  return scriptPath
}

function _authEnv(askpassPath, token, username) {
  if (!token) return {}
  return {
    GIT_ASKPASS: askpassPath,
    GH_SYNC_TOKEN: token,
    // Providers differ on the username they expect with an access token
    // (GitHub accepts any non-empty one); the password is always the token.
    GH_SYNC_USERNAME: username || 'x-access-token',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  }
}

async function _withAuth(token, fn, username) {
  if (!token) return fn({})
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghsync-askpass-'))
  try {
    const scriptPath = await writeAskpassScript(tmpDir)
    const env = _authEnv(scriptPath, token, username)
    return await fn(env)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

function repoDirFor(reposDir, projectId) {
  return path.join(reposDir, String(projectId))
}

async function setConfig(repoDir, key, value) {
  await runGit(repoDir, ['config', key, value])
}

// A blob-less clone downloads history and trees now and file contents only
// when git needs them. A server without filter support makes git warn and
// fall back to a full clone, so the flag is safe to pass unconditionally.
async function cloneRepo(repoDir, httpsUrl, branch, token, opts = {}) {
  await fs.mkdir(repoDir, { recursive: true })
  const watch = opts.maxBytes
    ? { dir: repoDir, maxBytes: opts.maxBytes }
    : null
  try {
    await _withAuth(
      token,
      async env => {
        await runGit(
          path.dirname(repoDir),
          [
            'clone',
            ...(opts.blobless === false ? [] : ['--filter=blob:none']),
            '-c',
            'core.symlinks=false',
            '--branch',
            branch,
            '--single-branch',
            httpsUrl,
            repoDir,
          ],
          { env, gitConfig: opts.gitConfig, watch }
        )
      },
      opts.username
    )
    // A clone that finished between two polls is still checked once more
    if (watch && (await _dirBytes(repoDir)) > watch.maxBytes) throw _tooLarge(watch.maxBytes)
    await setConfig(repoDir, 'core.fileMode', 'false')
    await setConfig(repoDir, 'core.symlinks', 'false')
  } catch (err) {
    await fs.rm(repoDir, { recursive: true, force: true }).catch(() => {})
    throw err
  }
}

async function createRepo(repoDir, httpsUrl, defaultBranch) {
  await fs.mkdir(repoDir, { recursive: true })
  await runGit(repoDir, ['init', '-b', defaultBranch])
  await runGit(repoDir, ['remote', 'add', 'origin', httpsUrl])
  await setConfig(repoDir, 'core.fileMode', 'false')
  await setConfig(repoDir, 'core.symlinks', 'false')
}

// A fetch that grows the clone past the cap is stopped while it runs (watch) and
// checked once more after it ends, because a fast fetch can finish between polls.
// The clone is then removed: an over-cap clone is not kept on disk.
async function fetchOrigin(repoDir, token, opts = {}) {
  const watch = opts.maxBytes ? { dir: repoDir, maxBytes: opts.maxBytes } : null
  try {
    await _withAuth(
      token,
      async env => {
        await runGit(repoDir, ['fetch', 'origin'], {
          env,
          gitConfig: opts.gitConfig,
          watch,
        })
      },
      opts.username
    )
    if (watch && (await _dirBytes(repoDir)) > watch.maxBytes) throw _tooLarge(watch.maxBytes)
  } catch (err) {
    if (err.code === 'project_too_large') {
      await fs.rm(repoDir, { recursive: true, force: true }).catch(() => {})
    }
    throw err
  }
}

// Blob id per regular file in the index, without reading any blob
async function getBlobIds(repoDir) {
  const { stdout } = await runGit(repoDir, ['ls-files', '--stage', '-z'])
  const ids = new Map()
  for (const entry of stdout.split('\0')) {
    const separator = entry.indexOf('\t')
    if (separator === -1) continue
    const [mode, oid] = entry.slice(0, separator).split(' ')
    if (mode === '100644' || mode === '100755') {
      ids.set(entry.slice(separator + 1), oid)
    }
  }
  return ids
}

async function commitAll(repoDir, message, authorName, authorEmail) {
  await runGit(repoDir, ['add', '-A'])
  const { stdout: status } = await runGit(repoDir, ['status', '--porcelain'])
  if (status.trim() === '') return null
  await runGit(repoDir, [
    '-c',
    `user.name=${authorName}`,
    '-c',
    `user.email=${authorEmail}`,
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    message,
  ])
  const { stdout } = await runGit(repoDir, ['rev-parse', 'HEAD'])
  return stdout.trim()
}

/**
 * Puts the clone on `branch` at `sha` with a clean working tree. Used before
 * every sync so that leftovers of a failed sync, or a clone that is ahead of the
 * last synced commit, can never read as local changes.
 */
async function resetToCommit(repoDir, branch, sha) {
  await runGit(repoDir, ['checkout', '-f', '-B', branch, sha])
  await runGit(repoDir, ['clean', '-fdx'])
}

/** True when `ancestor` is reachable from `ref`. Unknown objects count as not reachable. */
async function isAncestor(repoDir, ancestor, ref) {
  try {
    await runGit(repoDir, ['merge-base', '--is-ancestor', ancestor, ref])
    return true
  } catch (err) {
    if (err.exitCode === 1 || err.exitCode === 128) return false
    throw err
  }
}

// True when HEAD and `ref` have identical trees. Exit 1 from diff means they differ.
async function sameTree(repoDir, ref) {
  try {
    await runGit(repoDir, ['diff', '--quiet', 'HEAD', ref])
    return true
  } catch (err) {
    if (err.exitCode === 1) return false
    throw err
  }
}

// The sync service signs the commits it makes itself
const SYNC_IDENTITY = [
  '-c',
  'user.name=Overleaf Git Sync',
  '-c',
  'user.email=sync@overleaf.invalid',
  '-c',
  'commit.gpgsign=false',
]

function _isMergeConflict(err) {
  const text = `${String(err.message || '')} ${String(err.stdout || '')} ${String(err.stderr || '')}`
  return (
    text.includes('CONFLICT') ||
    text.includes('Automatic merge failed') ||
    text.includes('fix conflicts')
  )
}

async function mergeOrigin(repoDir, branch) {
  // Identical content: adopt origin rather than record a merge commit with no change
  if (await sameTree(repoDir, `origin/${branch}`)) {
    await runGit(repoDir, ['reset', '--hard', `origin/${branch}`])
    return { merged: true, conflict: false }
  }
  try {
    await runGit(repoDir, [
      ...SYNC_IDENTITY,
      'merge',
      '--no-edit',
      `origin/${branch}`,
    ])
    return { merged: true, conflict: false }
  } catch (err) {
    if (!_isMergeConflict(err)) throw err
    await runGit(repoDir, ['merge', '--abort']).catch(() => {})
    return { merged: false, conflict: true }
  }
}

/**
 * Moves the commits made since `base` onto the origin branch, for a base that
 * is not part of that branch: its history was rewritten, or a conflict was
 * resolved there with a squash merge. A commit whose changes origin already has
 * is dropped. On a conflict the clone is left on the local commit, as after
 * mergeOrigin.
 */
async function replayOnOrigin(repoDir, branch, base) {
  try {
    await runGit(repoDir, [...SYNC_IDENTITY, 'rebase', '--onto', `origin/${branch}`, base])
    return { merged: true, conflict: false }
  } catch (err) {
    if (!_isMergeConflict(err)) throw err
    await runGit(repoDir, ['rebase', '--abort'])
    return { merged: false, conflict: true }
  }
}

/**
 * The commit id of a sha or branch name, from the clone or else from the
 * remote, which can still have a commit no branch contains. Null when neither
 * has it. Needs the auth set by setRepoAuth.
 */
async function findCommit(repoDir, ref) {
  const resolve = async name =>
    (
      await runGit(repoDir, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`])
    ).stdout.trim()
  try {
    return await resolve(ref)
  } catch (err) {
    if (err.code === 'project_too_large') throw err
  }
  try {
    await runGit(repoDir, ['fetch', 'origin', ref])
    return await resolve('FETCH_HEAD')
  } catch (err) {
    if (err.code === 'project_too_large') throw err
    return null
  }
}

async function pushRef(repoDir, localRef, remoteRef, token, opts = {}) {
  await _withAuth(
    token,
    async env => {
      await runGit(repoDir, ['push', 'origin', `${localRef}:${remoteRef}`], {
        env,
        gitConfig: opts.gitConfig,
      })
    },
    opts.username
  )
}

async function pushRescueBranch(repoDir, token, opts = {}) {
  const now = new Date()
  const pad = (n, width = 2) => String(n).padStart(width, '0')
  const stamp =
    `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-` +
    `${pad(now.getUTCDate())}-${pad(now.getUTCHours())}-` +
    `${pad(now.getUTCMinutes())}-${pad(now.getUTCSeconds())}-` +
    `${pad(now.getUTCMilliseconds(), 3)}-${crypto.randomBytes(3).toString('hex')}`
  const branchName = `${RESCUE_BRANCH_PREFIX}${stamp}`
  await runGit(repoDir, ['branch', branchName, 'HEAD'])
  await pushRef(repoDir, branchName, branchName, token, opts)
  return branchName
}

async function getHeadSha(repoDir) {
  const { stdout } = await runGit(repoDir, ['rev-parse', 'HEAD'])
  return stdout.trim()
}

async function diffChangeSet(repoDir, fromSha, toRef) {
  // NUL-delimited records preserve tabs, newlines and non-ASCII in paths.
  const { stdout } = await runGit(repoDir, [
    'diff',
    '--name-status',
    '-z',
    '-M',
    fromSha,
    toRef,
  ])
  const fields = stdout.split('\0')
  const changes = []
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i++]
    const oldPath = fields[i++]
    if (status.startsWith('R')) {
      changes.push({ type: 'R', oldPath, path: fields[i++] })
    } else if (['A', 'M', 'D', 'T'].includes(status[0])) {
      changes.push({ type: status[0] === 'T' ? 'M' : status[0], path: oldPath })
    }
  }
  return changes
}

async function writeFileFromRepo(repoDir, relPath) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghsync-blob-'))
  const tmpPath = path.join(tmpDir, path.basename(relPath))
  const content = await fs.readFile(path.join(repoDir, relPath))
  await fs.writeFile(tmpPath, content)
  return { tmpPath, tmpDir }
}

async function deleteRepoDir(repoDir) {
  await fs.rm(repoDir, { recursive: true, force: true })
}

// Whether git stopped in the middle of a command: it refuses to run again while
// the lock file is there. Only for the holder of the project's sync lock.
async function isInterrupted(repoDir) {
  return fs.access(path.join(repoDir, '.git', 'index.lock')).then(
    () => true,
    () => false
  )
}

async function ensureRepoExists(repoDir) {
  try {
    await fs.stat(path.join(repoDir, '.git'))
    return true
  } catch {
    return false
  }
}

async function getSymlinkPaths(repoDir) {
  if (!(await ensureRepoExists(repoDir))) return new Set()
  // With core.symlinks=false the checkout contains ordinary files, but the
  // index still records symbolic links with mode 120000. Use NUL delimiters
  // so tabs, newlines and non-ASCII characters in paths remain intact.
  const { stdout } = await runGit(repoDir, ['ls-files', '--stage', '-z'])
  const paths = new Set()
  for (const entry of stdout.split('\0')) {
    const separator = entry.indexOf('\t')
    if (separator !== -1 && entry.startsWith('120000 ')) {
      paths.add(entry.slice(separator + 1))
    }
  }
  return paths
}

const SyncEngine = {
  GIT_OP_TIMEOUT_MS,
  RESCUE_BRANCH_PREFIX,
  TRANSPORT_CONFIG,
  classifyGitError,
  promises: {
    runGit,
    setRepoAuth,
    clearRepoAuth,
    getBlobIds,
    repoDirFor,
    cloneRepo,
    createRepo,
    fetchOrigin,
    setConfig,
    commitAll,
    resetToCommit,
    isAncestor,
    sameTree,
    mergeOrigin,
    replayOnOrigin,
    findCommit,
    pushRef,
    pushRescueBranch,
    getHeadSha,
    diffChangeSet,
    writeFileFromRepo,
    deleteRepoDir,
    isInterrupted,
    ensureRepoExists,
    getSymlinkPaths,
    writeAskpassScript,
  },
}

export default SyncEngine
