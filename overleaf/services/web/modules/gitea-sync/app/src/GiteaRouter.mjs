import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import { createGitAccountRouter, createGitSyncRouter, sendLinkError } from '../../../git-sync/app/src/GitSyncRouter.mjs'
import GiteaSync, { credentialsManager } from './GiteaSyncProvider.mjs'

const { provider, manager } = GiteaSync
const accountRouter = createGitAccountRouter(provider, manager)
const syncRouter = createGitSyncRouter(provider, manager)

async function link(req, res) {
  try {
    await credentialsManager.promises.link(req.user._id, {
      serverUrl: req.body?.serverUrl, accessToken: req.body?.accessToken,
    })
    await UserAuditLogHandler.promises.addEntry(req.user._id, 'link-gitea', req.user._id, req.ip, {})
    res.json({ ok: true })
  } catch (err) { sendLinkError(res, err) }
}

export default {
  apply(router) {
    const linkLimit = RateLimiterMiddleware.rateLimit(new RateLimiter('gitea-link', { points: 10, duration: 3600 }))
    router.post('/auth/gitea/link', AuthenticationController.requireLogin(), linkLimit, link)
    accountRouter.apply(router)
    syncRouter.apply(router)
  },
}
export { link }
