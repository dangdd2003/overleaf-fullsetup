import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import { createGitAccountRouter, createGitSyncRouter, sendSyncError } from '../../../git-sync/app/src/GitSyncRouter.mjs'
import GitLabSync from './GitLabSyncProvider.mjs'
import Credentials from './GitLabCredentialsManager.mjs'
import Api from './GitLabApiManager.mjs'
import OAuth from './GitLabOAuth.mjs'

const { provider, manager } = GitLabSync
const accountRouter = createGitAccountRouter(provider, manager)
const syncRouter = createGitSyncRouter(provider, manager)

async function start(req, res) {
  try {
    await Credentials.promises.requireAccess(req.user._id)
    if (!Settings.gitlabSync?.clientId || !Settings.gitlabSync?.clientSecret) {
      logger.warn({}, '[GitLabSync] OAuth client is not configured')
      return res.redirect('/user/settings?gitlab=not_configured#project-sync')
    }
    const { verifier, challenge } = OAuth.createPkcePair()
    const state = OAuth.createState()
    req.session.gitlabSyncOAuth = { state, verifier, userId: String(req.user._id), createdAt: Date.now() }
    res.redirect(OAuth.buildAuthorizeUrl({ state, challenge }))
  } catch (err) { sendSyncError(res, err) }
}

async function callback(req, res) {
  const pending = req.session.gitlabSyncOAuth
  delete req.session.gitlabSyncOAuth
  try {
    if (!pending || pending.userId !== String(req.user._id) || Date.now() - pending.createdAt > 10 * 60 * 1000 || !OAuth.verifyState(pending.state, req.query.state) || typeof req.query.code !== 'string') {
      throw Object.assign(new Error('Invalid GitLab authorization state'), { code: 'invalid_state', status: 400 })
    }
    await Credentials.promises.requireAccess(req.user._id)
    const tokens = await OAuth.exchangeCode({ code: req.query.code, verifier: pending.verifier })
    const user = await Api.promises.getUser(tokens.accessToken)
    await Credentials.promises.storeCredentials(req.user._id, {
      gitlabUserId: user.id, gitlabUsername: user.username, email: user.email || `${user.username}@users.noreply.gitlab.com`, ...tokens,
    })
    await UserAuditLogHandler.promises.addEntry(req.user._id, 'link-gitlab', req.user._id, req.ip, {})
    return res.redirect('/user/settings')
  } catch (err) {
    // A page load, not an API call: back to the settings, which show the error
    logger.warn({ code: err.code }, '[GitLabSync] OAuth callback failed')
    return res.redirect('/user/settings?gitlab=error')
  }
}

export default {
  apply(router) {
    router.get('/auth/gitlab/oauth', AuthenticationController.requireLogin(), start)
    accountRouter.apply(router)
    syncRouter.apply(router)
  },
  applyNonCsrfRouter(router) {
    router.get('/auth/gitlab/callback', AuthenticationController.requireLogin(), callback)
  },
}
export { start, callback }
