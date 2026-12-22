import Settings from '@overleaf/settings'

// Token and revoke calls go to the API host; the authorize page is on www.
const TOKEN_PATH = '/oauth2/token'
const REVOKE_PATH = '/2/auth/token/revoke'
const OAUTH_TIMEOUT_MS = 30_000

export class DropboxOAuthError extends Error {
  /**
   * @param {string} message
   * @param {{ code: string, status: number }} details
   */
  constructor(message, { code, status }) {
    super(message)
    this.name = 'DropboxOAuthError'
    this.code = code
    this.status = status
  }
}

function config(overrides = {}) {
  return { ...Settings.dropboxSync, ...overrides }
}

/**
 * Authorization URL for the code flow with PKCE (S256). token_access_type=offline
 * makes Dropbox return a refresh token. No scope parameter is sent: the scopes
 * come from the app's permissions in the App Console. The docs page names a
 * `scopes` parameter, which we could not confirm, so it is left out.
 */
export function buildAuthorizeUrl({ state, codeChallenge }, overrides) {
  const cfg = config(overrides)
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    token_access_type: 'offline',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  })
  return `${cfg.oauthAuthorizeUrl}?${params.toString()}`
}

async function postToken(body, { fetch = globalThis.fetch, overrides } = {}) {
  const cfg = config(overrides)
  let res
  try {
    res = await fetch(`${cfg.apiBase}${TOKEN_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        ...body,
      }).toString(),
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    })
  } catch (err) {
    throw new DropboxOAuthError('Dropbox token endpoint unreachable', {
      code: 'provider_unavailable',
      status: 503,
      cause: err,
    })
  }
  const data = await res.json().catch(() => ({}))
  if (res.ok) return data
  if (data.error === 'invalid_grant') {
    throw new DropboxOAuthError('Dropbox grant is no longer valid', {
      code: 'reconnect_required',
      status: 401,
    })
  }
  if (res.status === 429 || res.status >= 500) {
    throw new DropboxOAuthError('Dropbox token endpoint is unavailable', {
      code: 'provider_unavailable',
      status: 503,
    })
  }
  throw new DropboxOAuthError(`Dropbox token request failed: ${data.error || res.status}`, {
    code: 'dropbox_oauth_failed',
    status: 502,
  })
}

/** Exchanges the authorization code for tokens, proving possession with the PKCE verifier. */
export function exchangeCode({ code, codeVerifier }, options = {}) {
  const cfg = config(options.overrides)
  return postToken(
    {
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      redirect_uri: cfg.redirectUri,
    },
    options
  )
}

/** Refreshes the access token. Throws reconnect_required only for invalid_grant. */
export function refreshAccessToken(refreshToken, options = {}) {
  return postToken(
    { grant_type: 'refresh_token', refresh_token: refreshToken },
    options
  )
}

/** Best effort: a failed revoke must not block unlinking the local copy. */
export async function revokeAccessToken(accessToken, { fetch = globalThis.fetch, overrides } = {}) {
  const cfg = config(overrides)
  try {
    const res = await fetch(`${cfg.apiBase}${REVOKE_PATH}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    })
    return res.ok
  } catch {
    return false
  }
}
