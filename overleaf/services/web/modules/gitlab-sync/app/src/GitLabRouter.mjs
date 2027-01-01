import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import { createGitAccountRouter, createGitSyncRouter, createOAuthRoutes, sendLinkError } from '../../../git-sync/app/src/GitSyncRouter.mjs'
import { normalizeServerUrl } from '../../../gitea-sync/app/src/GiteaServerUrl.mjs'
import GitLabSync from './GitLabSyncProvider.mjs'
import Credentials from './GitLabCredentialsManager.mjs'
import Api, { GITLAB_COM } from './GitLabApiManager.mjs'
import OAuth from './GitLabOAuth.mjs'

const { provider, manager } = GitLabSync
const accountRouter = createGitAccountRouter(provider, manager)
const syncRouter = createGitSyncRouter(provider, manager)

const oauthRoutes = createOAuthRoutes(provider, OAuth, async (userId, tokens) => {
  const user = await Api.promises.getUser({ token: tokens.accessToken, serverUrl: GITLAB_COM })
  await Credentials.promises.storeCredentials(userId, {
    gitlabUserId: user.id, gitlabUsername: user.username, email: user.email || `${user.username}@users.noreply.gitlab.com`, ...tokens,
  })
})

// Links the user's own GitLab server with an access token
async function link(req, res) {
  try {
    await Credentials.promises.requireAccess(req.user._id)
    const accessToken = req.body?.accessToken
    if (typeof accessToken !== 'string' || accessToken.length < 1 || accessToken.length > 256) {
      throw Object.assign(new Error('invalid access token'), { code: 'invalidParameters', status: 400 })
    }
    const serverUrl = normalizeServerUrl(req.body?.serverUrl)
    if (serverUrl === GITLAB_COM) {
      throw Object.assign(new Error('gitlab.com is linked by its sign-in'), { code: 'cloud_server', status: 400 })
    }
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
    oauthRoutes.apply(router)
    accountRouter.apply(router)
    syncRouter.apply(router)
  },
  applyNonCsrfRouter(router) {
    oauthRoutes.applyNonCsrfRouter(router)
  },
}
export const { start, callback } = oauthRoutes
export { link }
