import AuthorizationMiddleware from '../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import AdminUserIntegrationsController from './AdminUserIntegrationsController.mjs'

export default {
  apply(webRouter, { rateLimit } = {}) {
    webRouter.get(
      '/admin/users/api/users/:userId/integrations',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserIntegrationsController.getIntegrations
    )

    webRouter.post(
      '/admin/users/api/users/:userId/integrations/google-drive/unlink',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserIntegrationsController.unlinkGoogleDrive
    )

    webRouter.post(
      '/admin/users/api/users/:userId/integrations/:provider/unlink',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserIntegrationsController.unlinkProvider
    )

    webRouter.post(
      '/admin/users/api/users/batch-transfer-projects',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserIntegrationsController.batchTransferProjects
    )
  },
}
