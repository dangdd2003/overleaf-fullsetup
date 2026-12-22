import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { promisify } from 'node:util'

const execFileP = promisify(execFile)

// Shared state for the mocks below. Real git repositories live in a temp dir;
// the Overleaf project is an in-memory map of path -> lines.
const state = vi.hoisted(() => ({
  // What FileTypeManager reads at import
  settings: {
    textExtensions: ['tex', 'lua'],
    editableFilenames: [],
    fileIgnorePattern: '.git',
    max_doc_length: 2 * 1024 * 1024,
  },
  docs: new Map(),
  files: new Map(),
  blobFetches: [],
  docCalls: 0,
  flushCalls: 0,
  flushHook: null,
  docCallHooks: new Map(),
  failApplyOnce: new Set(),
  ownerId: null,
  states: [],
  creds: { githubUsername: 'octo', email: 'octo@example.com' },
}))

vi.mock('@overleaf/settings', () => ({ default: state.settings }))
vi.mock('@overleaf/logger', () => ({
  default: { info() {}, warn() {}, error() {}, err() {}, debug() {} },
}))

// In-memory Mongo subset: equality, $or, $exists, $ne, $lt, null, dotted paths.
function getDotted(doc, key) {
  return key.split('.').reduce((v, k) => (v == null ? undefined : v[k]), doc)
}
function matchCond(value, cond) {
  if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
    if ('$exists' in cond) return (value !== undefined) === cond.$exists
    if ('$ne' in cond) return String(value) !== String(cond.$ne)
    if ('$lt' in cond) return value !== undefined && new Date(value) < cond.$lt
  }
  if (cond === null) return value === null || value === undefined
  return String(value) === String(cond)
}
function matches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some(sub => matches(doc, sub))
    return matchCond(getDotted(doc, key), cond)
  })
}
function applyUpdate(doc, update) {
  for (const [op, fields] of Object.entries(update)) {
    if (op === '$set') {
      for (const [key, value] of Object.entries(fields)) {
        const parts = key.split('.')
        let target = doc
        for (const p of parts.slice(0, -1)) {
          target[p] = target[p] || {}
          target = target[p]
        }
        target[parts[parts.length - 1]] = value
      }
    }
  }
}
const mockStates = {
  findOne: async filter => state.states.find(d => matches(d, filter)) || null,
  findOneAndUpdate: async (filter, update) => {
    const doc = state.states.find(d => matches(d, filter))
    if (!doc) return null
    applyUpdate(doc, update)
    return doc
  },
  updateOne: async (filter, update) => {
    const doc = state.states.find(d => matches(d, filter))
    if (!doc) return { matchedCount: 0, modifiedCount: 0 }
    applyUpdate(doc, update)
    return { matchedCount: 1, modifiedCount: 1 }
  },
  deleteOne: async filter => {
    state.states = state.states.filter(d => !matches(d, filter))
    return { deletedCount: 1 }
  },
  deleteMany: async filter => {
    state.states = state.states.filter(d => !matches(d, filter))
    return { deletedCount: 1 }
  },
  find: async filter => state.states.filter(d => matches(d, filter)),
  create: async doc => {
    state.states.push({ ...doc })
    return doc
  },
}
vi.mock('../../../app/src/models/GithubSyncModels.mjs', () => ({
  GithubSyncProjectStates: mockStates,
  GithubSyncUserCredentials: { findOne: async () => null },
}))

vi.mock('../../../app/src/GitHubCredentialsManager.mjs', () => ({
  default: {
    promises: {
      getAccessToken: async () => {
        if (!state.creds) {
          const err = new Error('GitHub account must be linked again')
          err.code = 'reconnect_required'
          err.status = 401
          throw err
        }
        return 'test-token'
      },
      touch: async () => {},
      getCredentials: async () => state.creds,
      requireAccess: async () => {},
      hasAccess: async () => true,
      markReconnectRequired: async () => {},
      deleteCredentials: async () => {
        state.creds = null
      },
    },
  },
}))

vi.mock('../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs', () => ({
  default: { promises: { flushProjectToMongo: async () => { state.flushCalls++; state.flushHook?.() } } },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: {
    promises: { getProject: async () => ({ owner_ref: state.ownerId }) },
  },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectCreationHandler.mjs', () => ({
  default: { promises: {} },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectDeleter.mjs', () => ({
  default: { promises: {} },
}))
vi.mock('../../../../../app/src/Features/Project/DeletedProjectReasons.mjs', () => ({
  DeletedProjectReasons: {},
}))
vi.mock('../../../../../app/src/Features/Project/ProjectEntityHandler.mjs', () => ({
  default: {
    promises: {
      getAllEntities: async () => ({
        docs: [...state.docs.keys()].map(p => ({ path: `/${p}`, doc: { _id: p } })),
        files: [...state.files.entries()].map(([p, buf]) => ({
          path: `/${p}`,
          file: { hash: blobId(buf) },
        })),
      }),
    },
  },
}))
vi.mock('../../../../../app/src/Features/Docstore/DocstoreManager.mjs', () => ({
  default: {
    promises: {
      getAllDocs: async () => {
        state.docCalls += 1
        const hook = state.docCallHooks.get(state.docCalls)
        if (hook) hook()
        return [...state.docs.entries()].map(([p, lines]) => ({ _id: p, lines }))
      },
    },
  },
}))
vi.mock('../../../../../app/src/Features/History/HistoryManager.mjs', () => ({
  default: {
    promises: {
      requestBlobWithProjectId: async (projectId, hash) => {
        state.blobFetches.push(hash)
        const entry = [...state.files.entries()].find(([, buf]) => blobId(buf) === hash)
        const { Readable } = await import('node:stream')
        return { stream: Readable.from([entry ? entry[1] : Buffer.alloc(0)]) }
      },
    },
  },
}))
vi.mock('../../../../../app/src/Features/Editor/EditorController.mjs', () => ({
  default: {
    promises: {
      upsertDocWithPath: async (projectId, relPath, lines) => {
        if (state.failApplyOnce.has(relPath)) {
          state.failApplyOnce.delete(relPath)
          throw new Error('disk full while applying remote change')
        }
        state.docs.set(relPath, lines)
      },
      upsertFileWithPath: async (projectId, relPath, fsPath) => {
        state.files.set(relPath, await fs.readFile(fsPath))
      },
      deleteEntityWithPath: async (projectId, relPath) => {
        if (state.files.has(relPath)) {
          state.files.delete(relPath)
          return
        }
        if (!state.docs.has(relPath)) throw new Error(`no entity at ${relPath}`)
        state.docs.delete(relPath)
      },
    },
  },
}))

// Overleaf's file hash is git's blob id: sha1("blob <bytes>\0" + content)
function blobId(buf) {
  return createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex')
}

const PROJECT_ID = '64b000000000000000000001'
const USER_ID = '64b000000000000000000002'
const GIT_ID = ['-c', 'user.name=Remote', '-c', 'user.email=remote@example.com', '-c', 'commit.gpgsign=false']

async function dirExists(dir) {
  return fs.access(dir).then(() => true, () => false)
}

describe('GitHub sync algorithm (real git, in-memory project)', function () {
  let GitHubSyncManager
  let SyncEngine
  let tmp
  let remoteDir
  let baseSha

  beforeAll(async function () {
    ;({ default: GitHubSyncManager } = await import('../../../app/src/GitHubSyncManager.mjs'))
    ;({ default: SyncEngine } = await import('../../../../git-sync/app/src/SyncEngine.mjs'))
  })

  async function git(args, cwd) {
    const { stdout } = await execFileP('git', args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    return stdout.trim()
  }

  // Makes a new commit on the remote branch from { path: content | null }.
  async function remoteCommit(changes, { branch = 'main' } = {}) {
    const work = path.join(tmp, `work-${Math.random().toString(36).slice(2)}`)
    await git(['clone', '-q', '-c', 'protocol.file.allow=always', remoteDir, work])
    await git(['checkout', '-q', branch], work).catch(() => {})
    for (const [rel, content] of Object.entries(changes)) {
      const abs = path.join(work, rel)
      if (content === null) {
        await fs.rm(abs, { force: true })
      } else {
        await fs.mkdir(path.dirname(abs), { recursive: true })
        await fs.writeFile(abs, content)
      }
    }
    await git(['add', '-A'], work)
    await git([...GIT_ID, 'commit', '-q', '--allow-empty', '-m', 'remote change'], work)
    await git(['push', '-q', 'origin', `HEAD:${branch}`], work)
    await fs.rm(work, { recursive: true, force: true })
    return remoteSha()
  }

  async function remoteSha(branch = 'main') {
    return git(['rev-parse', branch], remoteDir)
  }

  // Raw blob content: git() trims output, which would drop the trailing newline
  async function remoteFile(rel) {
    const { stdout } = await execFileP('git', ['show', `main:${rel}`], {
      cwd: remoteDir,
    }).catch(() => ({ stdout: null }))
    return stdout
  }

  async function remoteFiles() {
    return (await git(['ls-tree', '-r', '--name-only', 'main'], remoteDir)).split('\n')
  }

  function docText(rel) {
    const lines = state.docs.get(rel)
    return lines ? lines.join('\n') + '\n' : undefined
  }

  function linkState(overrides = {}) {
    state.states = [
      {
        project_id: PROJECT_ID,
        user_id: USER_ID,
        repo: { owner: 'octo', name: 'paper' },
        repoDefaultBranch: 'main',
        lastSyncedCommitSha: baseSha,
        syncState: 'idle',
        syncLock: null,
        outgoing: false,
        ...overrides,
      },
    ]
  }

  const doc = () => state.states[0]

  beforeEach(async function () {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ghsync-int-'))
    state.settings.githubSync = {
      reposDir: path.join(tmp, 'repos'),
      gitBase: path.join(tmp, 'remotes'),
      apiBase: 'https://api.example.invalid',
      gitConfig: ['protocol.file.allow=always'],
    }
    state.ownerId = USER_ID
    state.creds = { githubUsername: 'octo', email: 'octo@example.com' }
    state.docs = new Map([['main.tex', ['a']]])
    state.files = new Map()
    state.blobFetches = []
    state.docCalls = 0
    state.docCallHooks = new Map()
    state.failApplyOnce = new Set()

    remoteDir = path.join(tmp, 'remotes', 'octo', 'paper.git')
    await fs.mkdir(path.dirname(remoteDir), { recursive: true })
    await git(['init', '-q', '--bare', '-b', 'main', remoteDir])
    const seed = path.join(tmp, 'seed')
    await git(['init', '-q', '-b', 'main', seed])
    await fs.writeFile(path.join(seed, 'main.tex'), 'a\n')
    await git(['add', '-A'], seed)
    await git([...GIT_ID, 'commit', '-q', '-m', 'seed'], seed)
    await git(['push', '-q', remoteDir, 'HEAD:main'], seed)
    baseSha = await remoteSha()
    linkState()
  })

  afterEach(async function () {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  it('push applies a remote commit to the project before pushing, and keeps it later', async function () {
    await remoteCommit({ 'other.tex': 'b\n' })
    state.docs.set('main.tex', ['a2'])

    const result = await GitHubSyncManager.promises.push(PROJECT_ID)

    expect(result.code).to.equal('ok')
    expect(docText('other.tex')).to.equal('b\n')
    expect(await remoteFile('main.tex')).to.equal('a2\n')
    expect(await remoteFile('other.tex')).to.equal('b\n')
    expect(doc().lastSyncedCommitSha).to.equal(await remoteSha())

    const again = await GitHubSyncManager.promises.push(PROJECT_ID)
    expect(again.code).to.equal('upToDate')
    expect(await remoteFiles()).to.include('other.tex')
  })

  it('a successful pull advances the base to the pulled origin commit', async function () {
    const origin = await remoteCommit({ 'other.tex': 'b\n' })

    const pulled = await GitHubSyncManager.promises.pull(PROJECT_ID)

    expect(pulled.code).to.equal('ok')
    expect(docText('other.tex')).to.equal('b\n')
    expect(doc().lastSyncedCommitSha).to.equal(origin)
    expect(doc().outgoing).to.equal(false)
    expect(doc().status.incomingCommits).to.equal(0)
  })

  it('pull, edit the pulled line, push: no conflict and the edit is kept', async function () {
    await remoteCommit({ 'main.tex': 'a-remote\n' })
    await GitHubSyncManager.promises.pull(PROJECT_ID)
    state.docs.set('main.tex', ['a-local'])

    const pushed = await GitHubSyncManager.promises.push(PROJECT_ID)

    expect(pushed.code).to.equal('ok')
    expect(await remoteFile('main.tex')).to.equal('a-local\n')
  })

  it('pull twice: the second pull has nothing to apply and keeps the base', async function () {
    const origin = await remoteCommit({ 'other.tex': 'b\n' })
    await GitHubSyncManager.promises.pull(PROJECT_ID)
    const second = await GitHubSyncManager.promises.pull(PROJECT_ID)
    expect(second.code).to.equal('upToDate')
    expect(doc().lastSyncedCommitSha).to.equal(origin)
  })

  it('a pull with a skipped path does not advance, so the editor version is not reverted', async function () {
    await remoteCommit({ 'main.tex': 'remote\n', 'other.tex': 'b\n' })
    state.docCallHooks.set(2, () => state.docs.set('main.tex', ['editor']))

    await GitHubSyncManager.promises.pull(PROJECT_ID)

    expect(doc().lastSyncedCommitSha).to.equal(baseSha)
    expect(doc().outgoing).to.equal(true)
    expect(docText('main.tex')).to.equal('editor\n')

    // Editor and remote both changed the line since the base: a real conflict
    const next = await GitHubSyncManager.promises.push(PROJECT_ID)
    expect(next.code).to.equal('conflict')
    expect(docText('main.tex')).to.equal('editor\n')
    expect(await remoteFile('main.tex')).to.equal('remote\n')
  })

  it('a pull then a remote edit to the same line is a real conflict', async function () {
    await remoteCommit({ 'main.tex': 'one\n' })
    await GitHubSyncManager.promises.pull(PROJECT_ID)
    state.docs.set('main.tex', ['local'])
    await remoteCommit({ 'main.tex': 'two\n' })

    const result = await GitHubSyncManager.promises.push(PROJECT_ID)

    expect(result.code).to.equal('conflict')
    expect(docText('main.tex')).to.equal('local\n')
  })

  it('paths the sync never carries (workflows) do not block advancing the base', async function () {
    const origin = await remoteCommit({ '.github/workflows/ci.yml': 'on: push\n' })
    await GitHubSyncManager.promises.pull(PROJECT_ID)
    expect(doc().lastSyncedCommitSha).to.equal(origin)
  })

  it('a later push keeps remote files that a pull applied', async function () {
    await remoteCommit({ 'other.tex': 'b\n' })
    await GitHubSyncManager.promises.pull(PROJECT_ID)

    await GitHubSyncManager.promises.push(PROJECT_ID)
    expect(await remoteFile('other.tex')).to.equal('b\n')
    expect(await remoteFile('main.tex')).to.equal('a\n')
  })

  it('retries after an apply that fails midway without deleting remote content', async function () {
    await remoteCommit({ 'a.tex': 'A\n', 'b.tex': 'B\n' })
    const remoteBefore = await remoteSha()
    state.failApplyOnce.add('b.tex')

    const failure = await GitHubSyncManager.promises.pull(PROJECT_ID).catch(e => e)
    expect(failure).to.be.instanceOf(Error)
    expect(failure.message).to.match(/disk full/)
    expect(doc().lastSyncedCommitSha).to.equal(baseSha)
    expect(doc().syncState).to.equal('error')

    const retry = await GitHubSyncManager.promises.pull(PROJECT_ID)
    expect(retry.code).to.equal('ok')
    expect(docText('a.tex')).to.equal('A\n')
    expect(docText('b.tex')).to.equal('B\n')

    await GitHubSyncManager.promises.push(PROJECT_ID)
    expect(await remoteSha()).to.equal(remoteBefore)
    expect(await remoteFile('a.tex')).to.equal('A\n')
    expect(await remoteFile('b.tex')).to.equal('B\n')
  })

  it('retries a push the remote rejected without reverting either side', async function () {
    await fs.writeFile(
      path.join(remoteDir, 'hooks', 'pre-receive'),
      `#!/bin/sh\nif [ -f '${remoteDir}/reject-once' ]; then rm -f '${remoteDir}/reject-once'; echo 'rejected by test' >&2; exit 1; fi\nexit 0\n`,
      { mode: 0o755 }
    )
    await fs.writeFile(path.join(remoteDir, 'reject-once'), '')
    state.docs.set('main.tex', ['a2'])

    const rejected = await GitHubSyncManager.promises.push(PROJECT_ID).catch(e => e)
    expect(rejected).to.be.instanceOf(Error)
    expect(doc().lastSyncedCommitSha).to.equal(baseSha)
    expect(await remoteFile('main.tex')).to.equal('a\n')

    const retry = await GitHubSyncManager.promises.push(PROJECT_ID)
    expect(retry.code).to.equal('ok')
    expect(await remoteFile('main.tex')).to.equal('a2\n')
  })

  it('re-clones with the remote ahead, then pushes the local edit on top', async function () {
    await remoteCommit({ 'x.tex': 'x\n' })
    state.docs.set('main.tex', ['a2'])
    // no clone exists yet: the first sync clones the remote, which is ahead of the base

    await GitHubSyncManager.promises.push(PROJECT_ID)

    expect(docText('x.tex')).to.equal('x\n')
    expect(await remoteFile('x.tex')).to.equal('x\n')
    expect(await remoteFile('main.tex')).to.equal('a2\n')
  })

  it('resets leftovers of an earlier failed sync before reading the project', async function () {
    await remoteCommit({ 'x.tex': 'x\n' })
    await GitHubSyncManager.promises.pull(PROJECT_ID)
    const repoDir = SyncEngine.promises.repoDirFor(state.settings.githubSync.reposDir, PROJECT_ID)
    await fs.writeFile(path.join(repoDir, 'junk.tex'), 'junk\n')
    await fs.writeFile(path.join(repoDir, 'main.tex'), 'leftover\n')
    state.docs.set('main.tex', ['a2'])

    await GitHubSyncManager.promises.push(PROJECT_ID)

    expect(await remoteFiles()).not.to.include('junk.tex')
    expect(await remoteFile('main.tex')).to.equal('a2\n')
  })

  it('reports a conflict, keeps the local edit on an overleaf-sync branch, and continues after a manual merge', async function () {
    await remoteCommit({ 'main.tex': 'remote\n' })
    state.docs.set('main.tex', ['local'])

    const result = await GitHubSyncManager.promises.push(PROJECT_ID)

    expect(result.code).to.equal('conflict')
    expect(result.branchName).to.match(/^overleaf-sync-/)
    expect(doc().syncState).to.equal('conflict')
    const branches = await git(['branch', '--list', `${result.branchName}`], remoteDir)
    expect(branches).to.include(result.branchName)

    await remoteCommit({ 'main.tex': 'resolved\n' })
    const continued = await GitHubSyncManager.promises.continueAfterManualMerge(PROJECT_ID)

    expect(continued.code).to.equal('ok')
    expect(docText('main.tex')).to.equal('resolved\n')
    expect(doc().syncState).to.equal('idle')
    expect(doc().lastSyncedCommitSha).to.equal(await remoteSha())
  })

  it('does not overwrite an editor change made while the sync runs; the editor version is pushed next', async function () {
    await remoteCommit({ 'main.tex': 'remote\n', 'other.tex': 'b\n' })
    // Second getAllDocs call is the snapshot taken just before remote changes are applied
    state.docCallHooks.set(2, () => state.docs.set('main.tex', ['editor']))

    const result = await GitHubSyncManager.promises.push(PROJECT_ID)

    expect(result.warnings).to.deep.include({ path: 'main.tex', code: 'edited_during_sync' })
    expect(docText('main.tex')).to.equal('editor\n')
    expect(docText('other.tex')).to.equal('b\n')
    expect(doc().outgoing).to.equal(true)

    // The base did not advance, so the editor edit and the remote edit conflict
    const next = await GitHubSyncManager.promises.push(PROJECT_ID)
    expect(next.code).to.equal('conflict')
    expect(await remoteFile('main.tex')).to.equal('remote\n')
    expect(docText('main.tex')).to.equal('editor\n')
  })

  it('flushes pending editor changes immediately before the comparison snapshot', async function () {
    await remoteCommit({ 'main.tex': 'remote\n' })
    let pending = false
    state.docCallHooks.set(1, () => { pending = true })
    state.flushHook = () => {
      if (pending) state.docs.set('main.tex', ['editor'])
    }
    const result = await GitHubSyncManager.promises.pull(PROJECT_ID)
    state.flushHook = null
    expect(result.warnings).to.deep.include({ path: 'main.tex', code: 'edited_during_sync' })
    expect(docText('main.tex')).to.equal('editor\n')
    expect(doc().lastSyncedCommitSha).to.equal(baseSha)
  })

  it('protects an edit made during manual conflict reset', async function () {
    await remoteCommit({ 'main.tex': 'remote\n' })
    state.docs.set('main.tex', ['local'])
    await GitHubSyncManager.promises.push(PROJECT_ID)
    await remoteCommit({ 'main.tex': 'resolved\n' })
    state.docCalls = 0
    state.docCallHooks.clear()
    state.docCallHooks.set(3, () => state.docs.set('main.tex', ['editor']))
    const result = await GitHubSyncManager.promises.continueAfterManualMerge(PROJECT_ID)
    expect(result.warnings).to.deep.include({ path: 'main.tex', code: 'edited_during_sync' })
    expect(docText('main.tex')).to.equal('editor\n')
    expect(doc().lastSyncedCommitSha).to.equal(baseSha)
    expect(doc().outgoing).to.equal(true)
  })

  it('keeps a modification marked during a sync for the next sync', async function () {
    state.docCallHooks.set(2, () => {
      void GitHubSyncManager.promises.markProjectModified(PROJECT_ID)
    })
    await GitHubSyncManager.promises.push(PROJECT_ID)
    expect(doc().outgoing).to.equal(true)
  })

  it('clears outgoing when a sync starts, so an earlier mark does not repeat', async function () {
    doc().outgoing = true
    await GitHubSyncManager.promises.push(PROJECT_ID)
    expect(doc().outgoing).to.equal(false)
  })

  it('fails with remote_history_rewritten when the stored base is gone after a force push', async function () {
    const work = path.join(tmp, 'rewrite')
    await git(['clone', '-q', '-c', 'protocol.file.allow=always', remoteDir, work])
    await git(['checkout', '-q', '--orphan', 'fresh'], work)
    await git(['rm', '-q', '-rf', '.'], work).catch(() => {})
    await fs.writeFile(path.join(work, 'fresh.tex'), 'fresh\n')
    await git(['add', '-A'], work)
    await git([...GIT_ID, 'commit', '-q', '-m', 'rewrite'], work)
    await git(['push', '-q', '-f', 'origin', 'fresh:main'], work)

    const err = await GitHubSyncManager.promises.push(PROJECT_ID).catch(e => e)

    expect(err.code).to.equal('remote_history_rewritten')
    expect(err.status).to.equal(409)
    expect(doc().syncState).to.equal('error')
    expect(doc().lastError.code).to.equal('remote_history_rewritten')
  })

  it('stops before pushing when the sync lock was taken over', async function () {
    state.docs.set('main.tex', ['a2'])
    state.docCallHooks.set(2, () => {
      doc().syncLock.token = 'someone-else'
    })

    const err = await GitHubSyncManager.promises.push(PROJECT_ID).catch(e => e)

    expect(err.code).to.equal('lock_lost')
    expect(await remoteFile('main.tex')).to.equal('a\n')
    expect(doc().lastSyncedCommitSha).to.equal(baseSha)
  })

  it('answers busy while another sync holds a live lock, and takes over an expired one', async function () {
    linkState({ syncLock: { token: 'other', expiresAt: new Date(Date.now() + 60000) } })
    const busy = await GitHubSyncManager.promises.push(PROJECT_ID).catch(e => e)
    expect(busy.code).to.equal('busy')
    expect(busy.status).to.equal(409)

    linkState({ syncLock: { token: 'old', expiresAt: new Date(Date.now() - 1000) } })
    const result = await GitHubSyncManager.promises.push(PROJECT_ID)
    expect(result.code).to.equal('upToDate')
  })

  it('renews only the lock held by the given token', async function () {
    const { renewLock } = await import('../../../app/src/GitHubSyncManager.mjs')
    const before = new Date(Date.now() + 1000)
    linkState({ syncLock: { token: 't1', expiresAt: before } })
    expect(await renewLock(PROJECT_ID, 't2')).to.equal(false)
    expect(await renewLock(PROJECT_ID, 't1')).to.equal(true)
    expect(doc().syncLock.expiresAt.getTime()).to.be.greaterThan(before.getTime())
  })

  it('planRemoteApply expands a rename and skips paths edited since the snapshot', async function () {
    const { planRemoteApply } = await import('../../../app/src/GitHubSyncManager.mjs')
    const before = new Map([
      ['old.tex', 'h1'],
      ['keep.tex', 'h2'],
    ])
    const now = new Map([
      ['old.tex', 'h1'],
      ['keep.tex', 'changed'],
    ])
    const { apply, skipped } = planRemoteApply(
      [
        { type: 'R', oldPath: 'old.tex', path: 'new.tex' },
        { type: 'M', path: 'keep.tex' },
      ],
      before,
      now
    )
    expect(apply).to.deep.equal([
      { type: 'D', path: 'old.tex' },
      { type: 'A', path: 'new.tex' },
    ])
    expect(skipped).to.deep.equal([{ path: 'keep.tex', code: 'edited_during_sync' }])
  })

  it('compares snapshot entity identity and hash by value', async function () {
    const { planRemoteApply } = await import('../../../app/src/GitHubSyncManager.mjs')
    const changes = ['same.tex', 'replaced.tex', 'edited.tex'].map(path => ({ type: 'M', path }))
    const before = new Map(changes.map(({ path }) => [path, { id: 'id1', hash: 'hash1' }]))
    const now = new Map([
      ['same.tex', { id: 'id1', hash: 'hash1' }],
      ['replaced.tex', { id: 'id2', hash: 'hash1' }],
      ['edited.tex', { id: 'id1', hash: 'hash2' }],
    ])
    expect(planRemoteApply(changes, before, now)).to.deep.equal({
      apply: [changes[0]],
      skipped: [
        { path: 'replaced.tex', code: 'edited_during_sync' },
        { path: 'edited.tex', code: 'edited_during_sync' },
      ],
    })
  })

  it('unlinking the account keeps project links and their last synced commit', async function () {
    await GitHubSyncManager.promises.push(PROJECT_ID)
    const repoDir = SyncEngine.promises.repoDirFor(state.settings.githubSync.reposDir, PROJECT_ID)
    await fs.access(repoDir)

    await GitHubSyncManager.promises.unlinkAccount(USER_ID)

    expect(state.creds).to.equal(null)
    expect(state.states).to.have.length(1)
    expect(doc().lastSyncedCommitSha).to.equal(baseSha)
    expect(await dirExists(repoDir)).to.equal(false)
  })

  it('does not delete a clone while a sync holds the project lock', async function () {
    await GitHubSyncManager.promises.push(PROJECT_ID)
    const repoDir = SyncEngine.promises.repoDirFor(state.settings.githubSync.reposDir, PROJECT_ID)
    linkState({ syncLock: { token: 'busy', expiresAt: new Date(Date.now() + 60000) } })

    await GitHubSyncManager.promises.unlinkAccount(USER_ID)

    await fs.access(repoDir)
    expect(doc().syncLock.token).to.equal('busy')
  })

  it('deleting the user removes credentials, project links and clones', async function () {
    await GitHubSyncManager.promises.push(PROJECT_ID)
    const repoDir = SyncEngine.promises.repoDirFor(state.settings.githubSync.reposDir, PROJECT_ID)

    await GitHubSyncManager.promises.onUserRemoved(USER_ID)

    expect(state.creds).to.equal(null)
    expect(state.states).to.have.length(0)
    expect(await dirExists(repoDir)).to.equal(false)
  })

  it('status while unlinked offers reconnect and cannot sync', async function () {
    state.creds = null
    const status = await GitHubSyncManager.promises.getStatus(PROJECT_ID)
    expect(status.linked).to.equal(true)
    expect(status.reconnectRequired).to.equal(true)
    expect(status.canSync).to.equal(false)
    expect(status.branch).to.equal('main')
  })

  it('pull and push while unlinked return reconnect_required and keep the base', async function () {
    state.creds = null
    const err = await GitHubSyncManager.promises.push(PROJECT_ID).catch(e => e)
    expect(err.code).to.equal('reconnect_required')
    expect(err.status).to.equal(401)
    expect(doc().lastSyncedCommitSha).to.equal(baseSha)
  })

  it('after relinking, a sync merges edits made on both sides while unlinked', async function () {
    await GitHubSyncManager.promises.unlinkAccount(USER_ID)
    await remoteCommit({ 'other.tex': 'b\n' })
    state.docs.set('main.tex', ['a2'])
    state.creds = { githubUsername: 'octo', email: 'octo@example.com' }

    await GitHubSyncManager.promises.push(PROJECT_ID)

    expect(await remoteFile('main.tex')).to.equal('a2\n')
    expect(await remoteFile('other.tex')).to.equal('b\n')
    expect(docText('other.tex')).to.equal('b\n')
  })

  it('refuses to sync when the stored server address differs from the configured one', async function () {
    linkState({ serverUrl: 'https://old-server.example' })
    const err = await GitHubSyncManager.promises.push(PROJECT_ID).catch(e => e)
    expect(err.code).to.equal('server_changed')
    expect(err.status).to.equal(409)
  })

  it('does not download a file from Overleaf when the git index already has the same blob', async function () {
    const bytes = Buffer.from([0, 1, 2, 255, 10, 13])
    const base = await remoteCommit({ 'fig.bin': bytes })
    linkState({ lastSyncedCommitSha: base })
    state.files.set('fig.bin', bytes)
    state.docs.set('main.tex', ['a2'])

    await GitHubSyncManager.promises.push(PROJECT_ID)

    expect(state.blobFetches).not.to.include(blobId(bytes))
    expect(await remoteFile('main.tex')).to.equal('a2\n')
  })

  it('still downloads a file whose content changed in Overleaf', async function () {
    const base = await remoteCommit({ 'fig.bin': Buffer.from([1, 2, 3]) })
    linkState({ lastSyncedCommitSha: base })
    const changed = Buffer.from([9, 9, 9])
    state.files.set('fig.bin', changed)

    await GitHubSyncManager.promises.push(PROJECT_ID)

    expect(state.blobFetches).to.include(blobId(changed))
  })

  it('clones with a blob-less filter when the server supports it, and still works without it', async function () {
    const { cloneRepo } = SyncEngine.promises
    const partialDir = path.join(tmp, 'partial')
    await git(['config', 'uploadpack.allowFilter', 'true'], remoteDir)
    await cloneRepo(partialDir, remoteDir, 'main', 'unused', {
      gitConfig: ['protocol.file.allow=always'],
    })
    expect(await git(['config', '--get', 'remote.origin.partialclonefilter'], partialDir)).to.equal(
      'blob:none'
    )

    await git(['config', '--unset', 'uploadpack.allowFilter'], remoteDir).catch(() => {})
    const fullDir = path.join(tmp, 'full')
    await cloneRepo(fullDir, remoteDir, 'main', 'unused', {
      gitConfig: ['protocol.file.allow=always'],
    })
    expect(await fs.readFile(path.join(fullDir, 'main.tex'), 'utf8')).to.equal('a\n')
  })

  it('stops a clone that grows past the size cap and removes the partial clone', async function () {
    await remoteCommit({ 'big.bin': Buffer.alloc(400 * 1024, 7) })
    const repoDir = path.join(tmp, 'capped')
    const err = await SyncEngine.promises
      .cloneRepo(repoDir, remoteDir, 'main', 'unused', {
        gitConfig: ['protocol.file.allow=always'],
        maxBytes: 64 * 1024,
      })
      .catch(e => e)
    expect(err.code).to.equal('project_too_large')
    expect(err.status).to.equal(413)
    expect(await dirExists(repoDir)).to.equal(false)
  })

  it.each([false, true])('caps cumulative lazy fetches even when git fails: %s', async function (failCommand) {
    const first = await remoteCommit({ 'old.bin': randomBytes(100 * 1024) })
    const second = await remoteCommit({ 'old.bin': randomBytes(100 * 1024) })
    await remoteCommit({ 'old.bin': null })
    await git(['config', 'uploadpack.allowFilter', 'true'], remoteDir)
    const repoDir = path.join(tmp, 'lazy-capped')
    const gitConfig = ['protocol.file.allow=always']
    await SyncEngine.promises.cloneRepo(repoDir, `file://${remoteDir}`, 'main', 'unused', { gitConfig })
    async function dirBytes(dir) {
      let total = 0
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name)
        if (entry.isDirectory()) total += await dirBytes(file)
        else if (entry.isFile()) total += (await fs.stat(file)).size
      }
      return total
    }
    const maxBytes = (await dirBytes(repoDir)) + 160 * 1024
    await SyncEngine.promises.setRepoAuth(repoDir, { token: 'unused', gitConfig, maxBytes })
    try {
      await SyncEngine.promises.runGit(repoDir, ['show', `${first}:old.bin`])
      const args = ['show', `${second}:old.bin`]
      if (failCommand) args.push('HEAD:missing-file')
      const err = await SyncEngine.promises.runGit(repoDir, args).catch(e => e)
      expect(err.code).to.equal('project_too_large')
      expect(err.status).to.equal(413)
      expect(await dirExists(repoDir)).to.equal(false)
    } finally {
      await SyncEngine.promises.clearRepoAuth(repoDir)
    }
  })

  it('classifies git failures into codes without copying git output', async function () {
    const { classifyGitError } = SyncEngine
    expect(classifyGitError({ message: 'fatal: Authentication failed for x' })).to.deep.equal({
      code: 'reconnect_required',
      status: 401,
    })
    expect(
      classifyGitError({ stderr: 'remote: error: GH006: Protected branch update failed' })
    ).to.deep.equal({ code: 'branch_protected', status: 403 })
    expect(
      classifyGitError({ stderr: 'The requested URL returned error: 403' })
    ).to.deep.equal({ code: 'permission_denied', status: 403 })
    expect(classifyGitError({ stderr: '! [rejected] main -> main (fetch first)' })).to.deep.equal({
      code: 'push_rejected',
      status: 409,
    })
    expect(classifyGitError({ message: 'something else' })).to.equal(null)
  })
})
