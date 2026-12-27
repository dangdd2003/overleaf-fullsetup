import { beforeEach, describe, expect, it, vi } from 'vitest'

const settings = vi.hoisted(() => ({ aiAssist: { enabled: true } }))
const mw = vi.hoisted(() => ({
  admin: vi.fn(),
  rateLimit: vi.fn(),
  requireLogin: vi.fn(),
}))

vi.mock('@overleaf/settings', () => ({ default: settings }))
vi.mock('@overleaf/logger', () => ({ default: { debug: vi.fn(), info: vi.fn() } }))
vi.mock('../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs', () => ({
  default: { ensureUserIsSiteAdmin: mw.admin },
}))
vi.mock('../../../../../app/src/Features/Security/RateLimiterMiddleware.mjs', () => ({
  default: { rateLimit: () => mw.rateLimit },
}))
vi.mock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({
  RateLimiter: class {},
}))
vi.mock('../../../../../app/src/infrastructure/Features.mjs', () => ({
  default: { hasFeature: () => true },
}))
vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({
  default: { requireLogin: () => mw.requireLogin },
}))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: session => session.userId },
}))
vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: { promises: { addEntry: vi.fn(async () => {}) } },
}))
vi.mock('../../../../ai-assist/app/src/AiAssistCredits.mjs', () => ({
  getCredits: vi.fn(),
  getCreditHistory: vi.fn(),
}))
vi.mock('../../../../ai-assist/app/src/AiAssistGlobalProviderController.mjs', () => ({
  default: { adjustCredits: vi.fn() },
}))
vi.mock('../../../app/src/AdminUserManagementController.mjs', () => ({ default: {} }))
vi.mock('../../../../../app/src/Features/Captcha/CaptchaMiddleware.mjs', () => ({
  default: { validateCaptcha: vi.fn(() => (req, res, next) => next()) },
}))
vi.mock('../../../../../app/src/Features/User/UserEmailsController.mjs', () => ({ default: {} }))
vi.mock('../../../app/src/AdminUserAccountRoutes.mjs', () => ({ default: { apply: vi.fn() } }))
vi.mock('../../../app/src/AdminUserCredentialsRoutes.mjs', () => ({ default: { apply: vi.fn() } }))
vi.mock('../../../app/src/AdminUserIntegrationsRoutes.mjs', () => ({ default: { apply: vi.fn() } }))
vi.mock('../../../app/src/AdminUserProjectsRoutes.mjs', () => ({ default: { apply: vi.fn() } }))
vi.mock('../../../app/src/AdminStatsRoutes.mjs', () => ({ default: { apply: vi.fn() } }))
vi.mock('../../../app/src/AdminUserGuards.mjs', () => ({ isObjectIdString: () => true }))

import Router from '../../../app/src/AdminUserManagementRouter.mjs'

function fakeRouter() {
  const routes = []
  const record = method => (path, ...handlers) => routes.push({ method, path, handlers })
  return {
    routes,
    use: vi.fn(),
    param: vi.fn(),
    get: record('get'),
    post: record('post'),
  }
}

const AI_PATHS = [
  ['get', '/admin/users/api/users/:userId/ai'],
  ['get', '/admin/users/api/users/:userId/ai/history'],
  ['post', '/admin/users/api/users/:userId/ai/adjust'],
]

describe('AI credit routes', () => {
  beforeEach(() => {
    settings.aiAssist = { enabled: true }
  })

  it('guards every AI route with the site admin check', () => {
    const webRouter = fakeRouter()
    Router.apply(webRouter)
    for (const [method, path] of AI_PATHS) {
      const route = webRouter.routes.find(r => r.method === method && r.path === path)
      expect(route, `${method} ${path}`).toBeDefined()
      expect(route.handlers).toContain(mw.admin)
    }
  })

  it('rate limits the adjust route only, as the other admin mutations', () => {
    const webRouter = fakeRouter()
    Router.apply(webRouter)
    const adjust = webRouter.routes.find(r => r.path === '/admin/users/api/users/:userId/ai/adjust')
    expect(adjust.handlers).toContain(mw.rateLimit)
    const reads = webRouter.routes.filter(r => r.method === 'get' && r.path.includes('/ai'))
    for (const route of reads) expect(route.handlers).not.toContain(mw.rateLimit)
  })

  it('registers no AI routes when AI assist is disabled', () => {
    settings.aiAssist = { enabled: false }
    const webRouter = fakeRouter()
    Router.apply(webRouter)
    expect(webRouter.routes.filter(r => r.path.includes('/ai'))).toEqual([])
  })
})
