import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import { createGitAccountRouter, createGitSyncRouter, sendLinkError, sendSyncError } from '../../../git-sync/app/src/GitSyncRouter.mjs'
import { normalizeServerUrl } from '../../../gitea-sync/app/src/GiteaServerUrl.mjs'
import GitLabSync from './GitLabSyncProvider.mjs'
import Credentials from './GitLabCredentialsManager.mjs'
import Api, { GITLAB_COM } from './GitLabApiManager.mjs'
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
    const user = await Api.promises.getUser({ token: tokens.accessToken, serverUrl: GITLAB_COM })
    await Credentials.promises.storeCredentials(req.user._id, {
      gitlabUserId: user.id, gitlabUsername: user.username, email: user.email || `${user.username}@users.noreply.gitlab.com`, ...tokens,
    })
    await UserAuditLogHandler.promises.addEntry(req.user._id, 'link-gitlab', req.user._id, req.ip, {})
    return res.redirect('/user/settings#project-sync')
  } catch (err) {
    // A page load, not an API call: back to the settings, which show the error
    logger.warn({ code: err.code }, '[GitLabSync] OAuth callback failed')
    return res.redirect('/user/settings?gitlab=error#project-sync')
  }
}

// Links the user's own GitLab server with an access token
async function link(req, res) {
  try {
    await Credentials.promises.requireAccess(req.user._id)
    const accessToken = req.body?.accessToken
    if (typeof accessToken !== 'string' || accessToken.length < 1 || accessToken.length > 256) {
      throw Object.assign(new Error('invalid access token'), { code: 'invalidParameters', status: 400 })
    }
    const serverUrl = normalizeServerUrl(req.body?.serverUrl)
    const user = await Api.promises.getUser({ token: accessToken, serverUrl })
    await Credentials.promises.storeCredentials(req.user._id, {
      gitlabUserId: user.id, gitlabUsername: user.username, email: user.email || `${user.username}@users.noreply.${new URL(serverUrl).hostname}`, serverUrl, accessToken,
    })
    await UserAuditLogHandler.promises.addEntry(req.user._id, 'link-gitlab', req.user._id, req.ip, {})
    res.json({ ok: true })
  } catch (err) { sendLinkError(res, err) }
}

export default {
  apply(router) {
    const linkLimit = RateLimiterMiddleware.rateLimit(new RateLimiter('gitlab-link', { points: 10, duration: 3600 }))
    router.post('/auth/gitlab/link', AuthenticationController.requireLogin(), linkLimit, link)
    router.get('/auth/gitlab/oauth', AuthenticationController.requireLogin(), start)
    accountRouter.apply(router)
    syncRouter.apply(router)
  },
  applyNonCsrfRouter(router) {
    router.get('/auth/gitlab/callback', AuthenticationController.requireLogin(), callback)
  },
}
export { start, callback, link }
