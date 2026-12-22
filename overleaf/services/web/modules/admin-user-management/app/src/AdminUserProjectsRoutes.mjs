import AuthorizationMiddleware from '../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import AdminUserProjectsController from './AdminUserProjectsController.mjs'

export default {
  apply(webRouter, { rateLimit }) {
    const admin = AuthorizationMiddleware.ensureUserIsSiteAdmin

    webRouter.post(
      '/admin/users/api/users/:userId/projects/:projectId/transfer',
      rateLimit,
      admin,
      AdminUserProjectsController.transferProject
    )
    webRouter.post(
      '/admin/users/api/users/:userId/projects/batch-transfer',
      rateLimit,
      admin,
      AdminUserProjectsController.batchTransferProjects
    )
    webRouter.post(
      '/admin/users/api/users/:userId/projects/:projectId/delete',
      rateLimit,
      admin,
      AdminUserProjectsController.deleteProject
    )
    webRouter.post(
      '/admin/users/api/users/:userId/projects/:projectId/restore',
      rateLimit,
      admin,
      AdminUserProjectsController.restoreProject
    )
    webRouter.post(
      '/admin/users/api/users/:userId/projects/:projectId/purge',
      rateLimit,
      admin,
      AdminUserProjectsController.purgeProject
    )
    webRouter.post(
      '/admin/users/api/users/:userId/projects/:projectId/tex-live',
      rateLimit,
      admin,
      AdminUserProjectsController.setTexLiveImage
    )
    webRouter.post(
      '/admin/users/api/users/:userId/projects/batch-delete',
      rateLimit,
      admin,
      AdminUserProjectsController.batchDeleteProjects
    )
    webRouter.post(
      '/admin/users/api/users/:userId/projects/batch-restore',
      rateLimit,
      admin,
      AdminUserProjectsController.batchRestoreProjects
    )
    webRouter.post(
      '/admin/users/api/users/:userId/projects/batch-purge',
      rateLimit,
      admin,
      AdminUserProjectsController.batchPurgeProjects
    )
  },
}
