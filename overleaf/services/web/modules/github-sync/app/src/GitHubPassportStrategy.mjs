import OAuth2Module from 'passport-oauth2'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { User } from '../../../../app/src/models/User.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import GitHubApiManager from './GitHubApiManager.mjs'
import GitHubCredentialsManager from './GitHubCredentialsManager.mjs'

const PROVIDER = 'github'
// read:org lets the project import list organisation repositories. Links made
// before it was requested keep syncing; only the organisation list is missing.
export const SCOPES = ['repo', 'user:email', 'read:org']
const OAuth2Strategy = OAuth2Module?.Strategy || OAuth2Module

// Core of the OAuth verify callback; exported separately for unit testing.
// `params` is the token response: expires_in and refresh_token_expires_in are
// present only when GitHub issues expiring user tokens.
export async function handleOAuthVerify(req, accessToken, refreshToken, profile, params = {}) {
  const userId = req.user._id
  await GitHubCredentialsManager.promises.requireAccess(userId)
  // A GitHub account belongs to one user. Check before saving anything, so that
  // a refused link leaves no credentials behind.
  const linkedElsewhere = await User.exists({
    _id: { $ne: userId },
    thirdPartyIdentifiers: {
      $elemMatch: { providerId: PROVIDER, externalUserId: String(profile.id) },
    },
  })
  if (linkedElsewhere) throw new Errors.ThirdPartyIdentityExistsError()
  const email = await GitHubApiManager.promises.getPrimaryEmail(accessToken)
  const now = Date.now()
  await GitHubCredentialsManager.promises.storeCredentials(userId, {
    githubUserId: profile.id,
    githubUsername: profile.login,
    email,
    accessToken,
    refreshToken: refreshToken || null,
    accessTokenExpiresAt: params?.expires_in
      ? new Date(now + Number(params.expires_in) * 1000)
      : null,
    refreshTokenExpiresAt: params?.refresh_token_expires_in
      ? new Date(now + Number(params.refresh_token_expires_in) * 1000)
      : null,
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
          externalUserId: String(profile.id),
        },
      },
    }
  )
  await UserAuditLogHandler.promises.addEntry(
    userId,
    'link-github',
    userId,
    req.ip,
    { providerId: PROVIDER, githubUsername: profile.login }
  )
  req.session.projectSyncSuccessMessage =
    req.i18n?.translate?.('github_account_linked', {
      defaultValue: 'GitHub account linked',
    }) || 'GitHub account linked'
  return true
}

export function createStrategy(passport) {
  if (!Settings.enableGithubSync) return
  if (!Settings.githubSync?.clientId || !Settings.githubSync?.clientSecret) {
    logger.warn(
      {},
      'GitHub sync enabled but GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET missing; skipping strategy registration'
    )
    return
  }

  const gitBase = (Settings.githubSync?.gitBase || 'https://github.com').replace(
    /\/+$/,
    ''
  )

  class GitHubStrategy extends OAuth2Strategy {
    constructor() {
      super(
        {
          authorizationURL: `${gitBase}/login/oauth/authorize`,
          tokenURL: `${gitBase}/login/oauth/access_token`,
          clientID: Settings.githubSync.clientId,
          clientSecret: Settings.githubSync.clientSecret,
          callbackURL:
            Settings.githubSync?.redirectUri ||
            `${Settings.siteUrl}/auth/github/callback`,
          scope: SCOPES,
          // PKCE (S256): the code verifier is kept in the session next to the state
          pkce: 'S256',
          passReqToCallback: true,
          // The callback is mounted on the non-CSRF router, so the OAuth state
          // parameter is the only thing stopping an attacker from replaying
          // their own `code` to bind their GitHub account to a victim's session.
          state: true,
        },
        async (req, accessToken, refreshToken, params, profile, done) => {
          try {
            await GitHubCredentialsManager.promises.requireAccess(req.user._id)
            const user = await GitHubApiManager.promises.getUser(accessToken)
            const ok = await handleOAuthVerify(
              req,
              accessToken,
              refreshToken,
              { id: user.id, login: user.login },
              params
            )
            done(null, ok)
          } catch (err) {
            done(err)
          }
        }
      )
      this.name = 'github-sync'
    }
  }

  passport.use(new GitHubStrategy())
}

export default { createStrategy, handleOAuthVerify }
