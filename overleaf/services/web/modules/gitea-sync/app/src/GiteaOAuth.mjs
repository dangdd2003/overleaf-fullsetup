import GiteaSyncSettings from './ModuleSettings.mjs'
import { createGitOAuth } from '../../../git-sync/app/src/GitOAuth.mjs'
import { GITEA_COM } from './GiteaServerUrl.mjs'

// gitea.com only. A user's own server is linked with an access token.
// Gitea has no endpoint to revoke a token.
export const { buildAuthorizeUrl, exchangeCode, refreshTokens } = createGitOAuth({
  label: 'Gitea',
  codePrefix: 'gitea',
  settings: GiteaSyncSettings,
  authorizeUrl: `${GITEA_COM}/login/oauth/authorize`,
  tokenUrl: `${GITEA_COM}/login/oauth/access_token`,
  // Gitea grants full access to an app that asks for no scope
  scope: 'write:user write:organization write:repository',
  // Gitea answers unauthorized_client for an expired or used refresh token
  deadGrantErrors: new Set(['invalid_grant', 'unauthorized_client']),
  defaultExpiresIn: 3600,
})

export default { buildAuthorizeUrl, exchangeCode, refreshTokens }
