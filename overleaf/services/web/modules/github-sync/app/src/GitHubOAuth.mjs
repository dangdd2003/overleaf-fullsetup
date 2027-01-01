import GithubSyncSettings from './ModuleSettings.mjs'
import { createGitOAuth } from '../../../git-sync/app/src/GitOAuth.mjs'

// read:org lets the project import list organisation repositories. Links made
// before it was requested keep syncing; only the organisation list is missing.
export const SCOPES = ['repo', 'user:email', 'read:org']

export const { buildAuthorizeUrl, exchangeCode, refreshTokens } = createGitOAuth({
  label: 'GitHub',
  codePrefix: 'github',
  settings: GithubSyncSettings,
  authorizeUrl: `${GithubSyncSettings.gitBase}/login/oauth/authorize`,
  tokenUrl: `${GithubSyncSettings.gitBase}/login/oauth/access_token`,
  scope: SCOPES.join(' '),
  deadGrantErrors: new Set(['bad_refresh_token', 'bad_verification_code', 'invalid_grant']),
})

export default { buildAuthorizeUrl, exchangeCode, refreshTokens }
