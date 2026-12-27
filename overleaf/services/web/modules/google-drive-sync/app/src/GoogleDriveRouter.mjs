import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import GoogleDriveController from './GoogleDriveController.mjs'
import GoogleDriveWebhookController from './GoogleDriveWebhookController.mjs'

/**
 * Account routes of Google Drive sync. The per-project routes and the import
 * routes are registered by the file-sync core.
 */
const GoogleDriveRouter = {
  apply(webRouter, privateApiRouter, publicApiRouter) {
    // Google calls the webhook without a session, so it lives on the public router
    if (publicApiRouter) {
      webRouter.csrf?.disableDefaultCsrfProtection?.('/google-drive/webhook', 'POST')
      publicApiRouter.post(
        '/google-drive/webhook',
        GoogleDriveWebhookController.handleWebhook
      )
    }

    const requireLogin = AuthenticationController.requireLogin()
    webRouter.get('/auth/google-drive/status', requireLogin, GoogleDriveController.status)
    webRouter.get('/auth/google-drive/oauth', requireLogin, GoogleDriveController.startOAuth)
    webRouter.get('/oauth/google-drive/callback', requireLogin, GoogleDriveController.oauthCallback)
    webRouter.post('/auth/google-drive/unlink', requireLogin, GoogleDriveController.unlink)
  },
}

export default GoogleDriveRouter
export { GoogleDriveRouter }
