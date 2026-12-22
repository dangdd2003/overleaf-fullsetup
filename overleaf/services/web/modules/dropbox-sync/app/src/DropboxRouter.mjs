import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import DropboxController from './DropboxController.mjs'
import * as DropboxWebhookController from './DropboxWebhookController.mjs'

const DropboxRouter = {
  apply(webRouter, privateApiRouter, publicApiRouter) {
    // Dropbox calls the webhook without a session, so it lives on the public router
    if (publicApiRouter) {
      webRouter.csrf?.disableDefaultCsrfProtection?.('/dropbox/webhook', 'POST')
      publicApiRouter.get('/dropbox/webhook', DropboxWebhookController.challenge)
      publicApiRouter.post('/dropbox/webhook', DropboxWebhookController.handle)
    }

    const requireLogin = AuthenticationController.requireLogin()
    webRouter.get('/auth/dropbox/status', requireLogin, DropboxController.status)
    webRouter.get('/auth/dropbox/oauth', requireLogin, DropboxController.startOAuth)
    webRouter.get('/oauth/dropbox/callback', requireLogin, DropboxController.oauthCallback)
    webRouter.post('/auth/dropbox/unlink', requireLogin, DropboxController.unlink)
  },
}

export default DropboxRouter
