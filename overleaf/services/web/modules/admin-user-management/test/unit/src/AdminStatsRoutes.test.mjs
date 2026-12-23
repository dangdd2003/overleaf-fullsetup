import { expect, it, vi } from 'vitest'
import AdminStatsRoutes from '../../../app/src/AdminStatsRoutes.mjs'

vi.mock(
  '../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs',
  () => ({ default: { ensureUserIsSiteAdmin: 'ADMIN' } })
)
vi.mock('../../../app/src/AdminStatsController.mjs', () => ({
  default: {
    getStats: 'getStats',
    getLiveStats: 'getLiveStats',
    refreshStats: 'refreshStats',
    getStatsTable: 'getStatsTable',
  },
}))

it('lets only site admins read and refresh the statistics', () => {
  const get = vi.fn()
  const post = vi.fn()
  AdminStatsRoutes.apply({ get, post }, { rateLimit: 'RATE' })
  expect(get.mock.calls).toEqual([
    ['/admin/users/api/stats', 'ADMIN', 'getStats'],
    ['/admin/users/api/stats/live', 'ADMIN', 'getLiveStats'],
    ['/admin/users/api/stats/:section/table/:part', 'ADMIN', 'getStatsTable'],
  ])
  expect(post.mock.calls).toEqual([
    ['/admin/users/api/stats/:section/refresh', 'RATE', 'ADMIN', 'refreshStats'],
  ])
})
