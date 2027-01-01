import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import logger from '@overleaf/logger'
import { classifyGitError, gitError } from './GitErrors.mjs'

export const GIT_OP_TIMEOUT_MS = 5 * 60 * 1000
export const RESCUE_BRANCH_PREFIX = 'overleaf-sync-'
// Files one commit may hold, the same number as MAX_SYNC_ENTRIES
export const MAX_TREE_FILES = 5000
// Files and folders a clone may have on disk, git's own included
const MAX_CLONE_FILES = 50 * 1000
const MAX_OUTPUT_CHARS = 64 * 1024 * 1024

// Address space of each git process. The remote decides how much git keeps in
// memory (4 MB of compressed refs unpack to 3 GB), so the kernel has to stop it.
// Honest clones of 1 GiB stay well below it with LIMIT_CONFIG.
const GIT_MEMORY_BYTES = 1536 * 1024 * 1024
const PRLIMIT = '/usr/bin/prlimit'
const HAS_PRLIMIT = process.platform === 'linux' && existsSync(PRLIMIT)
if (process.platform === 'linux' && !HAS_PRLIMIT) {
  logger.warn({}, `${PRLIMIT} is missing, git sync runs without a memory limit`)
}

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

// Keeps git's memory in bounds: packs are mapped in small windows, few threads
// run, and big files are streamed instead of loaded and compared. A server that
// sends nothing is dropped. Cleanup stays in git's process group, so that it
// ends with it.
const LIMIT_CONFIG = [
  'core.packedGitWindowSize=32m',
  'core.packedGitLimit=256m',
  'core.bigFileThreshold=50m',
  'core.preloadIndex=false',
  'pack.threads=2',
  'pack.windowMemory=128m',
  'pack.deltaCacheSize=64m',
  'index.threads=1',
  'http.lowSpeedLimit=1',
  'http.lowSpeedTime=120',
  'gc.autoDetach=false',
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
    ..._configEnv([...TRANSPORT_CONFIG, ...LIMIT_CONFIG, ...gitConfig]),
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

// Whether dir holds more bytes or files than a clone may. Stops at the first one
// over, so a folder full of files costs no more than the cap. Does not follow
// symlinks.
async function _overCap({ dir, maxBytes, maxFiles = MAX_CLONE_FILES }) {
  let bytes = 0
  let files = 0
  const dirs = [dir]
  while (dirs.length > 0) {
    const current = dirs.pop()
    try {
      for await (const entry of await fs.opendir(current)) {
        if (++files > maxFiles) return true
        const abs = path.join(current, entry.name)
        if (entry.isDirectory()) {
          dirs.push(abs)
        } else if (entry.isFile()) {
          bytes += (await fs.stat(abs).catch(() => ({ size: 0 }))).size
          if (bytes > maxBytes) return true
        }
      }
    } catch {
      // git removed the folder meanwhile
    }
  }
  return false
}

// For the manager, to drop a clone that is not worth keeping
async function isOverCap(dir, maxBytes) {
  return _overCap({ dir, maxBytes })
}

// Retries, because a git process that was just killed can still add a file
async function _removeDir(dir) {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
}

function _tooLarge(message) {
  const err = new Error(message)
  err.code = 'project_too_large'
  err.status = 413
  return err
}

// The start and the end of a long output. Git writes its own error last.
function _clip(text, maxChars) {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars / 2)}\n...\n${text.slice(-maxChars / 2)}`
}

// Git's own words, not those the server sends ("remote: ...")
const OUT_OF_MEMORY = /^(?!remote: ).*(?:out of memory|cannot allocate memory)/im

// Runs git and resolves with its output, its exit code and what stopped it, if
// anything did: 'time', 'output' or 'size'. Git runs helpers for the network and
// for packs, which hold the token too. So it gets its own process group, and the
// whole group is stopped. That needs spawn, as execFile ignores `detached`.
function _spawnGit(args, { cwd, env, timeoutMs, maxOutput, memoryBytes, watch }) {
  return new Promise((resolve, reject) => {
    const output = { stdout: '', stderr: '' }
    let stopped = null
    let checking = null
    let sizeTimer = null
    const child = spawn(
      HAS_PRLIMIT ? PRLIMIT : 'git',
      HAS_PRLIMIT ? [`--as=${memoryBytes}`, 'git', ...args] : args,
      { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' }
    )
    function killGroup() {
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        // already gone
      }
    }
    function stop(reason) {
      stopped ??= reason
      killGroup()
    }
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8').on('data', chunk => {
        if (stopped) return
        output[name] += chunk
        if (output[name].length > maxOutput) stop('output')
      })
    }
    const timer = setTimeout(() => stop('time'), timeoutMs)
    if (watch) {
      sizeTimer = setInterval(() => {
        checking ??= _overCap(watch).then(over => {
          checking = null
          if (over) stop('size')
        })
      }, watch.intervalMs || 250)
    }
    function clearTimers() {
      clearTimeout(timer)
      clearInterval(sizeTimer)
    }
    child.on('error', err => {
      clearTimers()
      reject(err)
    })
    child.on('exit', code => {
      // A git that died can leave its helpers
      if (code !== 0) killGroup()
    })
    child.on('close', async code => {
      clearTimers()
      await checking
      resolve({ ...output, code, stopped })
    })
  })
}

async function runGit(repoDir, args, opts = {}) {
  const auth = repoAuth.get(repoDir)
  const authWatch = auth?.maxBytes && { dir: repoDir, maxBytes: auth.maxBytes }
  const watch = authWatch && (!opts.watch || authWatch.maxBytes <= opts.watch.maxBytes)
    ? authWatch
    : opts.watch
  const { stdout, stderr, code, stopped } = await _spawnGit(args, {
    cwd: repoDir,
    env: _gitEnv(
      { ...(auth?.env || {}), ...(opts.env || {}) },
      opts.gitConfig ?? auth?.gitConfig
    ),
    timeoutMs: opts.timeoutMs || GIT_OP_TIMEOUT_MS,
    maxOutput: opts.maxOutput || MAX_OUTPUT_CHARS,
    memoryBytes: opts.memoryBytes || GIT_MEMORY_BYTES,
    watch,
  })
  // Check even on failure: a fast lazy fetch may finish between polls.
  if (watch && (stopped === 'size' || (await _overCap(watch)))) {
    await _removeDir(watch.dir)
    throw _tooLarge(`repository exceeds the sync size limit of ${watch.maxBytes} bytes`)
  }
  if (code === 0 && !stopped) return { stdout, stderr }

  // The remote controls the length of the output
  const clipped = { stdout: _clip(stdout, 8 * 1024), stderr: _clip(stderr, 8 * 1024) }
  const output = (clipped.stderr || clipped.stdout || `exit code ${code}`).trim()
  logger.warn({ args: args[0], repoDir, stopped, stderr: _clip(output, 2 * 1024) }, 'git command failed')
  if (stopped === 'output' || OUT_OF_MEMORY.test(output)) {
    throw _tooLarge('the repository is too large to sync')
  }
  const err = gitError({ ...clipped, output, exitCode: code })
  if (stopped === 'time' && !err.code) Object.assign(err, { code: 'timeout', status: 503 })
  throw err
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
        const remote = { env, gitConfig: opts.gitConfig, watch }
        await runGit(
          path.dirname(repoDir),
          [
            'clone',
            '--no-checkout',
            ...(opts.blobless === false ? [] : ['--filter=blob:none']),
            '-c',
            'core.symlinks=false',
            '--branch',
            branch,
            '--single-branch',
            httpsUrl,
            repoDir,
          ],
          remote
        )
        await checkTreeSize(repoDir, 'HEAD', { ...remote, maxFiles: opts.maxFiles })
        await runGit(repoDir, ['checkout', '-f', 'HEAD'], remote)
      },
      opts.username
    )
    await setConfig(repoDir, 'core.fileMode', 'false')
    await setConfig(repoDir, 'core.symlinks', 'false')
  } catch (err) {
    await _removeDir(repoDir)
    throw err
  }
}

/**
 * Throws project_too_large, and removes the clone, when the commit at `ref` has
 * more files than a sync takes. A few KB of trees can describe billions of files,
 * so this runs on every commit from the remote before git checks it out, compares
 * or merges it. Folders count too, as nested ones cost time without any file.
 */
async function checkTreeSize(repoDir, ref, { maxFiles = MAX_TREE_FILES, ...opts } = {}) {
  try {
    const { stdout } = await runGit(
      repoDir,
      ['ls-tree', '-r', '-t', '-z', '--format=%(objecttype)', ref],
      // One short word per entry: git is stopped at about ten times the limit
      { ...opts, maxOutput: maxFiles * 50 }
    )
    const files = stdout.split('\0').filter(type => type && type !== 'tree').length
    if (files > maxFiles) {
      throw _tooLarge(`repository exceeds the git sync limit of ${maxFiles} files`)
    }
  } catch (err) {
    if (err.code === 'project_too_large') await _removeDir(repoDir)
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

// A fetch that grows the clone past the cap is stopped by runGit (watch). The
// clone is then removed: an over-cap clone is not kept on disk.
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
  } catch (err) {
    if (err.code === 'project_too_large') await _removeDir(repoDir)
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

// Paths that differ between two commits, or between a commit and the index. A
// rename is listed as both of its paths.
async function changedPaths(repoDir, ...revisions) {
  const { stdout } = await runGit(repoDir, ['diff', '--name-only', '-z', '--no-renames', ...revisions, '--'])
  return stdout.split('\0').filter(Boolean)
}

// Commits everything but the paths isExcluded holds for. Those are never written
// by a sync, but a .gitattributes file can make git see them as changed.
async function commitAll(repoDir, message, authorName, authorEmail, isExcluded = () => false) {
  await runGit(repoDir, ['add', '-A'])
  const staged = await changedPaths(repoDir, '--cached')
  const excluded = staged.filter(relPath => isExcluded(relPath))
  if (excluded.length === staged.length) return null
  if (excluded.length > 0) {
    await runGit(repoDir, ['--literal-pathspecs', 'reset', '-q', 'HEAD', '--', ...excluded])
  }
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
  await checkTreeSize(repoDir, sha)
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
    await runGit(repoDir, ['diff', '--quiet', 'HEAD', ref, '--'])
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
    await runGit(repoDir, ['reset', '--hard', `origin/${branch}`, '--'])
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
      // The full name, as the remote can have a tag with the name of the branch
      await runGit(repoDir, ['push', 'origin', `${localRef}:refs/heads/${remoteRef}`], {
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
    '--',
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
    checkTreeSize,
    isOverCap,
    createRepo,
    fetchOrigin,
    setConfig,
    commitAll,
    changedPaths,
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
