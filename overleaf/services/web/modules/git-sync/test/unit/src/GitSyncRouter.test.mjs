import { describe, it, expect, vi } from 'vitest'

vi.mock('@overleaf/logger', () => ({
  default: { info() {}, warn() {}, error() {}, debug() {} },
}))
vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({
  default: { requireLogin: () => (req, res, next) => next() },
}))
vi.mock('../../../../../app/src/Features/Authorization/AuthorizationManager.mjs', () => ({
  default: { promises: { canUserReadProject: async () => true, canUserWriteProjectContent: async () => true } },
}))
vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: { promises: { addEntry: async () => {} } },
}))
vi.mock('../../../../../app/src/Features/Security/RateLimiterMiddleware.mjs', () => ({
  default: { rateLimit: () => (req, res, next) => next() },
}))
vi.mock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({
  RateLimiter: class {},
}))

const turnedOff = vi.hoisted(() => ({ value: false, asked: 0 }))
vi.mock('../../../../admin-user-management/app/src/AdminUserFeatures.mjs', () => ({
  isTurnedOff: async (userId, key) => {
    turnedOff.asked++
    return key === 'forgeSync' && turnedOff.value
  },
}))

const { createGitSyncRouter, createGitAccountRouter, sendSyncError } = await import(
  '../../../app/src/GitSyncRouter.mjs'
)

const provider = {
  id: 'forge',
  label: 'Forge',
  routeBase: '/project/:projectId/forge',
  routePrefixes: ['/auth/forge'],
  rateLimitPrefix: 'forge-sync',
  codes: { ownerOnlyLink: 'owner_only' },
  credentials: {
    getCredentials: async () => {
      throw new Error('mongo unavailable')
    },
  },
}

function routesOf(router) {
  const routes = {}
  const add = (path, ...handlers) => {
    routes[path] = handlers.at(-1)
  }
  router.apply({ get: add, post: add })
  return routes
}

// Express 4 ignores a rejected promise; the error must reach next()
describe('git sync routers', function () {
  it.each([
    [500, 500],
    [502, 503],
    [504, 503],
    [429, 429],
  ])('answers a provider status %i with %i and keeps the code', function (status, sent) {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
    sendSyncError(res, { code: 'forge_api_error', message: 'failed', status })
    expect(res.status).toHaveBeenCalledWith(sent)
    expect(res.json).toHaveBeenCalledWith({ code: 'forge_api_error', message: 'failed' })
  })

  it('passes a failing account lookup to next instead of hanging', async function () {
    const routes = routesOf(createGitAccountRouter(provider, { promises: {} }))
    const next = vi.fn()
    await routes['/auth/forge/status']({ user: { _id: 'u1' } }, {}, next)
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'mongo unavailable' }))
  })

  it('reports when an admin turned the integration off for the account', async function () {
    const routes = routesOf(
      createGitAccountRouter(
        {
          ...provider,
          usernameOf: () => null,
          credentials: { getCredentials: async () => null, hasAccess: async () => false },
        },
        { promises: {} }
      )
    )
    const res = { json: vi.fn() }
    await routes['/auth/forge/status']({ user: { _id: 'u1' } }, res, vi.fn())
    expect(res.json).toHaveBeenLastCalledWith({ linked: false, username: null })
    turnedOff.value = true
    await routes['/auth/forge/status']({ user: { _id: 'u1' } }, res, vi.fn())
    expect(res.json).toHaveBeenLastCalledWith({
      linked: false, username: null, turnedOff: true,
    })
  })

  it.each([
    [false, { oauthUnavailable: true }],
    [true, {}],
  ])('reports an OAuth sign-in set up as %s', async function (configured, extra) {
    const routes = routesOf(
      createGitAccountRouter(
        {
          ...provider,
          usernameOf: () => null,
          oauthConfigured: () => configured,
          credentials: { getCredentials: async () => null, hasAccess: async () => true },
        },
        { promises: {} }
      )
    )
    const res = { json: vi.fn() }
    await routes['/auth/forge/status']({ user: { _id: 'u1' } }, res, vi.fn())
    expect(res.json).toHaveBeenLastCalledWith({ linked: false, username: null, ...extra })
  })

  it('reports the address of an own server, not of the cloud', async function () {
    let serverUrl
    const routes = routesOf(
      createGitAccountRouter(
        {
          ...provider,
          cloudUrl: 'https://forge.example',
          usernameOf: () => 'octo',
          credentials: { getCredentials: async () => ({ serverUrl }), hasAccess: async () => true },
        },
        { promises: {} }
      )
    )
    const res = { json: vi.fn() }
    serverUrl = 'https://forge.example'
    await routes['/auth/forge/status']({ user: { _id: 'u1' } }, res, vi.fn())
    expect(res.json).toHaveBeenLastCalledWith({ linked: true, username: 'octo' })
    serverUrl = 'https://git.example.org'
    await routes['/auth/forge/status']({ user: { _id: 'u1' } }, res, vi.fn())
    expect(res.json).toHaveBeenLastCalledWith({ linked: true, username: 'octo', serverUrl })
  })

  it('asks for the admin switch only for an account without access', async function () {
    turnedOff.asked = 0
    const routes = routesOf(
      createGitAccountRouter(
        {
          ...provider,
          usernameOf: () => 'octo',
          credentials: { getCredentials: async () => ({}), hasAccess: async () => true },
        },
        { promises: {} }
      )
    )
    const res = { json: vi.fn() }
    await routes['/auth/forge/status']({ user: { _id: 'u1' } }, res, vi.fn())
    expect(res.json).toHaveBeenLastCalledWith({ linked: true, username: 'octo' })
    expect(turnedOff.asked).toBe(0)
  })

  it('remembers a token refused while creating a repository', async function () {
    const markReconnectRequired = vi.fn(async () => {})
    const manager = {
      promises: {
        getState: async () => null,
        createRepoAndLink: async () => {
          throw Object.assign(new Error('refused'), { code: 'reconnect_required', status: 401 })
        },
      },
    }
    const routes = routesOf(
      createGitSyncRouter({ ...provider, credentials: { markReconnectRequired } }, manager)
    )
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
    await routes['/project/:projectId/forge/create-repo'](
      { user: { _id: 'u1' }, params: { projectId: 'p1' }, body: { name: 'paper' } },
      res,
      vi.fn()
    )
    expect(markReconnectRequired).toHaveBeenCalledWith('u1')
    expect(res.status).toHaveBeenCalledWith(401)
  })

  it('passes a failing project status to next instead of hanging', async function () {
    const manager = {
      promises: {
        getStatus: async () => {
          throw new Error('mongo unavailable')
        },
      },
    }
    const routes = routesOf(createGitSyncRouter(provider, manager))
    const next = vi.fn()
    await routes['/project/:projectId/forge/status'](
      { user: { _id: 'u1' }, params: { projectId: 'p1' } },
      {},
      next
    )
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'mongo unavailable' }))
  })
})
