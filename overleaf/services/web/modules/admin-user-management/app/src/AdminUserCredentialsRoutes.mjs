import AuthorizationMiddleware from '../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import AdminUserCredentialsController from './AdminUserCredentialsController.mjs'
import { installAdminFeaturesOnRefresh } from './AdminUserFeatures.mjs'

export default {
  apply(webRouter, { rateLimit } = {}) {
    installAdminFeaturesOnRefresh()

    webRouter.post(
      '/admin/users/api/users/:userId/features',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserCredentialsController.setFeatures
    )

    webRouter.post(
      '/admin/users/api/users/:userId/password',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserCredentialsController.setPassword
    )

    webRouter.post(
      '/admin/users/api/users/:userId/send-activation',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserCredentialsController.sendActivation
    )

    webRouter.post(
      '/admin/users/api/users/:userId/activation-link',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserCredentialsController.getActivationLink
    )

    webRouter.post(
      '/admin/users/api/users/:userId/send-password-reset',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserCredentialsController.sendPasswordReset
    )

    webRouter.post(
      '/admin/users/api/users/batch-send-activation',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserCredentialsController.batchSendActivation
    )
  },
}
