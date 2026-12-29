import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import AuthorizationMiddleware from '../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import Features from '../../../../app/src/infrastructure/Features.mjs'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import CaptchaMiddleware from '../../../../app/src/Features/Captcha/CaptchaMiddleware.mjs'
import UserEmailsController from '../../../../app/src/Features/User/UserEmailsController.mjs'
import AdminUserManagementController from './AdminUserManagementController.mjs'
import AdminUserAiController from './AdminUserAiController.mjs'
import AdminUserAccountRoutes from './AdminUserAccountRoutes.mjs'
import AdminUserCredentialsRoutes from './AdminUserCredentialsRoutes.mjs'
import AdminUserIntegrationsRoutes from './AdminUserIntegrationsRoutes.mjs'
import AdminUserProjectsRoutes from './AdminUserProjectsRoutes.mjs'
import AdminStatsRoutes from './AdminStatsRoutes.mjs'
import { isObjectIdString, isSameUser } from './AdminUserGuards.mjs'

// Self-service secondary email code flow (per user, hard-coded)
const SECONDARY_EMAIL_SEND_RATE_LIMIT = { points: 5, duration: 10 * 60 }
const SECONDARY_EMAIL_CONFIRM_RATE_LIMIT = { points: 10, duration: 60 }

// With LDAP or SAML the user could not log in with the new primary email
function refuseWithExternalLogin(req, res, next) {
  if (!Features.externalAuthenticationSystemUsed()) return next()
  res.status(403).json({
    message: { text: req.i18n.translate('primary_email_external_login') },
  })
}

// The same on the admin route: an admin must not lose their own login
function refuseOwnWithExternalLogin(req, res, next) {
  if (
    !Features.externalAuthenticationSystemUsed() ||
    !isSameUser(
      SessionManager.getLoggedInUserId(req.session),
      req.params.userId
    )
  ) {
    return next()
  }
  res.status(400).json({ error: 'cannot_change_own_account' })
}

export default {
  apply(webRouter) {
    logger.debug({}, 'Init AdminUserManagement router')

    // Disabled: register nothing, so the instance behaves as upstream CE
    if (!Features.hasFeature('admin-user-management')) {
      logger.info({}, 'AdminUserManagement is disabled; no routes registered')
      return
    }

    const rateLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('admin_user_mutations', {
        points: 30,
        duration: 60,
      })
    )
    const secondaryEmailSendRateLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter(
        'admin_user_secondary_email_send',
        SECONDARY_EMAIL_SEND_RATE_LIMIT
      )
    )
    const secondaryEmailConfirmRateLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter(
        'admin_user_secondary_email_confirm',
        SECONDARY_EMAIL_CONFIRM_RATE_LIMIT
      )
    )

    // Every admin API call is checked here, before any route's rate limit, so
    // a signed-out or non-admin request gets 401 or the admin redirect and
    // never spends the bucket. Responses are never cached.
    const adminApiPaths = ['/admin/users/api']
    webRouter.use(adminApiPaths, (req, res, next) => {
      res.set('Cache-Control', 'no-store')
      next()
    })
    webRouter.use(
      adminApiPaths,
      AuthenticationController.requireLogin(),
      AuthorizationMiddleware.ensureUserIsSiteAdmin
    )

    // Route ids are checked once, strictly, before any handler reads them, and
    // lowercased as in the session and in Redis keys. Express matches the path
    // in any letter case.
    const requireIdParam = (errorCode) => (req, res, next, id, name) => {
      if (!req.path.toLowerCase().startsWith('/admin/users/')) return next()
      if (!isObjectIdString(id)) {
        return res.status(400).json({ error: errorCode })
      }
      req.params[name] = id.toLowerCase()
      next()
    }
    webRouter.param('userId', requireIdParam('invalid_user_id'))
    webRouter.param('projectId', requireIdParam('invalid_project_id'))

    // Legacy redirect /admin/user -> /admin/users
    webRouter.get(
      '/admin/user',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      (req, res) => res.redirect('/admin/users')
    )

    // HTML Views
    webRouter.get(
      '/admin/users',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.renderUserListPage
    )

    webRouter.get(
      '/admin/users/overview',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.renderOverviewPage
    )

    // API endpoints
    webRouter.get(
      '/admin/users/api/users',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.getActiveUsers
    )

    webRouter.get(
      '/admin/users/api/deleted-users',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.getDeletedUsers
    )

    webRouter.get(
      '/admin/users/api/search-users',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.searchUsers
    )

    webRouter.get(
      '/admin/users/api/users/:userId',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.getUser
    )

    webRouter.get(
      '/admin/users/api/users/:userId/sessions',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.getUserSessions
    )

    webRouter.get(
      '/admin/users/api/users/:userId/projects',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.getUserProjects
    )

    webRouter.get(
      '/admin/users/api/users/:userId/audit-logs',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.getUserAuditLogs
    )

    webRouter.post(
      '/admin/users/api/users/bulk-create',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.bulkCreateUsers
    )

    webRouter.post(
      '/admin/users/api/users/:userId/sessions/revoke',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.revokeUserSessions
    )

    webRouter.post(
      '/admin/users/api/users/:userId/profile',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.updateUserProfile
    )

    webRouter.post(
      '/admin/users/api/users/:userId/admin',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.updateAdminStatus
    )

    webRouter.post(
      '/admin/users/api/users/:userId/password-reset-link',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.generatePasswordResetLink
    )

    webRouter.post(
      '/admin/users/api/users/:userId/delete',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.deleteUser
    )

    webRouter.post(
      '/admin/users/api/users/batch-delete',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.batchDeleteUsers
    )

    webRouter.post(
      '/admin/users/api/users/batch-revoke-sessions',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.batchRevokeUserSessions
    )

    webRouter.post(
      '/admin/users/api/users/:userId/restore',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.restoreUser
    )

    webRouter.post(
      '/admin/users/api/users/batch-restore',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.batchRestoreUsers
    )

    webRouter.post(
      '/admin/users/api/deleted-users/:userId/purge',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.purgeDeletedUser
    )

    webRouter.post(
      '/admin/users/api/deleted-users/batch-purge',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.batchPurgeDeletedUsers
    )

    webRouter.post(
      '/admin/users/api/users/:userId/emails/add',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.addEmail
    )

    webRouter.post(
      '/admin/users/api/users/:userId/emails/remove',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.removeEmail
    )

    webRouter.post(
      '/admin/users/api/users/:userId/emails/set-primary',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      refuseOwnWithExternalLogin,
      AdminUserManagementController.setPrimaryEmail
    )

    webRouter.post(
      '/admin/users/api/users/:userId/projects/transfer-all',
      rateLimit,
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.transferAllProjects
    )

    AdminUserAccountRoutes.apply(webRouter, { rateLimit })
    AdminUserCredentialsRoutes.apply(webRouter, { rateLimit })
    AdminUserIntegrationsRoutes.apply(webRouter, { rateLimit })
    if (Settings.aiAssist?.enabled) {
      webRouter.get(
        '/admin/users/api/users/:userId/ai',
        AuthorizationMiddleware.ensureUserIsSiteAdmin,
        AdminUserAiController.getAiCredits
      )
      webRouter.get(
        '/admin/users/api/users/:userId/ai/history',
        AuthorizationMiddleware.ensureUserIsSiteAdmin,
        AdminUserAiController.getAiHistory
      )
      webRouter.post(
        '/admin/users/api/users/:userId/ai/adjust',
        rateLimit,
        AuthorizationMiddleware.ensureUserIsSiteAdmin,
        AdminUserAiController.adjustAiCredits
      )
    }
    AdminUserProjectsRoutes.apply(webRouter, { rateLimit })
    AdminStatsRoutes.apply(webRouter, { rateLimit })

    // User Detail View (must be after /admin/users/api/* routes)
    webRouter.get(
      '/admin/users/:userId',
      AuthorizationMiddleware.ensureUserIsSiteAdmin,
      AdminUserManagementController.renderUserDetailPage
    )

    if (Features.hasFeature('multiple-emails')) {
      webRouter.post(
        '/user/emails/secondary',
        AuthenticationController.requireLogin(),
        secondaryEmailSendRateLimit,
        CaptchaMiddleware.validateCaptcha('addEmail'),
        UserEmailsController.addWithConfirmationCode
      )

      webRouter.post(
        '/user/emails/confirm-secondary',
        AuthenticationController.requireLogin(),
        secondaryEmailConfirmRateLimit,
        UserEmailsController.checkNewSecondaryEmailConfirmationCode
      )

      // Shares the send limiter: each code issued (send or resend) counts once
      webRouter.post(
        '/user/emails/resend-secondary-confirmation',
        AuthenticationController.requireLogin(),
        secondaryEmailSendRateLimit,
        UserEmailsController.resendNewSecondaryEmailConfirmationCode
      )

      // The core router serves these two when affiliations are enabled
      if (!Features.hasFeature('affiliations')) {
        webRouter.post(
          '/user/emails/default',
          AuthenticationController.requireLogin(),
          rateLimit,
          refuseWithExternalLogin,
          UserEmailsController.setDefault
        )

        webRouter.post(
          '/user/emails/delete',
          AuthenticationController.requireLogin(),
          rateLimit,
          UserEmailsController.remove
        )
      }
    }
  },
}
