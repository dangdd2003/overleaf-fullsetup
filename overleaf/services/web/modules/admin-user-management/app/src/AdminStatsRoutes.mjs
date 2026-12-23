import AuthorizationMiddleware from '../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import AdminStatsController from './AdminStatsController.mjs'

export default {
  apply(webRouter, { rateLimit }) {
    webRouter.get(
      '/admin/users/api/stats',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminStatsController.getStats
    )
    webRouter.get(
      '/admin/users/api/stats/live',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminStatsController.getLiveStats
    )
    webRouter.get(
      '/admin/users/api/stats/:section/table/:part',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminStatsController.getStatsTable
    )
    webRouter.post(
      '/admin/users/api/stats/:section/refresh',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminStatsController.refreshStats
    )
  },
}
