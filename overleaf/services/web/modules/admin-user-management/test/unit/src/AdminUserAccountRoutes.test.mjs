import { describe, it, expect, vi } from 'vitest'
import AuthorizationMiddleware from '../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import AdminUserAccountRoutes from '../../../app/src/AdminUserAccountRoutes.mjs'

vi.mock('../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs', () => ({
  default: { ensureUserIsSiteAdmin: vi.fn() },
}))

vi.mock('../../../app/src/AdminUserAccountController.mjs', () => ({
  default: {
    setUserSuspended: vi.fn(),
    batchSetSuspended: vi.fn(),
    batchSetAdminStatus: vi.fn(),
  },
}))

describe('AdminUserAccountRoutes', () => {
  it('registers the POST routes behind the rate limit and the site-admin check', () => {
    const webRouter = { post: vi.fn() }
    const rateLimit = vi.fn()

    AdminUserAccountRoutes.apply(webRouter, { rateLimit })

    const paths = webRouter.post.mock.calls.map(call => call[0])
    expect(paths).toEqual([
      '/admin/users/api/users/:userId/suspend',
      '/admin/users/api/users/batch-suspend',
      '/admin/users/api/users/batch-admin',
    ])
    for (const [, ...handlers] of webRouter.post.mock.calls) {
      expect(handlers[0]).toBe(rateLimit)
      expect(handlers[1]).toBe(AuthorizationMiddleware.ensureUserIsSiteAdmin)
    }
  })
})
