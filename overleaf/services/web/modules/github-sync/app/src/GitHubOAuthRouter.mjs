import passport from 'passport'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import {
  createGitAccountRouter,
  IMPORT_RATE_LIMIT,
} from '../../../git-sync/app/src/GitSyncRouter.mjs'
import GitHubSyncManager from './GitHubSyncManager.mjs'
import GitHubProvider from './GitHubProvider.mjs'
import GitHubCredentialsManager from './GitHubCredentialsManager.mjs'

export { IMPORT_RATE_LIMIT }

// The OAuth connect step is GitHub's own. Status, repos, orgs, branches, import
// and unlink are the shared account routes (git-sync GitSyncRouter).
async function link(req, res, next) {
  try {
    await GitHubCredentialsManager.promises.requireAccess(req.user._id)
  } catch (err) {
    if (err.status === 403) return res.status(403).json({ code: err.code, message: err.message })
    return next(err)
  }
  if (!Settings.githubSync?.clientId || !Settings.githubSync?.clientSecret) {
    // The passport strategy is only registered with both set
    logger.warn({}, 'github oauth client is not configured')
    return res.redirect('/user/settings?github=not_configured#project-sync')
  }
  passport.authenticate('github-sync')(req, res, next)
}

function callback(req, res, next) {
  passport.authenticate('github-sync', { session: false }, (err, ok) => {
    if (err || !ok) {
      logger.warn({ err }, 'github oauth callback failed')
      return res.redirect('/user/settings?github=error#project-sync')
    }
    return res.redirect('/user/settings#project-sync')
  })(req, res, next)
}

const accountRouter = createGitAccountRouter(GitHubProvider, GitHubSyncManager)

const GitHubOAuthRouter = {
  apply(webRouter) {
    const requireLogin = AuthenticationController.requireLogin()
    // 1. User OAuth initiation (GitHub only)
    webRouter.get('/auth/github/oauth', requireLogin, link)
    webRouter.get('/auth/github/link', requireLogin, link)
    webRouter.get('/auth/github-sync/oauth', requireLogin, link)
    webRouter.get('/user/github/link', requireLogin, link)
    // 2. Account routes shared with the other git providers
    accountRouter.apply(webRouter)
  },
  applyNonCsrfRouter(webRouter) {
    const requireLogin = AuthenticationController.requireLogin()
    webRouter.get('/auth/github/callback', requireLogin, callback)
    webRouter.get('/auth/github-sync/callback', requireLogin, callback)
    webRouter.get('/user/github/callback', requireLogin, callback)
  },
}

export default GitHubOAuthRouter
export { GitHubOAuthRouter }
