import GitlabSyncSettings from './ModuleSettings.mjs'
import { createGitOAuth, postForm } from '../../../git-sync/app/src/GitOAuth.mjs'

// gitlab.com only. A user's own server is linked with an access token.
const REVOKE_URL = 'https://gitlab.com/oauth/revoke'

export const { buildAuthorizeUrl, exchangeCode, refreshTokens } = createGitOAuth({
  label: 'GitLab',
  codePrefix: 'gitlab',
  settings: GitlabSyncSettings,
  authorizeUrl: 'https://gitlab.com/oauth/authorize',
  tokenUrl: 'https://gitlab.com/oauth/token',
  scope: 'api',
  deadGrantErrors: new Set(['invalid_grant']),
  defaultExpiresIn: 7200,
})

export async function revokeToken(token) {
  const res = await postForm(REVOKE_URL, {
    client_id: GitlabSyncSettings.clientId,
    client_secret: GitlabSyncSettings.clientSecret,
    token,
  })
  if (!res.ok) throw new Error(`GitLab token revocation responded ${res.status}`)
}

export default { buildAuthorizeUrl, exchangeCode, refreshTokens, revokeToken }
