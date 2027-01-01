import Errors from '../../../../app/src/Features/Errors/Errors.js'
import {
  createGitAccountRouter,
  createOAuthRoutes,
  IMPORT_RATE_LIMIT,
} from '../../../git-sync/app/src/GitSyncRouter.mjs'
import GitHubSyncManager from './GitHubSyncManager.mjs'
import GitHubProvider from './GitHubProvider.mjs'
import GitHubApiManager from './GitHubApiManager.mjs'
import GitHubCredentialsManager from './GitHubCredentialsManager.mjs'
import OAuth, { SCOPES } from './GitHubOAuth.mjs'

export { IMPORT_RATE_LIMIT }

const PROVIDER = 'github'

function _expiryDate(seconds) {
  return seconds ? new Date(Date.now() + seconds * 1000) : null
}

async function saveAccount(userId, tokens) {
  // Loaded here: importing the model would connect to the database at import time
  const { User } = await import('../../../../app/src/models/User.mjs')
  const { accessToken, refreshToken } = tokens
  const user = await GitHubApiManager.promises.getUser(accessToken)
  // A GitHub account belongs to one user. Check before saving anything, so that
  // a refused link leaves no credentials behind.
  const linkedElsewhere = await User.exists({
    _id: { $ne: userId },
    thirdPartyIdentifiers: {
      $elemMatch: { providerId: PROVIDER, externalUserId: String(user.id) },
    },
  })
  if (linkedElsewhere) throw new Errors.ThirdPartyIdentityExistsError()
  const email = await GitHubApiManager.promises.getPrimaryEmail(accessToken)
  await GitHubCredentialsManager.promises.storeCredentials(userId, {
    githubUserId: user.id,
    githubUsername: user.login,
    email,
    accessToken,
    refreshToken: refreshToken || null,
    accessTokenExpiresAt: _expiryDate(tokens.expiresIn),
    refreshTokenExpiresAt: _expiryDate(tokens.refreshExpiresIn),
    scope: SCOPES,
  })
  // Mongo rejects $pull and $push on one field in a single update, so drop any
  // previous github entry first — otherwise re-linking appends a duplicate.
  await User.updateOne(
    { _id: userId },
    { $pull: { thirdPartyIdentifiers: { providerId: PROVIDER } } }
  )
  await User.updateOne(
    { _id: userId },
    {
      $set: { 'features.github': true },
      $push: {
        thirdPartyIdentifiers: {
          providerId: PROVIDER,
          externalUserId: String(user.id),
        },
      },
    }
  )
  return { providerId: PROVIDER, githubUsername: user.login }
}

const accountRouter = createGitAccountRouter(GitHubProvider, GitHubSyncManager)
const oauthRoutes = createOAuthRoutes(GitHubProvider, OAuth, saveAccount)

const GitHubOAuthRouter = {
  apply(webRouter) {
    oauthRoutes.apply(webRouter)
    accountRouter.apply(webRouter)
  },
  applyNonCsrfRouter(webRouter) {
    oauthRoutes.applyNonCsrfRouter(webRouter)
  },
}

export default GitHubOAuthRouter
export { GitHubOAuthRouter }
