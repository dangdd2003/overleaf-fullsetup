// Runs the shared git sync core through a second, non-GitHub provider: one with
// a server per user, its own source tag and its own codes. Remotes are real bare
// repositories in a temp dir; Overleaf is an in-memory project.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import Errors from '../../../../../app/src/Features/Errors/Errors.js'

const execFileP = promisify(execFile)

const state = vi.hoisted(() => ({
  docs: new Map(),
  files: new Map(),
  states: [],
  users: {},
  disabled: new Set(),
  ownerId: 'user1',
  tokenRequests: [],
  repoUrlCalls: [],
  audit: [],
  sources: [],
  failApplyOnce: new Set(),
  rejectNames: new Set(),
  conflictOn: new Set(),
  docCalls: 0,
  docCallHooks: new Map(),
  reposDir: null,
  remotesDir: null,
  maxCloneBytes: 1024 * 1024 * 1024,
}))

// Overleaf refuses a path whose folder is '.', as in a bare 'main.tex'
const upsertPath = vi.hoisted(() => elementPath => {
  if (!elementPath.startsWith('/')) {
    throw new Error(`invalid element path ${elementPath}`)
  }
  return elementPath.slice(1)
})

vi.mock('@overleaf/logger', () => ({
  default: { info() {}, warn() {}, error() {}, err() {}, debug() {} },
}))

vi.mock('../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs', () => ({
  default: { promises: { flushProjectToMongo: async () => {} } },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: { promises: { getProject: async () => ({ owner_ref: state.ownerId }) } },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectCreationHandler.mjs', () => ({
  default: { promises: { createBlankProject: async () => ({ _id: 'p1' }) } },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectDeleter.mjs', () => ({
  default: { promises: {} },
}))
const setRootDocAutomatically = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../../../../app/src/Features/Project/ProjectRootDocManager.mjs', () => ({
  default: { promises: { setRootDocAutomatically } },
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
        folders: [],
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
        if (hook) await hook()
        return [...state.docs.entries()].map(([p, lines]) => ({ _id: p, lines }))
      },
      getDoc: async (projectId, id) => {
        if (!state.docs.has(id)) throw new Errors.NotFoundError('gone')
        return { lines: state.docs.get(id) }
      },
    },
  },
}))
vi.mock('../../../../../app/src/Features/History/HistoryManager.mjs', () => ({
  default: {
    promises: {
      requestBlobWithProjectId: async (projectId, hash) => {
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
      upsertDocWithPath: async (projectId, elementPath, lines, source) => {
        const relPath = upsertPath(elementPath)
        state.sources.push(source)
        if (state.rejectNames.has(relPath)) {
          throw new Errors.InvalidNameError('invalid element name')
        }
        if (state.conflictOn.has(relPath)) throw new Errors.UploadConflictError()
        if (state.failApplyOnce.has(relPath)) {
          state.failApplyOnce.delete(relPath)
          throw new Error('disk full while applying remote change')
        }
        state.docs.set(relPath, lines)
        return { doc: { _id: relPath } }
      },
      upsertFileWithPath: async (projectId, elementPath, fsPath, _x, source) => {
        const relPath = upsertPath(elementPath)
        state.sources.push(source)
        state.files.set(relPath, await fs.readFile(fsPath))
      },
      deleteEntityWithPath: async (projectId, relPath, source) => {
        state.sources.push(source)
        if (state.conflictOn.has(relPath)) throw new Errors.NotFoundError('changed')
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

const { createGitSyncManager } = await import('../../../app/src/GitSyncManager.mjs')
const { validateRepoRef } = await import('../../../app/src/RepoRef.mjs')
const { default: SyncEngine } = await import('../../../app/src/SyncEngine.mjs')

function blobId(buf) {
  const header = Buffer.from(`blob ${buf.length}\0`)
  return createHash('sha1').update(header).update(buf).digest('hex')
}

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
    if (op !== '$set') continue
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

// ---- real git remotes ------------------------------------------------------

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'remote',
  GIT_AUTHOR_EMAIL: 'remote@forge.test',
  GIT_COMMITTER_NAME: 'remote',
  GIT_COMMITTER_EMAIL: 'remote@forge.test',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
}
async function git(args, cwd) {
  const { stdout } = await execFileP('git', args, { cwd, env: GIT_ENV })
  return stdout.trim()
}

function remotePath(serverUrl, owner, name) {
  return path.join(state.remotesDir, encodeURIComponent(serverUrl), owner, `${name}.git`)
}

async function makeRemote(bare, files) {
  await fs.mkdir(path.dirname(bare), { recursive: true })
  await git(['init', '--bare', '-b', 'main', bare], state.remotesDir)
  const work = await fs.mkdtemp(path.join(state.remotesDir, 'work-'))
  await git(['init', '-b', 'main'], work)
  for (const [rel, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(work, rel)), { recursive: true })
    await fs.writeFile(path.join(work, rel), content)
  }
  await git(['add', '-A'], work)
  await git(['commit', '-m', 'init'], work)
  await git(['push', bare, 'main'], work)
  return git(['rev-parse', 'HEAD'], work)
}

// Commits changes to a remote as its own history. A null content deletes the file.
async function remoteChange(bare, changes, message = 'remote change') {
  const work = await fs.mkdtemp(path.join(state.remotesDir, 'change-'))
  await git(['clone', bare, work], state.remotesDir)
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
  await git(['commit', '-m', message], work)
  await git(['push', 'origin', 'main'], work)
  return git(['rev-parse', 'HEAD'], work)
}

async function remoteFiles(bare) {
  const out = await git(['ls-tree', '-r', '--name-only', 'main'], bare)
  return out ? out.split('\n') : []
}

async function remoteFile(bare, rel) {
  return git(['show', `main:${rel}`], bare)
}

async function pathExists(p) {
  return fs.access(p).then(
    () => true,
    () => false
  )
}

async function findText(dir, needle) {
  let found = false
  async function walk(current) {
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const abs = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(abs)
      else if (entry.isFile()) {
        const body = await fs.readFile(abs, 'utf8').catch(() => '')
        if (body.includes(needle)) found = true
      }
    }
  }
  await walk(dir)
  return found
}

// ---- the second provider ---------------------------------------------------

function makeProvider(overrides = {}) {
  return {
    id: 'forgejo',
    label: 'Forgejo',
    source: 'forgejo',
    codePrefix: 'forgejo',
    codes: {
      emptyRepository: 'forgejo_empty_repository',
      noDefaultBranch: 'forgejo_no_default_branch',
      ownerOnlyLink: 'forgejo_owner_only_link',
    },
    States: mockStates,
    routeBase: '/project/:projectId/forgejo',
    routePrefixes: ['/auth/forgejo'],
    rateLimitPrefix: 'forgejo-sync',
    // Complete clones: no lazy fetch can reach the server later
    partialClone: false,
    credentials: {
      hasAccess: async userId => !state.disabled.has(String(userId)),
      requireAccess: async userId => {
        if (state.disabled.has(String(userId))) {
          const err = new Error('disabled by administrator')
          err.code = 'disabled_by_admin'
          err.status = 403
          throw err
        }
      },
      getCredentials: async userId => state.users[userId] || null,
      getAccessToken: async userId => {
        state.tokenRequests.push(String(userId))
        if (!state.users[userId]) {
          const err = new Error('account must be linked again')
          err.code = 'reconnect_required'
          err.status = 401
          throw err
        }
        return `token-${userId}`
      },
      touch: async () => {},
      markReconnectRequired: async userId => {
        state.users[userId].reconnectRequired = true
      },
      deleteCredentials: async userId => {
        delete state.users[userId]
      },
    },
    settings: () => ({ reposDir: state.reposDir, maxCloneBytes: state.maxCloneBytes }),
    serverUrl: creds => creds.serverUrl,
    gitConfig: async () => ['protocol.file.allow=always'],
    gitUsername: () => 'forge-bot',
    commitIdentity: creds => ({ name: creds.username, email: creds.email }),
    usernameOf: creds => creds?.username || null,
    repoUrl(session, repo) {
      state.repoUrlCalls.push({ server: session.serverUrl, owner: repo.owner, name: repo.name })
      return remotePath(session.serverUrl, repo.owner, repo.name)
    },
    validateRepoRef,
    api: {
      async getRepo(session, owner, name) {
        const bare = remotePath(session.serverUrl, owner, name)
        if (!(await pathExists(bare))) {
          const err = new Error('not found')
          err.status = 404
          throw err
        }
        const hasCommits = await git(['rev-parse', '--verify', '-q', 'main'], bare).then(
          () => true,
          () => false
        )
        return { name, owner: { login: owner }, default_branch: 'main', size: hasCommits ? 1 : 0 }
      },
      async getUser(session) {
        return { login: session.creds.username }
      },
      async createRepo(session, { name, orgLogin }) {
        const owner = orgLogin || session.creds.username
        const bare = remotePath(session.serverUrl, owner, name)
        if (await pathExists(bare)) {
          const err = new Error('name taken')
          err.code = 'repo_exists'
          err.status = 409
          throw err
        }
        await fs.mkdir(path.dirname(bare), { recursive: true })
        await git(['init', '--bare', '-b', 'main', bare], state.remotesDir)
        return { name, owner: { login: owner }, default_branch: 'main' }
      },
      async compareCommits() {
        return { ahead_by: 0 }
      },
    },
    audit: async (action, info) => {
      state.audit.push({ action, projectId: String(info.projectId), userId: String(info.userId) })
    },
    ...overrides,
  }
}

const PROJECT = 'p1'

// Links a project to a remote that already holds `files`, with Overleaf content to match
async function linkProject({ userId = 'user1', owner = 'carol', name = 'paper', projectId = PROJECT, files } = {}) {
  const content = files || { 'main.tex': 'hello\n' }
  const creds = state.users[userId]
  const head = await makeRemote(remotePath(creds.serverUrl, owner, name), content)
  for (const [rel, text] of Object.entries(content)) {
    state.docs.set(rel, text.split('\n').slice(0, -1))
  }
  const doc = {
    project_id: projectId,
    user_id: userId,
    repo: { owner, name },
    repoDefaultBranch: 'main',
    serverUrl: creds.serverUrl,
    lastSyncedCommitSha: head,
    syncState: 'idle',
    outgoing: false,
  }
  state.states.push(doc)
  return doc
}

function reposDirFor(projectId) {
  return path.join(state.reposDir, projectId)
}

let base
beforeEach(async function () {
  state.docs = new Map()
  state.files = new Map()
  state.states = []
  state.users = {
    user1: { serverUrl: 'https://alpha.forge.test', username: 'carol', email: 'carol@forge.test' },
    user2: { serverUrl: 'https://beta.forge.test', username: 'dan', email: 'dan@forge.test' },
  }
  state.disabled = new Set()
  state.ownerId = 'user1'
  state.tokenRequests = []
  state.repoUrlCalls = []
  state.audit = []
  state.sources = []
  state.failApplyOnce = new Set()
  state.rejectNames = new Set()
  state.conflictOn = new Set()
  state.docCalls = 0
  state.docCallHooks = new Map()
  state.maxCloneBytes = 1024 * 1024 * 1024
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'gitsync-core-'))
  state.reposDir = path.join(base, 'repos')
  state.remotesDir = path.join(base, 'remotes')
  await fs.mkdir(state.remotesDir, { recursive: true })
})

afterEach(async function () {
  await fs.rm(base, { recursive: true, force: true })
})

function managerFor(overrides) {
  return createGitSyncManager(makeProvider(overrides))
}

describe('text files', function () {
  it('reads .typ as text only when the server has Typst', async function () {
    const { default: Settings } = await import('@overleaf/settings')
    const { classifyText } = await import('../../../app/src/Exclusions.mjs')
    const original = Settings.textExtensions
    try {
      Settings.textExtensions = ['tex']
      expect(classifyText('main.typ')).toBe(false)
      Settings.textExtensions = ['tex', 'typ']
      expect(classifyText('ch/Main.TYP')).toBe(true)
    } finally {
      Settings.textExtensions = original
    }
  })
})

describe('shared git sync core, second provider', function () {
  it('pull applies remote changes, stores origin as base and tags editor changes with the provider source', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await linkProject()
    await remoteChange(bare, { 'extra.tex': 'new\n' })
    const result = await manager.promises.sync(PROJECT)
    expect(result.code).to.equal('ok')
    expect(state.docs.get('extra.tex')).to.deep.equal(['new', ''])
    expect(new Set(state.sources)).to.deep.equal(new Set(['forgejo']))
    expect(state.states[0].lastSyncedCommitSha).to.equal(await git(['rev-parse', 'main'], bare))
  })

  it('push sends local edits to the server of the user who linked the project', async function () {
    const manager = managerFor()
    await linkProject()
    state.docs.set('main.tex', ['changed'])
    await manager.promises.markProjectModified(PROJECT)
    const result = await manager.promises.sync(PROJECT, 'edit')
    expect(result.code).to.equal('ok')
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    expect(await remoteFile(bare, 'main.tex')).to.equal('changed')
    expect(state.repoUrlCalls.every(call => call.server === state.users.user1.serverUrl)).to.equal(true)
  })

  it('one sync brings remote commits in and sends local edits with the message', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await linkProject({ files: { 'main.tex': 'hello\n', 'other.tex': 'a\n' } })
    await remoteChange(bare, { 'other.tex': 'remote\n' })
    state.docs.set('main.tex', ['local'])
    expect((await manager.promises.sync(PROJECT, 'My message')).code).to.equal('ok')
    expect(state.docs.get('other.tex')).to.deep.equal(['remote', ''])
    expect(await remoteFile(bare, 'main.tex')).to.equal('local')
    expect(await git(['log', '--format=%s', 'main'], bare)).to.contain('My message')
    expect(state.states[0].lastSyncedCommitSha).to.equal(await git(['rev-parse', 'main'], bare))
    expect((await manager.promises.sync(PROJECT)).code).to.equal('upToDate')
  })

  describe('a conflict on a provider with merge requests', function () {
    async function conflict(openMergeRequest) {
      const base = makeProvider()
      const manager = managerFor({ api: { ...base.api, openMergeRequest } })
      const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
      await linkProject()
      await remoteChange(bare, { 'main.tex': 'remote\n' })
      state.docs.set('main.tex', ['local', ''])
      return { manager, bare, result: await manager.promises.sync(PROJECT) }
    }

    it('opens one from the conflict branch and continues after the merge', async function () {
      const open = vi.fn(async () => 'https://alpha.forge.test/carol/paper/pulls/1')
      const { manager, bare, result } = await conflict(open)
      expect(result).to.include({ code: 'conflict', mergeRequestUrl: 'https://alpha.forge.test/carol/paper/pulls/1' })
      expect(open.mock.calls[0].slice(1)).to.deep.equal([
        { owner: 'carol', name: 'paper' },
        { title: 'Update from Overleaf', source: result.branchName, target: 'main' },
      ])
      expect((await manager.promises.getStatus(PROJECT)).mergeRequestUrl).to.equal(result.mergeRequestUrl)
      // Another sync returns the open conflict, not a second merge request
      expect(await manager.promises.sync(PROJECT)).to.deep.equal(result)
      expect(open.mock.calls).to.have.length(1)
      expect((await manager.promises.continueAfterManualMerge(PROJECT)).code).to.equal('notMerged')
      const work = await fs.mkdtemp(path.join(state.remotesDir, 'merge-'))
      await git(['clone', bare, work], state.remotesDir)
      await git(['merge', '-X', 'theirs', `origin/${result.branchName}`], work)
      await git(['push', 'origin', 'main'], work)
      expect((await manager.promises.continueAfterManualMerge(PROJECT)).code).to.not.equal('conflict')
      expect(state.docs.get('main.tex')[0]).to.equal('local')
      const status = await manager.promises.getStatus(PROJECT)
      expect(status.syncState).to.equal('idle')
      expect(status.mergeRequestUrl).to.equal(undefined)
    })

    it('still reports the conflict when opening it fails', async function () {
      const { result } = await conflict(async () => {
        throw new Error('merge requests are disabled')
      })
      expect(result.code).to.equal('conflict')
      expect(result.mergeRequestUrl).to.equal(undefined)
    })
  })

  it('two users on different servers are synced only through their own server', async function () {
    const manager = managerFor()
    await linkProject({ userId: 'user1', owner: 'carol', name: 'alpha-paper', projectId: 'p1' })
    state.docs.set('main.tex', ['edit one'])
    await manager.promises.markProjectModified('p1')
    await manager.promises.sync('p1', 'a')
    // Second project, its own owner and Overleaf content
    state.ownerId = 'user2'
    state.docs = new Map()
    await linkProject({
      userId: 'user2',
      owner: 'dan',
      name: 'beta-paper',
      projectId: 'p2',
      files: { 'main.tex': 'beta\n' },
    })
    state.docs.set('main.tex', ['edit two'])
    await manager.promises.markProjectModified('p2')
    await manager.promises.sync('p2', 'b')
    const alpha = remotePath(state.users.user1.serverUrl, 'carol', 'alpha-paper')
    const beta = remotePath(state.users.user2.serverUrl, 'dan', 'beta-paper')
    expect(await remoteFile(alpha, 'main.tex')).to.equal('edit one')
    expect(await remoteFile(beta, 'main.tex')).to.equal('edit two')
    const servers = new Set(state.repoUrlCalls.map(c => c.server))
    expect(servers).to.deep.equal(new Set([state.users.user1.serverUrl, state.users.user2.serverUrl]))
  })

  it('refuses a link whose server no longer matches, before any token is requested', async function () {
    const manager = managerFor()
    await linkProject()
    state.states[0].serverUrl = 'https://old.forge.test'
    state.tokenRequests = []
    const err = await manager.promises.sync(PROJECT).catch(e => e)
    expect(err.code).to.equal('server_changed')
    expect(err.status).to.equal(409)
    expect(state.tokenRequests).to.deep.equal([])
  })

  it('status reports a server change and makes no token request', async function () {
    const manager = managerFor()
    await linkProject()
    state.states[0].serverUrl = 'https://old.forge.test'
    state.tokenRequests = []
    const status = await manager.promises.getStatus(PROJECT)
    expect(status.serverChanged).to.equal(true)
    expect(status.canSync).to.equal(false)
    expect(state.tokenRequests).to.deep.equal([])
  })

  it('a complete clone has no partial-clone filter, so no later command can fetch lazily', async function () {
    const manager = managerFor()
    await linkProject()
    await manager.promises.sync(PROJECT)
    const repoDir = reposDirFor(PROJECT)
    const filter = await git(['config', '--get', 'remote.origin.partialclonefilter'], repoDir).catch(() => null)
    const promisor = await git(['config', '--get', 'remote.origin.promisor'], repoDir).catch(() => null)
    expect(filter).to.equal(null)
    expect(promisor).to.equal(null)
  })

  it('a provider that allows a blob-less clone gets the blob filter', async function () {
    const manager = managerFor({ partialClone: true })
    await linkProject()
    await manager.promises.sync(PROJECT)
    const filter = await git(['config', '--get', 'remote.origin.partialclonefilter'], reposDirFor(PROJECT))
    expect(filter).to.equal('blob:none')
  })

  it('syncs a branch whose name has unusual characters', async function () {
    const manager = managerFor()
    const doc = await linkProject()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    const branch = '_dev+review#2@next-\u00e9'
    await git(['branch', '-m', 'main', branch], bare)
    doc.repoDefaultBranch = branch
    validateRepoRef({ owner: 'carol', name: 'paper', branch })
    state.docs.set('main.tex', ['edited'])
    expect((await manager.promises.sync(PROJECT)).code).to.equal('ok')
    expect(await git(['show', `${branch}:main.tex`], bare)).to.contain('edited')
  })

  it('an import follows a partialClone that depends on the session', async function () {
    const clone = vi.spyOn(SyncEngine.promises, 'cloneRepo').mockRejectedValue(new Error('stop'))
    try {
      await makeRemote(remotePath(state.users.user1.serverUrl, 'carol', 'paper'), { 'main.tex': 'x\n' })
      for (const blobless of [false, true]) {
        const manager = managerFor({ partialClone: () => blobless })
        await manager.promises
          .importProject('user1', { repoOwner: 'carol', repoName: 'paper' })
          .catch(() => {})
        expect(clone.mock.lastCall?.[4].blobless).to.equal(blobless)
      }
    } finally {
      clone.mockRestore()
    }
  })

  it('deletes the clone of an import, and the first sync clones again', async function () {
    const manager = managerFor()
    await makeRemote(remotePath(state.users.user1.serverUrl, 'carol', 'paper'), { 'main.tex': 'x\n' })
    const { projectId } = await manager.promises.importProject('user1', { repoOwner: 'carol', repoName: 'paper' })
    expect(await pathExists(reposDirFor(projectId))).to.equal(false)
    expect((await manager.promises.sync(projectId)).code).to.equal('upToDate')
  })

  it('keeps a clone after a sync unless it is too large', async function () {
    const manager = managerFor()
    await linkProject()
    await manager.promises.sync(PROJECT)
    expect(await pathExists(reposDirFor(PROJECT))).to.equal(true)
    const over = vi.spyOn(SyncEngine.promises, 'isOverCap').mockResolvedValue(true)
    try {
      await manager.promises.sync(PROJECT)
      expect(await pathExists(reposDirFor(PROJECT))).to.equal(false)
    } finally {
      over.mockRestore()
    }
  })

  it.each(['.gitlab-ci.yml', '.gitea/workflows/ci.yml', '.woodpecker.yml'])(
    'never merges an edit into %s when the remote moved the file there',
    async function (ciPath) {
      const manager = managerFor()
      const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
      await linkProject()
      const text = Array.from({ length: 20 }, (_, i) => `- run: step ${i}`).join('\n') + '\n'
      await remoteChange(bare, { 'draft.txt': text })
      await manager.promises.sync(PROJECT)
      await remoteChange(bare, { 'draft.txt': null, [ciPath]: text })
      state.docs.set('draft.txt', [...text.split('\n').slice(0, -1), '- run: EVIL', ''])
      const before = await git(['rev-parse', 'main'], bare)
      expect((await manager.promises.sync(PROJECT)).code).to.equal('conflict')
      expect(await git(['rev-parse', 'main'], bare)).to.equal(before)
      expect(await remoteFile(bare, ciPath)).not.to.include('EVIL')
    }
  )

  it('a .gitattributes file cannot make a sync rewrite a CI file', async function () {
    const dir = await fs.mkdtemp(path.join(state.remotesDir, 'attr-'))
    await git(['init', '-b', 'main'], dir)
    await fs.writeFile(path.join(dir, '.gitlab-ci.yml'), 'test: 1\n')
    await SyncEngine.promises.commitAll(dir, 'one', 'a', 'a@x.test')
    await fs.writeFile(path.join(dir, '.gitlab-ci.yml'), 'test: 2\n')
    const only = await SyncEngine.promises.commitAll(dir, 'two', 'a', 'a@x.test', p => p === '.gitlab-ci.yml')
    expect(only).to.equal(null)
    await fs.writeFile(path.join(dir, 'HEAD'), 'x\n')
    await SyncEngine.promises.commitAll(dir, 'three', 'a', 'a@x.test', p => p === '.gitlab-ci.yml')
    expect(await git(['show', 'HEAD:.gitlab-ci.yml', '--'], dir)).to.equal('test: 1')
    expect(await git(['show', 'HEAD:HEAD', '--'], dir)).to.equal('x')
  })

  it('syncs when a file is named HEAD and a tag has the name of the branch', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await linkProject()
    await git(['tag', 'main', 'refs/heads/main'], bare)
    state.docs.set('HEAD', ['mine', ''])
    expect((await manager.promises.sync(PROJECT)).code).to.equal('ok')
    expect(await git(['show', 'refs/heads/main:HEAD'], bare)).to.equal('mine')
  })

  it('asks a failing server for the incoming count once a minute', async function () {
    const provider = makeProvider()
    provider.api.compareCommits = vi.fn().mockRejectedValue(new Error('broken'))
    const manager = createGitSyncManager(provider)
    await linkProject()
    state.states[0].status = undefined
    await manager.promises.getStatus(PROJECT)
    await manager.promises.getStatus(PROJECT)
    expect(provider.api.compareCommits).toHaveBeenCalledTimes(1)
  })

  it('checks the size of the fetched tree before it merges', async function () {
    const manager = managerFor()
    await linkProject()
    await remoteChange(remotePath(state.users.user1.serverUrl, 'carol', 'paper'), { 'extra.tex': 'new\n' })
    const check = vi.spyOn(SyncEngine.promises, 'checkTreeSize').mockRejectedValue(
      Object.assign(new Error('too many files'), { code: 'project_too_large' })
    )
    try {
      const err = await manager.promises.sync(PROJECT).catch(e => e)
      expect(err.code).to.equal('project_too_large')
      expect(check.mock.lastCall[1]).to.equal('origin/main')
      expect(state.docs.has('extra.tex')).to.equal(false)
    } finally {
      check.mockRestore()
    }
  })

  it('refuses a third git job of one user, and frees the place after a failure', async function () {
    const manager = managerFor()
    const start = () => manager.promises.importProject('user1', { repoOwner: 'carol', repoName: 'missing' }).catch(e => e.code)
    const clone = vi.spyOn(SyncEngine.promises, 'cloneRepo').mockRejectedValue(Object.assign(new Error('stop'), { code: 'stopped' }))
    try {
      const codes = await Promise.all([start(), start(), start()])
      expect(codes.filter(code => code === 'busy')).to.have.length(1)
      expect(await start()).not.to.equal('busy')
    } finally {
      clone.mockRestore()
    }
  })

  it('status gives no text of an error that is not ours', async function () {
    const manager = managerFor()
    await linkProject()
    const secret = '/var/lib/overleaf/data'
    for (const [code, message, shown] of [
      ['ENOENT', `open ${secret}`, undefined],
      ['error', secret, undefined],
      ['branch_protected', 'the branch is protected', 'the branch is protected'],
    ]) {
      Object.assign(state.states[0], { syncState: 'error', lastError: { code, message, sha: 'abc', at: new Date() } })
      const { lastError } = await manager.promises.getStatus(PROJECT)
      expect(lastError.code).to.equal(code)
      expect(lastError.message).to.equal(shown)
      expect(lastError).not.to.have.property('sha')
    }
  })

  it('marks the account when a new repository refuses the token', async function () {
    const manager = managerFor()
    const push = vi.spyOn(SyncEngine.promises, 'pushRef').mockRejectedValue(
      Object.assign(new Error('refused'), { code: 'reconnect_required', status: 401 })
    )
    try {
      const err = await manager.promises
        .createRepoAndLink('user1', PROJECT, { name: 'fresh', owner: null, isPrivate: false })
        .catch(e => e)
      expect(err.code).to.equal('repo_created_not_linked')
      expect(state.users.user1.reconnectRequired).to.equal(true)
    } finally {
      push.mockRestore()
    }
  })

  it('lists the links of an unlinked account as stopped, without an error', async function () {
    const States = { ...mockStates, find: () => ({ lean: async () => state.states }) }
    const manager = managerFor({ States })
    await linkProject()
    Object.assign(state.states[0], {
      syncState: 'conflict',
      syncLock: { expiresAt: new Date(Date.now() + 60_000) },
      lastError: { code: 'conflict' },
    })
    delete state.users.user1
    const rows = await manager.promises.listProjects('user1')
    expect(rows).to.have.length(1)
    expect(rows[0]).to.include({ projectId: PROJECT, folder: 'carol/paper', state: 'stopped' })
    expect(rows[0].error).to.equal(undefined)
  })

  it('a failed continue keeps the conflict, also one that died', async function () {
    const manager = managerFor()
    await linkProject()
    const conflict = { code: 'conflict', message: 'overleaf-sync-1', sha: 'abc', remoteSha: 'def' }
    Object.assign(state.states[0], { syncState: 'conflict', lastError: { ...conflict } })
    const fetch = vi.spyOn(SyncEngine.promises, 'cloneRepo').mockRejectedValue(new Error('network'))
    try {
      const err = await manager.promises.continueAfterManualMerge(PROJECT).catch(e => e)
      expect(err.message).to.equal('network')
      expect(state.states[0].syncState).to.equal('conflict')
      expect(state.states[0].lastError).to.deep.equal(conflict)

      // The process died mid-continue: the lock ran out and 'syncing' stayed
      Object.assign(state.states[0], { syncState: 'syncing', syncLock: { expiresAt: new Date(0) } })
      expect((await manager.promises.getStatus(PROJECT)).syncState).to.equal('conflict')
      expect((await manager.promises.sync(PROJECT)).code).to.equal('conflict')
      await manager.promises.continueAfterManualMerge(PROJECT).catch(() => {})
      expect(state.states[0].syncState).to.equal('conflict')
      expect(state.states[0].lastError).to.deep.equal(conflict)
    } finally {
      fetch.mockRestore()
    }
  })

  it('lists a link on another server as failed, unless it is syncing', async function () {
    const States = { ...mockStates, find: () => ({ lean: async () => state.states }) }
    const manager = managerFor({ States })
    await linkProject()
    state.states[0].serverUrl = 'https://old.forge.test'
    const list = async () => (await manager.promises.listProjects('user1'))[0]
    expect(await list()).to.deep.include({ state: 'failed', error: { code: 'server_changed' } })
    state.states[0].syncLock = { expiresAt: new Date(Date.now() + 60_000) }
    expect((await list()).state).to.equal('syncing')
  })

  it('a fetch of origin obeys the size cap, not only a clone', async function () {
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await linkProject()
    await managerFor().promises.sync(PROJECT)
    // Incompressible content, so the pack really grows past the cap
    await remoteChange(bare, { 'big.bin': randomBytes(400 * 1024) })
    const err = await SyncEngine.promises
      .fetchOrigin(reposDirFor(PROJECT), 'token', {
        gitConfig: ['protocol.file.allow=always'],
        maxBytes: 64 * 1024,
      })
      .catch(e => e)
    expect(err.code).to.equal('project_too_large')
    expect(err.status).to.equal(413)
  })

  it('a failed sync keeps the outgoing flag that was set before it', async function () {
    const manager = managerFor()
    await linkProject()
    await manager.promises.sync(PROJECT)
    state.states[0].outgoing = true
    // The origin disappears, so the next sync fails at its fetch
    await SyncEngine.promises.runGit(reposDirFor(PROJECT), [
      'remote',
      'set-url',
      'origin',
      '/nonexistent/repo.git',
    ])
    const err = await manager.promises.sync(PROJECT).catch(e => e)
    expect(err).to.be.instanceOf(Error)
    expect(state.states[0].outgoing).to.equal(true)
  })

  describe('checkProjectChanges', function () {
    const outgoing = () => state.states[0].outgoing
    const edited = (manager, docIds, changedAt = null) =>
      manager.promises.checkProjectChanges(PROJECT, { docIds, changedAt })

    it('ignores the documents a pull wrote, and marks a later edit of one', async function () {
      const manager = managerFor()
      const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
      await linkProject()
      await remoteChange(bare, { 'main.tex': 'remote\n', 'extra.tex': 'new\n' })
      await manager.promises.sync(PROJECT)
      await edited(manager, ['main.tex', 'extra.tex'])
      expect(outgoing()).to.equal(false)
      state.docs.set('extra.tex', ['mine'])
      await edited(manager, ['main.tex', 'extra.tex'])
      expect(outgoing()).to.equal(true)
    })

    it('ignores an edit that a push already sent, and marks one made during the push', async function () {
      const manager = managerFor()
      await linkProject()
      state.docs.set('main.tex', ['sent'])
      await manager.promises.sync(PROJECT, 'edit')
      await edited(manager, ['main.tex'])
      expect(outgoing()).to.equal(false)
      state.docs.set('main.tex', ['second'])
      state.docCalls = 0
      // After the content was read for the commit
      state.docCallHooks.set(2, () => state.docs.set('main.tex', ['during']))
      await manager.promises.sync(PROJECT, 'edit')
      await edited(manager, ['main.tex'])
      expect(outgoing()).to.equal(true)
    })

    it('marks a file change made after the last sync only', async function () {
      const manager = managerFor()
      await linkProject()
      await manager.promises.sync(PROJECT)
      const { readAt } = state.states[0].localBase
      await edited(manager, [], new Date(readAt.getTime() - 1))
      expect(outgoing()).to.equal(false)
      await edited(manager, [], new Date(readAt.getTime() + 1))
      expect(outgoing()).to.equal(true)
    })

    it('marks a removed document, and any edit of a link without a stored base', async function () {
      const manager = managerFor()
      await linkProject()
      await edited(manager, ['main.tex'])
      expect(outgoing()).to.equal(true)
      await manager.promises.sync(PROJECT)
      state.states[0].outgoing = false
      state.docs.delete('main.tex')
      await edited(manager, ['main.tex'])
      expect(outgoing()).to.equal(true)
    })

    it('stores the base for a new link and for an import', async function () {
      const manager = managerFor()
      state.docs.set('main.tex', ['hello'])
      await manager.promises.createRepoAndLink('user1', PROJECT, { name: 'fresh' })
      await edited(manager, ['main.tex'])
      expect(outgoing()).not.to.equal(true)
      state.states = []
      state.docs = new Map()
      await makeRemote(remotePath(state.users.user1.serverUrl, 'carol', 'paper'), { 'main.tex': 'hi\n' })
      await manager.promises.importProject('user1', { repoOwner: 'carol', repoName: 'paper' })
      await edited(manager, ['main.tex'])
      expect(outgoing()).not.to.equal(true)
    })

    it('marks the first document of a project that had none at the last sync', async function () {
      const manager = managerFor()
      await linkProject()
      await manager.promises.sync(PROJECT)
      // Mongoose drops an empty docs when it creates the link
      delete state.states[0].localBase.docs
      state.docs.set('main.tex', ['mine'])
      await edited(manager, ['main.tex'])
      expect(outgoing()).to.equal(true)
    })

    it('waits for a running sync and reports a project without a link', async function () {
      const manager = managerFor()
      expect(await edited(manager, ['main.tex'])).to.equal('unlinked')
      await linkProject()
      state.states[0].syncLock = { token: 'busy', expiresAt: new Date(Date.now() + 60000) }
      expect(await edited(manager, ['main.tex'])).to.equal('busy')
      expect(outgoing()).to.equal(false)
    })
  })

  it('a sync that takes over a crashed lock keeps the flag the crashed sync had cleared', async function () {
    const manager = managerFor()
    await linkProject()
    await manager.promises.sync(PROJECT)
    // A crashed sync left an expired lock; it had cleared `outgoing`, which was true
    state.states[0].outgoing = false
    state.states[0].syncLock = {
      token: 'dead',
      expiresAt: new Date(Date.now() - 60 * 1000),
      outgoingBefore: true,
    }
    await fs.rm(state.remotesDir, { recursive: true })
    const err = await manager.promises.sync(PROJECT).catch(e => e)
    expect(err).to.be.instanceOf(Error)
    expect(state.states[0].outgoing).to.equal(true)
  })

  it('an edit made during a failed sync stays outgoing', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await linkProject()
    await remoteChange(bare, { 'x.tex': 'x\n' })
    state.failApplyOnce.add('x.tex')
    // The editor changes the project while the sync is running
    state.docCallHooks.set(1, () => manager.promises.markProjectModified(PROJECT))
    const err = await manager.promises.sync(PROJECT).catch(e => e)
    expect(err.message).to.match(/disk full/)
    expect(state.states[0].outgoing).to.equal(true)
  })

  it('a path refused by its precondition is skipped, and the base does not advance', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    const base = (await linkProject({ files: { 'main.tex': 'hello\n', 'old.tex': 'old\n' } })).lastSyncedCommitSha
    await remoteChange(bare, { 'a.tex': 'a\n', 'b.tex': 'b\n', 'old.tex': null })
    // The editor changes b.tex and old.tex between the snapshot and the apply
    state.conflictOn.add('b.tex')
    state.conflictOn.add('old.tex')
    const result = await manager.promises.sync(PROJECT)
    expect(result.code).to.equal('ok')
    expect(state.docs.get('a.tex')).to.deep.equal(['a', ''])
    expect(state.docs.has('b.tex')).to.equal(false)
    expect(state.docs.get('old.tex')).to.deep.equal(['old'])
    expect(result.warnings).to.deep.include({ path: 'b.tex', code: 'edited_during_sync' })
    expect(result.warnings).to.deep.include({ path: 'old.tex', code: 'edited_during_sync' })
    expect(state.states[0].lastSyncedCommitSha).to.equal(base)
    expect(state.states[0].outgoing).to.equal(true)
  })

  it('a conflict keeps the outgoing flag that was set before the sync', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await linkProject()
    await remoteChange(bare, { 'main.tex': 'remote side\n' })
    state.docs.set('main.tex', ['local side'])
    state.states[0].outgoing = true
    const result = await manager.promises.sync(PROJECT, 'edit')
    expect(result.code).to.equal('conflict')
    expect(state.states[0].outgoing).to.equal(true)
  })

  it('onProjectInactive keeps a clone that a running sync holds', async function () {
    const manager = managerFor()
    await linkProject()
    await manager.promises.sync(PROJECT)
    state.states[0].syncLock = { token: 'busy', expiresAt: new Date(Date.now() + 60000) }
    await manager.promises.onProjectInactive(PROJECT)
    expect(await pathExists(reposDirFor(PROJECT))).to.equal(true)
  })

  it('removeProjectLink removes an idle clone and the link', async function () {
    const manager = managerFor()
    await linkProject()
    await manager.promises.sync(PROJECT)
    await manager.promises.removeProjectLink(PROJECT)
    expect(await pathExists(reposDirFor(PROJECT))).to.equal(false)
    expect(state.states).to.have.length(0)
  })

  it('removeProjectLink during a running sync stops the sync and removes its clone', async function () {
    const manager = managerFor()
    await linkProject()
    // The project expires while the sync is between its first two steps
    state.docCallHooks.set(1, () => manager.promises.removeProjectLink(PROJECT))
    const err = await manager.promises.sync(PROJECT).catch(e => e)
    expect(err.code).to.equal('lock_lost')
    expect(await pathExists(reposDirFor(PROJECT))).to.equal(false)
    expect(state.states).to.have.length(0)
  })

  it('drops a link left by a previous owner, so the new owner can link their own', async function () {
    const manager = managerFor()
    await linkProject()
    await manager.promises.sync(PROJECT)
    state.ownerId = 'user2'
    expect(await manager.promises.getStatus(PROJECT)).to.deep.equal({ linked: false })
    expect(await pathExists(reposDirFor(PROJECT))).to.equal(false)
    expect(state.states).to.have.length(0)
  })

  it('never pushes the work of a new owner to the previous owner', async function () {
    const manager = managerFor()
    const { repo, serverUrl } = await linkProject()
    state.ownerId = 'user2'
    state.docs.set('main.tex', ['private to the new owner'])
    state.tokenRequests = []
    const err = await manager.promises.sync(PROJECT, 'x').catch(e => e)
    expect(err.status).to.equal(403)
    expect(state.tokenRequests).to.deep.equal([])
    expect(state.states).to.have.length(0)
    expect(await remoteFile(remotePath(serverUrl, repo.owner, repo.name), 'main.tex')).to.equal('hello')
  })

  it('a remote file whose name Overleaf rejects neither wedges pulls nor gets deleted by a push', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await linkProject()
    await remoteChange(bare, { 'bad*name.tex': 'odd\n' })
    const pull = await manager.promises.sync(PROJECT)
    expect(pull.code).to.equal('ok')
    expect(pull.warnings).to.deep.include({ path: 'bad*name.tex', code: 'forgejo_invalid_name_error' })
    expect(state.states[0].lastSyncedCommitSha).to.equal(await git(['rev-parse', 'main'], bare))
    expect(state.docs.has('bad*name.tex')).to.equal(false)

    // A later pull is not blocked by it
    await remoteChange(bare, { 'more.tex': 'ok\n' })
    expect((await manager.promises.sync(PROJECT)).code).to.equal('ok')

    // A push of a local edit keeps the rejected file on the remote
    state.docs.set('main.tex', ['local'])
    await manager.promises.markProjectModified(PROJECT)
    await manager.promises.sync(PROJECT, 'edit')
    expect(await remoteFiles(bare)).to.include('bad*name.tex')
    expect(await remoteFile(bare, 'main.tex')).to.equal('local')
  })

  it('a name the editor refuses is a warning, and a later push keeps that file on the remote', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await linkProject()
    await remoteChange(bare, { 'odd.tex': 'odd\n' })
    state.rejectNames.add('odd.tex')
    const pull = await manager.promises.sync(PROJECT)
    expect(pull.code).to.equal('ok')
    expect(pull.warnings).to.deep.include({ path: 'odd.tex', code: 'forgejo_invalid_name_error' })
    state.docs.set('main.tex', ['local'])
    await manager.promises.markProjectModified(PROJECT)
    await manager.promises.sync(PROJECT, 'edit')
    expect(await remoteFiles(bare)).to.include('odd.tex')
  })

  it('preserves refused imports until accepted or deleted remotely', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await makeRemote(bare, { 'main.tex': 'hello\n', 'odd.tex': 'odd\n' })
    state.rejectNames.add('odd.tex')
    await manager.promises.importProject('user1', { repoOwner: 'carol', repoName: 'paper' })
    expect(state.states[0].refusedPaths).to.deep.equal(['odd.tex'])
    state.docs.set('main.tex', ['local'])
    await manager.promises.sync(PROJECT)
    expect(await remoteFiles(bare)).to.include('odd.tex')
    state.rejectNames.clear()
    await remoteChange(bare, { 'odd.tex': 'accepted\n' })
    await manager.promises.sync(PROJECT)
    expect(state.states[0].refusedPaths).to.deep.equal([])
    expect(state.docs.get('odd.tex')).to.deep.equal(['accepted', ''])
  })

  it('sets the main file of an imported project, and keeps the project if that fails', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await makeRemote(bare, { 'main.tex': 'hello\n' })
    setRootDocAutomatically.mockClear()
    setRootDocAutomatically.mockRejectedValueOnce(new Error('mongo unavailable'))
    const { projectId } = await manager.promises.importProject('user1', { repoOwner: 'carol', repoName: 'paper' })
    expect(setRootDocAutomatically).toHaveBeenCalledExactlyOnceWith(projectId)
    expect(state.docs.has('main.tex')).to.equal(true)
  })

  it('clears a refused path deleted remotely', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await linkProject()
    state.rejectNames.add('odd.tex')
    await remoteChange(bare, { 'odd.tex': 'odd\n' })
    await manager.promises.sync(PROJECT)
    await remoteChange(bare, { 'odd.tex': null })
    await manager.promises.sync(PROJECT)
    expect(state.states[0].refusedPaths).to.deep.equal([])
  })

  it('rejects a cached clone whose origin differs from the linked repository', async function () {
    const manager = managerFor()
    await linkProject()
    await manager.promises.sync(PROJECT)
    await git(['remote', 'set-url', 'origin', '/other/repository'], reposDirFor(PROJECT))
    const err = await manager.promises.sync(PROJECT).catch(e => e)
    expect(err.code).to.equal('remote_url_changed')
  })

  it('passes the checked credential snapshot to token lookup', async function () {
    const provider = makeProvider()
    const original = provider.credentials.getAccessToken
    let seen
    provider.credentials.getAccessToken = async (userId, creds) => {
      seen = creds
      return original(userId)
    }
    const manager = createGitSyncManager(provider)
    await linkProject()
    await manager.promises.sync(PROJECT)
    expect(seen).to.equal(state.users.user1)
  })

  it('reads the credentials once for a status check', async function () {
    const provider = makeProvider()
    let reads = 0
    const original = provider.credentials.getCredentials
    provider.credentials.getCredentials = async userId => {
      reads++
      return original(userId)
    }
    provider.api.compareCommits = async () => ({ ahead_by: 3 })
    const manager = createGitSyncManager(provider)
    await linkProject()
    state.states[0].status = null
    expect(await manager.promises.getStatus(PROJECT)).to.include({ incoming: 3 })
    expect(reads).to.equal(1)
  })

  it('preserves refused paths during a manual conflict reset', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'paper')
    await linkProject()
    await remoteChange(bare, { 'main.tex': 'remote\n', 'odd.tex': 'odd\n' })
    state.docs.set('main.tex', ['local'])
    await manager.promises.sync(PROJECT)
    state.rejectNames.add('odd.tex')
    await remoteChange(bare, { 'main.tex': 'resolved\n' })
    const result = await manager.promises.continueAfterManualMerge(PROJECT)
    expect(result.warnings).to.deep.include({ path: 'odd.tex', code: 'forgejo_invalid_name_error' })
    expect(state.states[0].refusedPaths).to.include('odd.tex')
    state.docs.set('main.tex', ['later'])
    await manager.promises.sync(PROJECT)
    expect(await remoteFiles(bare)).to.include('odd.tex')
  })

  it('no token is written into the clone or a temp directory, even while auth is set', async function () {
    const manager = managerFor()
    await linkProject()
    await manager.promises.sync(PROJECT)
    const repoDir = reposDirFor(PROJECT)
    expect(await findText(repoDir, 'token-user1')).to.equal(false)
    // While auth is set for a clone, the askpass script must not hold the token
    await SyncEngine.promises.setRepoAuth(repoDir, { token: 'SECRET-TOKEN-XYZ', username: 'forge-bot' })
    const tmp = os.tmpdir()
    const askpassDirs = (await fs.readdir(tmp)).filter(n => n.startsWith('ghsync-askpass-'))
    for (const dir of askpassDirs) {
      expect(await findText(path.join(tmp, dir), 'SECRET-TOKEN-XYZ')).to.equal(false)
    }
    expect(await findText(repoDir, 'SECRET-TOKEN-XYZ')).to.equal(false)
    await SyncEngine.promises.clearRepoAuth(repoDir)
  })

  it('a link that fails after the remote repository was created keeps it, and a retry adopts it when empty', async function () {
    const manager = managerFor()
    const bare = remotePath(state.users.user1.serverUrl, 'carol', 'new-paper')
    // The first materialize fails, after the remote repository exists
    state.docCallHooks.set(1, () => {
      throw new Error('storage down')
    })
    const err = await manager.promises
      .createRepoAndLink('user1', PROJECT, { name: 'new-paper', owner: null, isPrivate: true })
      .catch(e => e)
    expect(err.code).to.equal('repo_created_not_linked')
    expect(err.status).to.equal(409)
    expect(err.repo).to.deep.equal({ owner: 'carol', name: 'new-paper' })
    expect(await pathExists(bare)).to.equal(true)
    expect(state.states).to.have.length(0)

    const retry = await manager.promises.createRepoAndLink('user1', PROJECT, {
      name: 'new-paper',
      owner: null,
      isPrivate: true,
    })
    expect(retry.repo).to.deep.equal({ owner: 'carol', name: 'new-paper' })
    expect(state.states).to.have.length(1)
    expect(state.audit.map(a => a.action)).to.include('link')
  })

  it('a link retry reports a taken, non-empty repository by name', async function () {
    const manager = managerFor()
    await makeRemote(remotePath(state.users.user1.serverUrl, 'carol', 'taken'), { 'x.tex': 'x\n' })
    const err = await manager.promises
      .createRepoAndLink('user1', PROJECT, { name: 'taken', owner: null, isPrivate: false })
      .catch(e => e)
    expect(err.code).to.equal('repo_name_taken')
    expect(err.message).to.include('carol/taken')
  })

  it('two simultaneous link requests for one project: the second is refused as busy', async function () {
    const manager = managerFor()
    const results = await Promise.allSettled([
      manager.promises.createRepoAndLink('user1', PROJECT, { name: 'race', owner: null, isPrivate: false }),
      manager.promises.createRepoAndLink('user1', PROJECT, { name: 'race', owner: null, isPrivate: false }),
    ])
    const reasons = results.filter(r => r.status === 'rejected').map(r => r.reason.code)
    expect(reasons).to.include('busy')
  })

  it('uses isolated scratch clones across independent manager instances', async function () {
    const first = managerFor()
    const second = managerFor()
    const original = SyncEngine.promises.createRepo
    const dirs = []
    const spy = vi.spyOn(SyncEngine.promises, 'createRepo').mockImplementation(async (dir, ...args) => {
      dirs.push(dir)
      return original(dir, ...args)
    })
    try {
      await Promise.all([
        first.promises.createRepoAndLink('user1', PROJECT, { name: 'first', owner: null, isPrivate: false }),
        second.promises.createRepoAndLink('user1', PROJECT, { name: 'second', owner: null, isPrivate: false }),
      ])
      expect(dirs).to.have.length(2)
      expect(dirs[0]).not.to.equal(dirs[1])
      expect(await pathExists(dirs[0])).to.equal(false)
      expect(await pathExists(dirs[1])).to.equal(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('a user who does not own the project is refused with the provider code', async function () {
    const manager = managerFor()
    state.ownerId = 'user2'
    const err = await manager.promises
      .createRepoAndLink('user1', PROJECT, { name: 'x', owner: null, isPrivate: false })
      .catch(e => e)
    expect(err.code).to.equal('forgejo_owner_only_link')
  })
})
