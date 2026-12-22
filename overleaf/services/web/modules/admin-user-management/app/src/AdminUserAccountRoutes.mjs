import AuthorizationMiddleware from '../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import AdminUserAccountController from './AdminUserAccountController.mjs'

export default {
  apply(webRouter, { rateLimit } = {}) {
    webRouter.post(
      '/admin/users/api/users/:userId/suspend',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserAccountController.setUserSuspended
    )

    webRouter.post(
      '/admin/users/api/users/batch-suspend',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserAccountController.batchSetSuspended
    )

    webRouter.post(
      '/admin/users/api/users/batch-admin',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserAccountController.batchSetAdminStatus
    )
  },
}
