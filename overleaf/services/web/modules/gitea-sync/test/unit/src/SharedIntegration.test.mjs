import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const s = vi.hoisted(() => ({ states: [], creds: null, responses: [], write: true, owner: 'u', dirs: [], settings: { enableGiteaSync: true, giteaSync: { reposDir: '', apiBase: 'https://gitea.com/api/v4' } } }))
vi.mock('@overleaf/settings', () => ({ default: s.settings }))
vi.mock('@overleaf/logger', () => ({ default: { info() {}, warn() {}, error() {}, err() {}, debug() {} } }))
const states = {
  findOne: async filter => s.states.find(d => d.project_id === filter.project_id) || null,
  find: async filter => s.states.filter(d => d.user_id === filter.user_id),
  findOneAndUpdate: async (filter, update) => {
    const d = s.states.find(d => d.project_id === filter.project_id)
    if (!d || (d.syncLock?.expiresAt && d.syncLock.expiresAt > new Date())) return null
    Object.assign(d, update.$set)
    return d
  },
  updateOne: async (filter, update) => {
    const d = s.states.find(d => d.project_id === filter.project_id && (!filter['syncLock.token'] || d.syncLock?.token === filter['syncLock.token']))
    if (!d) return { matchedCount: 0 }
    Object.assign(d, update.$set)
    if (update.$unset?.syncLock !== undefined) delete d.syncLock
    return { matchedCount: 1 }
  },
  deleteOne: async filter => { s.states = s.states.filter(d => d.project_id !== filter.project_id) },
  deleteMany: async filter => { s.states = s.states.filter(d => d.user_id !== filter.user_id) },
  create: async doc => { s.states.push(doc); return doc },
}
vi.mock('../../../app/src/models/GiteaSyncModels.mjs', () => ({ GiteaSyncProjectStates: states }))
vi.mock('../../../app/src/GiteaCredentialsManager.mjs', () => ({ default: { createGiteaCredentialsManager: () => ({ promises: {
  getCredentials: async () => s.creds,
  getAccessToken: async () => 'token',
  hasAccess: async () => true,
  requireAccess: async () => {},
  link: async () => { throw Object.assign(new Error('no'), s.linkError) },
  deleteCredentials: async () => { s.creds = null },
} }) } }))
vi.mock('../../../../file-sync/app/src/GuardedHttpClient.mjs', () => ({
  default: { request: vi.fn(async () => { const next = s.responses.shift(); if (!next) throw new Error('unexpected request'); return next }) },
  gitRemoteConfig: async () => [], retryAfterMs: () => null,
}))
vi.mock('../../../../git-sync/app/src/SyncEngine.mjs', () => ({ default: { promises: {
  repoDirFor: (base, id) => path.join(base, id),
  createRepo: async dir => { await fs.mkdir(dir, { recursive: true }) },
  commitAll: async () => {}, pushRef: async () => {}, getHeadSha: async () => 'sha',
  deleteRepoDir: async dir => { s.dirs.push(dir); await fs.rm(dir, { recursive: true, force: true }) },
} } }))
vi.mock('../../../../git-sync/app/src/SyncFileOps.mjs', () => ({ default: { promises: {} } }))
vi.mock('../../../../../app/src/Features/Project/ProjectCreationHandler.mjs', () => ({ default: { promises: {} } }))
vi.mock('../../../../../app/src/Features/Project/ProjectRootDocManager.mjs', () => ({ default: { promises: {} } }))
vi.mock('../../../../../app/src/Features/Project/ProjectDeleter.mjs', () => ({ default: { promises: {} } }))
vi.mock('../../../../git-sync/app/src/ProjectContentIO.mjs', () => ({ default: { promises: { materializeProject: async () => {} } } }))
vi.mock('../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs', () => ({ default: { promises: { flushProjectToMongo: async () => {} } } }))
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({ default: { promises: { getProject: async () => ({ owner_ref: s.owner }) } } }))
vi.mock('../../../../../app/src/Features/Authorization/AuthorizationManager.mjs', () => ({ default: { promises: { canUserWriteProjectContent: async () => s.write, canUserReadProject: async () => true } } }))
vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({ default: { requireLogin: () => () => {} } }))
vi.mock('../../../../../app/src/Features/Security/RateLimiterMiddleware.mjs', () => ({ default: { rateLimit: () => () => {} } }))
vi.mock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({ RateLimiter: class {} }))
vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({ default: { promises: { addEntry: async () => {} } } }))

const { default: module } = await import('../../../index.mjs')
let dir, routes
function response() { return { statusCode: 200, status(n) { this.statusCode = n; return this }, json(body) { this.body = body; return this } } }
async function call(route, body = {}) {
  const res = response()
  await routes.get(route)({ user: { _id: 'u' }, params: { projectId: 'p' }, body, query: {}, ip: '127.0.0.1' }, res)
  return res
}
function reply(status, body) { return { status, body, headers: {} } }

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'sync-provider-test-'))
  s.settings.giteaSync.reposDir = dir
  s.settings.enableGiteaSync = true
  s.creds = { giteaUsername: 'alice', email: 'a@example.org', serverUrl: 'https://example.org' }
  s.states = []; s.responses = []; s.dirs = []; s.write = true; s.owner = 'u'
  vi.stubGlobal('fetch', vi.fn(async () => { const next = s.responses.shift(); if (!next) throw new Error('unexpected request'); return next }))
  routes = new Map()
  const router = { get(p, ...handlers) { routes.set(`GET ${p}`, handlers.at(-1)) }, post(p, ...handlers) { routes.set(`POST ${p}`, handlers.at(-1)) } }
  module.router.apply(router)
})
afterEach(async () => { vi.unstubAllGlobals(); await fs.rm(dir, { recursive: true, force: true }) })

describe('Gitea sign-in routes', () => {
  it.each([
    [{ clientId: 'id', clientSecret: 'secret' }, true],
    [{ clientId: 'id', clientSecret: '' }, false],
    [{ clientId: '', clientSecret: 'secret' }, false],
  ])('with %o exist: %s', (app, exist) => {
    Object.assign(s.settings.giteaSync, app)
    const paths = []
    const router = { get: path => paths.push(path), post: () => {} }
    module.router.apply(router)
    module.router.applyNonCsrfRouter(router)
    Object.assign(s.settings.giteaSync, { clientId: '', clientSecret: '' })
    expect(paths.includes('/auth/gitea/oauth')).toBe(exist)
    expect(paths.includes('/auth/gitea/callback')).toBe(exist)
  })
})

describe('Gitea shared manager and router integration', () => {
  const create = () => call('POST /project/:projectId/gitea/create-repo', { name: 'paper', owner: 'alice' })
  const user = () => reply(200, { id: 1, login: 'alice' })
  const duplicate = () => reply(409, { message: 'repository already exists' })
  const repo = empty => reply(200, { name: 'paper', owner: { login: 'alice' }, empty, default_branch: empty ? null : 'main' })

  it('defaults a missing owner to the authenticated account', async () => {
    s.responses.push(user(), repo(true))
    const result = await call('POST /project/:projectId/gitea/create-repo', { name: 'paper' })
    expect(result.body).toEqual({ repo: { owner: 'alice', name: 'paper' } })
  })

  it('adopts an empty duplicate and reports a nonempty duplicate without linking', async () => {
    s.responses.push(user(), duplicate(), repo(true))
    expect((await create()).body).toEqual({ repo: { owner: 'alice', name: 'paper' } })
    expect(s.states[0].lastSyncedCommitSha).toBe('sha')
    s.states = []
    s.responses.push(user(), duplicate(), repo(false))
    const res = await create()
    expect(res.statusCode).toBe(409)
    expect(res.body.code).toBe('repo_name_taken')
    expect(s.states).toHaveLength(0)
  })

  it('returns project and provider permission errors without creating a link', async () => {
    s.write = false
    let res = await create()
    expect(res.statusCode).toBe(403)
    expect(res.body.code).toBe('forbidden')
    expect(s.responses).toHaveLength(0)
    s.write = true
    s.responses.push(user(), reply(403, {}))
    res = await create()
    expect(res.statusCode).toBe(403)
    expect(res.body.code).toBe('insufficient_scope')
    expect(s.states).toHaveLength(0)
  })

  it.each([
    [{ code: 'reconnect_required', status: 401 }, 400, 'token_refused'],
    [{ code: 'insufficient_scope', status: 403 }, 403, 'insufficient_scope'],
  ])('answers a link refused with %o', async (error, status, code) => {
    s.linkError = error
    const res = await call('POST /auth/gitea/link', { serverUrl: 'https://example.org', accessToken: 'bad' })
    expect(res.statusCode).toBe(status)
    expect(res.body.code).toBe(code)
  })

  it('unlinks via the account route and resumes after relinking', async () => {
    s.states = [{ project_id: 'p', user_id: 'u', repo: { owner: 'alice', name: 'paper' }, repoDefaultBranch: 'main', lastSyncedCommitSha: 'sha' }]
    const saved = s.creds
    expect((await call('POST /auth/gitea/unlink')).body).toEqual({ ok: true })
    expect(s.states).toHaveLength(1)
    expect((await call('GET /project/:projectId/gitea/status')).body).toMatchObject({ reconnectRequired: true, canSync: false })
    s.creds = saved
    expect((await call('GET /project/:projectId/gitea/status')).body).toMatchObject({ reconnectRequired: false, canSync: true })
  })

  it.each(['removeGitea', 'deleteUser', 'expireDeletedUser'])('%s cleans the account with the correct link lifecycle', async hook => {
    s.states = [{ project_id: 'p', user_id: 'u', repo: { owner: 'alice', name: 'paper' }, lastSyncedCommitSha: 'sha', outgoing: true }]
    await fs.mkdir(path.join(dir, 'p'))
    await module.hooks.promises[hook]('u')
    expect(s.creds).toBeNull()
    expect(s.dirs).toContain(path.join(dir, 'p'))
    if (hook === 'removeGitea') {
      expect(s.states).toHaveLength(1)
      expect(s.states[0]).toMatchObject({ lastSyncedCommitSha: 'sha', outgoing: true })
      expect((await call('GET /project/:projectId/gitea/status')).body).toMatchObject({ linked: true, reconnectRequired: true })
    } else expect(s.states).toHaveLength(0)
  })
})
