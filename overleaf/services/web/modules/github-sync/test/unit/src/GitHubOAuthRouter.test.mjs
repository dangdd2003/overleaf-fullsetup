import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const db = {
  users: new Map(),
  audit: [],
  lastUserUpdate: null,
  projectStates: new Map(),
  unlinkedUsers: [],
  unlinkedProjects: [],
  importedProjects: [],
  importError: null,
  createdRepos: [],
  markedModified: [],
  removedUsers: [],
  inactiveProjects: [],
  canReadProject: true,
  canWriteProject: true,
  syncBusy: false,
}

const settingsMock = () => ({
  default: {
    siteUrl: 'https://overleaf.test',
    enableGithubSync: true,
    githubSync: {
      apiBase: 'https://api.github.test',
      gitBase: 'https://github.com',
      redirectUri: 'https://overleaf.test/auth/github/callback',
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
    },
  },
  __esModule: true,
})

const loggerMock = () => ({
  default: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    err: vi.fn(),
  },
  __esModule: true,
})

const credsMock = () => ({
  default: {
    promises: {
      hasAccess: async () => true,
      requireAccess: async () => {},
      storeCredentials: async (userId, payload) => {
        db.users.set(String(userId), payload)
      },
      getCredentials: async userId => db.users.get(String(userId)) || null,
      getAccessToken: async userId => {
        const cred = db.users.get(String(userId))
        if (!cred) throw new Error('not linked')
        return cred.accessToken
      },
      deleteCredentials: async userId => db.users.delete(String(userId)),
    },
  },
  __esModule: true,
})

const apiMock = () => ({
  default: {
    promises: {
      getUser: async token => ({ id: 42, login: 'octocat' }),
      getPrimaryEmail: async () => 'octo@example.com',
      listRepos: async (token, opts) => ({ repos: [{ id: 1, name: 'repo-1' }], hasMore: false, nextPage: null }),
      listOrgs: async token => [{ id: 1, login: 'org-1' }],
      listBranches: async (token, repo, page) => ({ branches: ['main'], hasMore: false }),
    },
  },
  __esModule: true,
})

const userMock = () => ({
  User: {
    exists: async query => {
      const { externalUserId } = query.thirdPartyIdentifiers.$elemMatch
      const owner = db.githubOwners?.[externalUserId]
      return owner && owner !== query._id.$ne ? { _id: owner } : null
    },
    updateOne: async (query, update) => {
      db.lastUserUpdate = { query, update }
      return { modifiedCount: 1 }
    },
  },
  __esModule: true,
})

const auditMock = () => ({
  default: {
    promises: {
      addEntry: async (...args) => {
        db.audit.push(args)
      },
    },
  },
  __esModule: true,
})

const authControllerMock = () => ({
  default: {
    requireLogin: () => (req, res, next) => next(),
  },
  __esModule: true,
})

const authManagerMock = () => ({
  default: {
    promises: {
      canUserReadProject: async (userId, projectId) => db.canReadProject,
      canUserWriteProjectContent: async (userId, projectId) =>
        db.canWriteProject,
    },
  },
  __esModule: true,
})

const modelsMock = () => ({ GithubSyncProjectStates: {} })

const syncManagerMock = () => ({
  default: {
    promises: {
      getState: async projectId => db.projectStates.get(String(projectId)) || null,
      getStatus: async projectId => ({ status: 'synced', projectId }),
      sync: async (projectId, message) => {
        if (db.syncBusy) {
          const err = new Error('Project is currently busy syncing')
          err.code = 'busy'
          throw err
        }
        return { status: 'synced', projectId, message }
      },
      unlinkProject: async projectId => {
        db.unlinkedProjects.push(String(projectId))
        db.projectStates.delete(String(projectId))
      },
      unlinkAccount: async userId => {
        db.unlinkedUsers.push(String(userId))
        db.removedUsers.push(String(userId))
      },
      importProject: async (userId, opts) => {
        if (db.importError) throw db.importError
        db.importedProjects.push({ userId, opts })
        return { projectId: 'imported-proj-1' }
      },
      continueAfterManualMerge: async projectId => ({ status: 'continued', projectId }),
      createRepoAndLink: async (userId, projectId, opts) => {
        db.createdRepos.push({ userId, projectId, opts })
        return { repoUrl: `https://github.com/${opts.owner}/${opts.name}` }
      },
      markProjectModified: async projectId => {
        db.markedModified.push(String(projectId))
      },
      onUserRemoved: async userId => {
        db.removedUsers.push(String(userId))
      },
      onProjectInactive: async projectId => {
        db.inactiveProjects.push(String(projectId))
      },
      removeProjectLink: async projectId => {
        db.expiredProjects.push(String(projectId))
      },
    },
  },
  __esModule: true,
})

// Stands in for the Redis-backed limiter; a rejected consume is a 429.
const rateLimitState = { reject: false, created: [] }
const rateLimiterMock = () => ({
  RateLimiter: class {
    constructor(name, opts) {
      this.name = name
      this.opts = opts
      rateLimitState.created.push(this)
    }
    async consume() {
      if (rateLimitState.reject) throw { msBeforeNext: 1000 }
    }
  },
  __esModule: true,
})

// Runs the middleware in front of a route, then the route handler.
async function runChain(handlers, req, res) {
  for (const handler of handlers.slice(0, -1)) {
    let advanced = false
    await new Promise(resolve => {
      handler(req, res, () => {
        advanced = true
        resolve()
      })
      setTimeout(resolve, 10)
    })
    if (!advanced) return
  }
  return handlers[handlers.length - 1](req, res)
}

function mockAll(customSettings = settingsMock) {
  vi.doMock('../../../../../app/src/infrastructure/RateLimiter.mjs', rateLimiterMock)
  vi.doMock('@overleaf/logger', loggerMock)
  vi.doMock('@overleaf/settings', customSettings)
  vi.doMock('../../../app/src/GitHubCredentialsManager.mjs', credsMock)
  vi.doMock('../../../app/src/GitHubApiManager.mjs', apiMock)
  vi.doMock('../../../app/src/GitHubSyncManager.mjs', syncManagerMock)
  vi.doMock('../../../app/src/models/GithubSyncModels.mjs', modelsMock)
  vi.doMock('../../../../../app/src/models/User.mjs', userMock)
  vi.doMock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', auditMock)
  vi.doMock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', authControllerMock)
  vi.doMock('../../../../../app/src/Features/Authorization/AuthorizationManager.mjs', authManagerMock)
}

mockAll()

describe('GitHub sign-in', function () {
  let routes
  let fetchMock

  async function load(settings) {
    vi.resetModules()
    mockAll(settings)
    const { default: router } = await import('../../../app/src/GitHubOAuthRouter.mjs')
    routes = {}
    const webRouter = { get: (path, ...handlers) => { routes[path] = handlers.at(-1) }, post: () => {} }
    router.apply(webRouter)
    router.applyNonCsrfRouter(webRouter)
  }

  function request(session = {}) {
    return {
      user: { _id: 'user1' }, ip: '1.2.3.4', session, query: {},
      i18n: { translate: (key, { provider }) => `${key} ${provider}` },
    }
  }

  async function start(req) {
    let location
    await routes['/auth/github/oauth'](req, { redirect: url => { location = url } })
    return new URL(location)
  }

  // Starts the sign-in, then comes back with the state GitHub was given
  async function signIn(tokens, change = () => {}) {
    const req = request()
    const url = await start(req)
    req.query = { code: 'code1', state: url.searchParams.get('state') }
    change(req)
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => tokens })
    let location
    await routes['/auth/github/callback'](req, { redirect: to => { location = to } })
    return { req, location }
  }

  beforeEach(async function () {
    db.users.clear()
    db.audit = []
    db.lastUserUpdate = null
    db.githubOwners = {}
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await load()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('goes to GitHub with state, PKCE S256 and the scopes', async function () {
    const url = await start(request())
    expect(url.origin + url.pathname).to.equal('https://github.com/login/oauth/authorize')
    expect(Object.fromEntries(url.searchParams)).to.deep.include({
      client_id: 'test-client-id',
      redirect_uri: 'https://overleaf.test/auth/github/callback',
      scope: 'repo user:email read:org',
      code_challenge_method: 'S256',
    })
    expect(url.searchParams.get('state')).to.have.length(32)
  })

  it('stores credentials, sets features.github, records tpi and audit log', async function () {
    const { req, location } = await signIn({ access_token: 'access-token-123' })
    expect(location).to.equal('/user/settings#project-sync')
    expect(fetchMock.mock.calls[0][1].headers.Accept).to.equal('application/json')
    expect(db.users.get('user1')).to.deep.include({
      githubUserId: 42,
      githubUsername: 'octocat',
      email: 'octo@example.com',
      accessToken: 'access-token-123',
      refreshToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
    })
    expect(db.lastUserUpdate.update.$set['features.github']).to.equal(true)
    expect(db.lastUserUpdate.update.$push.thirdPartyIdentifiers).to.deep.equal({
      providerId: 'github',
      externalUserId: '42',
    })
    expect(db.audit[0][1]).to.equal('link-github')
    expect(db.audit[0][4]).to.deep.equal({ providerId: 'github', githubUsername: 'octocat' })
    expect(req.session.projectSyncSuccessMessage).to.equal('git_sync_account_linked GitHub')
  })

  it('keeps the expiry of expiring tokens', async function () {
    await signIn({
      access_token: 'a', refresh_token: 'r', expires_in: 28800, refresh_token_expires_in: 15897600,
    })
    const saved = db.users.get('user1')
    expect(saved.refreshToken).to.equal('r')
    expect(saved.accessTokenExpiresAt - Date.now()).to.be.within(28790000, 28800000)
    expect(saved.refreshTokenExpiresAt - Date.now()).to.be.within(15897590000, 15897600000)
  })

  it('saves nothing when the GitHub account is linked to another user', async function () {
    db.githubOwners = { 42: 'user2' }
    const { location } = await signIn({ access_token: 'access-token-123' })
    expect(location).to.equal('/user/settings?github=error#project-sync')
    expect(db.users.has('user1')).to.equal(false)
    expect(db.lastUserUpdate).to.equal(null)
    expect(db.audit).to.deep.equal([])
  })

  it('lets a user link the same GitHub account again', async function () {
    db.githubOwners = { 42: 'user1' }
    await signIn({ access_token: 'access-token-456' })
    expect(db.users.get('user1').accessToken).to.equal('access-token-456')
  })

  it.each([
    ['a wrong state', req => { req.query.state = 'wrong' }],
    ['no code', req => { delete req.query.code }],
    ['another user', req => { req.user._id = 'user2' }],
  ])('refuses %s before asking GitHub for a token', async function (_, change) {
    const { location } = await signIn({ access_token: 'tok' }, change)
    expect(location).to.equal('/user/settings?github=error#project-sync')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends a refused code back to the settings, which show it', async function () {
    const { location } = await signIn({ error: 'bad_verification_code' })
    expect(location).to.equal('/user/settings?github=error#project-sync')
    expect(db.users.size).to.equal(0)
  })
})

describe('GitHubOAuthRouter routes', function () {
  let router

  beforeEach(async function () {
    vi.resetModules()
    db.users.clear()
    db.audit = []
    db.lastUserUpdate = null
    db.unlinkedUsers = []
    db.importedProjects = []
    db.importError = null
    mockAll()
    const mod = await import('../../../app/src/GitHubOAuthRouter.mjs')
    router = mod.default
  })

  it('applies routes to webRouter and nonCsrfRouter', function () {
    const routes = []
    const webRouter = {
      get: (path, ...handlers) => routes.push({ method: 'GET', path, handlers }),
      post: (path, ...handlers) => routes.push({ method: 'POST', path, handlers }),
    }
    router.apply(webRouter)
    router.applyNonCsrfRouter(webRouter)

    const paths = routes.map(r => `${r.method} ${r.path}`)
    expect(paths).to.include('GET /auth/github/oauth')
    expect(paths).to.include('GET /auth/github/status')
    expect(paths).to.include('GET /auth/github/repos')
    expect(paths).to.include('GET /auth/github/orgs')
    expect(paths).to.include('POST /auth/github/unlink')
    expect(paths).to.include('POST /auth/github/import')
    expect(paths).to.include('GET /auth/github/callback')
    expect(paths).to.include('GET /user/github/status')
  })

  it('repos returns repo list', async function () {
    db.users.set('user-1', { accessToken: 'tok' })
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers.at(-1) },
      post: (path, auth, handler) => { routes[path] = handler },
    }
    router.apply(webRouter)

    const req = { user: { _id: 'user-1' } }
    let jsonResult
    const res = { json: data => { jsonResult = data } }

    await routes['/auth/github/repos'](req, res)
    expect(jsonResult).to.deep.equal({
      repos: [{ id: 1, name: 'repo-1' }],
      hasMore: false,
      nextPage: null,
    })
  })

  it('orgs returns org list', async function () {
    db.users.set('user-1', { accessToken: 'tok' })
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers.at(-1) },
      post: (path, auth, handler) => { routes[path] = handler },
    }
    router.apply(webRouter)

    const req = { user: { _id: 'user-1' } }
    let jsonResult
    const res = { json: data => { jsonResult = data } }

    await routes['/user/github/orgs'](req, res)
    expect(jsonResult.orgs).to.deep.equal([{ id: 1, login: 'org-1' }])
    expect(jsonResult).to.have.property('username')
  })

  it('unlink unlinks all projects, updates user, adds audit entry', async function () {
    const routes = {}
    const webRouter = {
      get: (path, auth, handler) => { routes[path] = handler },
      post: (path, auth, handler) => { routes[path] = handler },
    }
    router.apply(webRouter)

    const req = { user: { _id: 'user-1' }, ip: '1.2.3.4' }
    let jsonResult
    const res = { json: data => { jsonResult = data } }

    await routes['/user/github/unlink'](req, res)
    expect(jsonResult).to.deep.equal({ ok: true })
    expect(db.unlinkedUsers).to.include('user-1')
    expect(db.lastUserUpdate.update.$set['features.github']).to.equal(false)
    expect(db.lastUserUpdate.update.$pull.thirdPartyIdentifiers).to.deep.equal({
      providerId: 'github',
    })
    expect(db.audit[0][1]).to.equal('unlink-github')
  })

  it('importProject validates repoOwner/repoName and imports', async function () {
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers },
      post: (path, ...handlers) => { routes[path] = handlers },
    }
    router.apply(webRouter)

    const req = {
      user: { _id: 'user-1' },
      body: { repoOwner: 'octo', repoName: 'test', branch: 'main', projectName: 'My Proj' },
    }
    let jsonResult
    const res = { json: data => { jsonResult = data }, status: () => res }

    await runChain(routes['/user/github/import'], req, res)
    expect(jsonResult).to.deep.equal({ projectId: 'imported-proj-1' })
    expect(db.importedProjects[0].opts).to.deep.equal({
      repoOwner: 'octo',
      repoName: 'test',
      branch: 'main',
      projectName: 'My Proj',
    })
  })

  it('includes retryAt in import rate limit errors', async function () {
    const routes = {}
    router.apply({ get: (path, ...handlers) => { routes[path] = handlers }, post: (path, ...handlers) => { routes[path] = handlers } })
    db.importError = Object.assign(new Error('try later'), { code: 'rate_limited', status: 429, retryAt: '2026-01-01T00:00:00Z' })
    let status, body
    const res = { status: value => { status = value; return res }, json: value => { body = value } }
    await runChain(routes['/user/github/import'], { user: { _id: 'user-1' }, body: { repoOwner: 'octo', repoName: 'paper' } }, res)
    expect(status).to.equal(429)
    expect(body).to.deep.equal({ code: 'rate_limited', message: 'try later', retryAt: db.importError.retryAt })
  })

  it('importProject returns 400 when parameters missing', async function () {
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers },
      post: (path, ...handlers) => { routes[path] = handlers },
    }
    router.apply(webRouter)

    const req = { user: { _id: 'user-1' }, body: {} }
    let statusSet, jsonResult
    const res = {
      status: s => {
        statusSet = s
        return { json: data => { jsonResult = data } }
      },
    }

    await runChain(routes['/user/github/import'], req, res)
    expect(statusSet).to.equal(400)
    expect(jsonResult.code).to.equal('invalidParameters')
  })

  it('rate limits project import per user with a 429 before importing', async function () {
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers },
      post: (path, ...handlers) => { routes[path] = handlers },
    }
    router.apply(webRouter)
    expect(rateLimitState.created.map(l => l.name)).to.include('github-sync-import')

    rateLimitState.reject = true
    try {
      const req = { user: { _id: 'user-1' }, body: { repoOwner: 'octo', repoName: 'test' } }
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this },
        write() {},
        end() {},
        json() {},
      }
      await runChain(routes['/user/github/import'], req, res)
      expect(res.statusCode).to.equal(429)
      expect(db.importedProjects).to.have.lengthOf(0)
    } finally {
      rateLimitState.reject = false
    }
  })
})

describe('GitHubSyncRouter routes', function () {
  let router

  beforeEach(async function () {
    vi.resetModules()
    db.projectStates.clear()
    db.unlinkedProjects = []
    db.createdRepos = []
    db.canReadProject = true
    db.syncBusy = false
    mockAll()
    const mod = await import('../../../app/src/GitHubSyncRouter.mjs')
    router = mod.default
  })

  it('status returns project sync status if user can read project', async function () {
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
      post: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
    }
    router.apply(webRouter)

    const req = { user: { _id: 'user-1' }, params: { projectId: 'proj-1' } }
    let jsonResult
    const res = { json: data => { jsonResult = data } }

    await routes['/project/:projectId/github/status'](req, res)
    expect(jsonResult).to.deep.equal({ status: 'synced', projectId: 'proj-1' })
  })

  it('status returns 403 when user cannot read project', async function () {
    db.canReadProject = false
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
      post: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
    }
    router.apply(webRouter)

    const req = { user: { _id: 'user-1' }, params: { projectId: 'proj-1' } }
    let statusSet, jsonResult
    const res = {
      status: s => {
        statusSet = s
        return { json: data => { jsonResult = data } }
      },
    }

    await routes['/project/:projectId/github/status'](req, res)
    expect(statusSet).to.equal(403)
    expect(jsonResult.code).to.equal('forbidden')
  })

  it('sync returns 404 notLinked when project is not linked', async function () {
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
      post: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
    }
    router.apply(webRouter)

    const req = { user: { _id: 'user-1' }, params: { projectId: 'proj-1' } }
    let statusSet, jsonResult
    const res = {
      status: s => {
        statusSet = s
        return { json: data => { jsonResult = data } }
      },
    }

    await routes['/project/:projectId/github/sync'](req, res)
    expect(statusSet).to.equal(404)
    expect(jsonResult.code).to.equal('notLinked')
  })

  it('sync returns 403 when user is not the linked owner', async function () {
    db.projectStates.set('proj-1', { user_id: 'other-user' })
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
      post: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
    }
    router.apply(webRouter)

    const req = { user: { _id: 'user-1' }, params: { projectId: 'proj-1' } }
    let statusSet, jsonResult
    const res = {
      status: s => {
        statusSet = s
        return { json: data => { jsonResult = data } }
      },
    }

    await routes['/project/:projectId/github/sync'](req, res)
    expect(statusSet).to.equal(403)
    expect(jsonResult.code).to.equal('only_project_owner_can_link_github')
  })

  it('sync returns 409 when sync is busy', async function () {
    db.projectStates.set('proj-1', { user_id: 'user-1' })
    db.syncBusy = true
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
      post: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
    }
    router.apply(webRouter)

    const req = { user: { _id: 'user-1' }, params: { projectId: 'proj-1' } }
    let statusSet, jsonResult
    const res = {
      status: s => {
        statusSet = s
        return { json: data => { jsonResult = data } }
      },
    }

    await routes['/project/:projectId/github/sync'](req, res)
    expect(statusSet).to.equal(409)
    expect(jsonResult.code).to.equal('busy')
  })

  it('sync passes the commit message on for the linked owner', async function () {
    db.projectStates.set('proj-1', { user_id: 'user-1' })
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
      post: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
    }
    router.apply(webRouter)

    const req = {
      user: { _id: 'user-1' },
      params: { projectId: 'proj-1' },
      body: { message: 'commit msg' },
    }
    let jsonResult
    const res = { json: data => { jsonResult = data } }

    await routes['/project/:projectId/github/sync'](req, res)
    expect(jsonResult).to.deep.equal({
      status: 'synced',
      projectId: 'proj-1',
      message: 'commit msg',
    })
  })

  it('unlink removes link for linked owner', async function () {
    db.projectStates.set('proj-1', { user_id: 'user-1' })
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
      post: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
    }
    router.apply(webRouter)

    const req = { user: { _id: 'user-1' }, params: { projectId: 'proj-1' } }
    let jsonResult
    const res = { json: data => { jsonResult = data } }

    await routes['/project/:projectId/github/unlink'](req, res)
    expect(jsonResult).to.deep.equal({ ok: true })
    expect(db.unlinkedProjects).to.include('proj-1')
  })

  it('createRepo validates name and checks alreadyLinked', async function () {
    const routes = {}
    const webRouter = {
      get: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
      post: (path, ...handlers) => { routes[path] = handlers[handlers.length - 1] },
    }
    router.apply(webRouter)

    const reqMissingName = {
      user: { _id: 'user-1' },
      params: { projectId: 'proj-1' },
      body: {},
    }
    let statusSet, jsonResult
    const res = {
      status: s => {
        statusSet = s
        return { json: data => { jsonResult = data } }
      },
      json: data => { jsonResult = data },
    }

    await routes['/project/:projectId/github/create-repo'](reqMissingName, res)
    expect(statusSet).to.equal(400)
    expect(jsonResult.code).to.equal('invalidParameters')

    db.projectStates.set('proj-1', { user_id: 'user-1' })
    const reqAlreadyLinked = {
      user: { _id: 'user-1' },
      params: { projectId: 'proj-1' },
      body: { name: 'new-repo' },
    }
    await routes['/project/:projectId/github/create-repo'](reqAlreadyLinked, res)
    expect(statusSet).to.equal(409)
    expect(jsonResult.code).to.equal('alreadyLinked')
  })
})

describe('index.mjs hooks and router wiring', function () {
  beforeEach(function () {
    vi.resetModules()
    db.markedModified = []
    db.removedUsers = []
    db.inactiveProjects = []
    db.expiredProjects = []
    mockAll()
  })

  it('wires hooks.promises and passportSetup correctly', async function () {
    const { default: module } = await import('../../../index.mjs')
    const mockPassport = { use: vi.fn() }
    let setupCalled = false
    await module.hooks.passportSetup(mockPassport, err => {
      expect(err).toBeUndefined()
      setupCalled = true
    })
    expect(setupCalled).to.equal(true)

    await module.hooks.promises.projectModified({ projectId: 'p1' })
    expect(db.markedModified).to.include('p1')

    await module.hooks.promises.removeGithub('u1')
    await module.hooks.promises.deleteUser('u2')
    await module.hooks.promises.expireDeletedUser('u3')
    expect(db.removedUsers).to.deep.equal(['u1', 'u2', 'u3'])

    await module.hooks.promises.deactivateProject('p2')
    await module.hooks.promises.projectExpired('p3')
    expect(db.inactiveProjects).to.deep.equal(['p2'])
    expect(db.expiredProjects).to.deep.equal(['p3'])
  })
})
