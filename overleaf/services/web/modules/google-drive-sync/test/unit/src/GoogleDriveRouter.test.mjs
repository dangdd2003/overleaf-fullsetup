import { describe, it, expect, vi } from 'vitest'

const Settings = {
  security: { sessionSecret: 'secret' },
  siteUrl: 'https://example.com',
  googleDrive: { clientId: 'id', clientSecret: 'secret' },
}
const hasGoogleDriveAccess = vi.fn()

vi.mock('@overleaf/settings', () => ({ default: Settings }))
vi.mock('@overleaf/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('@overleaf/access-token-encryptor', () => ({ default: class {} }))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({ db: {} }))
vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({
  default: { requireLogin: () => vi.fn() },
}))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: () => '60d5ecb8b392d40015b6d5a1' },
}))
vi.mock('../../../app/src/GoogleDriveAccess.mjs', () => ({
  hasGoogleDriveAccess,
  getGoogleDriveAdminOverride: async () => null,
}))
vi.mock('../../../app/src/GoogleDriveWatchManager.mjs', () => ({ default: {} }))
vi.mock('../../../app/src/GoogleDriveProjects.mjs', () => ({ projects: {} }))

const { default: GoogleDriveRouter } = await import('../../../app/src/GoogleDriveRouter.mjs')

// Uses the real controllers and OAuth manager, so a missing export shows here
describe('GoogleDriveRouter', function () {
  const routes = {}
  const add = (path, ...handlers) => {
    routes[path] = handlers.at(-1)
  }
  GoogleDriveRouter.apply({ get: add, post: add }, null, { post: add })
  const response = () => ({ redirect: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() })

  it('has a handler for every route', function () {
    for (const handler of Object.values(routes)) expect(handler).toBeTypeOf('function')
    expect(routes).toHaveProperty(['/google-drive/webhook'])
  })

  it('sends an allowed user to the Google sign-in page', async function () {
    hasGoogleDriveAccess.mockResolvedValue(true)
    const res = response()
    await routes['/auth/google-drive/oauth']({ session: {} }, res)
    expect(res.redirect).toHaveBeenCalledWith(expect.stringContaining('https://accounts.google.com/'))
  })

  it('refuses a user without access', async function () {
    hasGoogleDriveAccess.mockResolvedValue(false)
    const res = response()
    await routes['/auth/google-drive/oauth']({ session: {} }, res)
    expect(res.status).toHaveBeenCalledWith(403)
  })

  it('returns a cancelled sign-in to the integration section of the settings', async function () {
    hasGoogleDriveAccess.mockResolvedValue(true)
    const session = {}
    await routes['/auth/google-drive/oauth']({ session }, response())
    const res = response()
    await routes['/oauth/google-drive/callback'](
      { session, query: { state: Object.values(session)[0], error: 'access_denied' } },
      res
    )
    expect(res.redirect).toHaveBeenCalledWith(
      '/user/settings?google-drive=denied#project-sync'
    )
  })
})
