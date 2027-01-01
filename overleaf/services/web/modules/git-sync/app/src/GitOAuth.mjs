import crypto from 'node:crypto'
import logger from '@overleaf/logger'

// OAuth 2.0 authorization code flow with PKCE (S256) and state, for the
// providers' own clouds (github.com, gitlab.com, gitea.com).
const REQUEST_TIMEOUT_MS = 20 * 1000
// The second is GitHub's own name for it
const CONFIG_ERRORS = new Set(['invalid_client', 'incorrect_client_credentials'])

export function createPkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export function createState() {
  return crypto.randomBytes(24).toString('base64url')
}

// Constant-time comparison of the state returned by the provider with the
// value stored in the session when the flow started.
export function verifyState(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false
  const a = Buffer.from(expected)
  const b = Buffer.from(received)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export function postForm(url, params) {
  return fetch(url, {
    method: 'POST',
    // GitHub answers in JSON only when asked to
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

/**
 * settings holds clientId, clientSecret and redirectUri; it is read on each call.
 * deadGrantErrors are the token endpoint errors that mean the user's grant is
 * gone (revoked, expired, or a refresh token already used). Only these map to
 * reconnect for the user. CONFIG_ERRORS mean our client id or secret is wrong or
 * rotated. They say nothing about the user, so they are configuration errors.
 * defaultExpiresIn is left out for a provider whose tokens may never expire.
 */
export function createGitOAuth({
  label,
  codePrefix,
  settings,
  authorizeUrl,
  tokenUrl,
  scope,
  deadGrantErrors,
  defaultExpiresIn,
}) {
  function buildAuthorizeUrl({ state, challenge }) {
    const url = new URL(authorizeUrl)
    url.search = new URLSearchParams({
      client_id: settings.clientId,
      redirect_uri: settings.redirectUri,
      response_type: 'code',
      scope,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString()
    return url.toString()
  }

  async function _requestTokens(params) {
    const res = await postForm(tokenUrl, {
      client_id: settings.clientId,
      client_secret: settings.clientSecret,
      redirect_uri: settings.redirectUri,
      ...params,
    })
    let body = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    if (!res.ok || !body || !body.access_token) {
      const err = new Error(`${label} token request failed`)
      err.status = res.status
      err.oauthError = body?.error || null
      err.oauthErrorDescription = body?.error_description || null
      err.dead = deadGrantErrors.has(body?.error)
      err.configError = CONFIG_ERRORS.has(body?.error)
      if (err.configError) {
        const env = codePrefix.toUpperCase()
        logger.error(
          { status: res.status, oauthError: body?.error },
          `[${label}Sync] token endpoint rejected the client credentials; check ${env}_CLIENT_ID and ${env}_CLIENT_SECRET`
        )
      }
      throw err
    }
    const expiresIn = Number(body.expires_in) || defaultExpiresIn
    // Without a refresh token the link could not be kept alive, so refuse it
    if (expiresIn && !body.refresh_token) {
      const err = new Error(`${label} did not return a refresh token`)
      err.code = `${codePrefix}_unavailable`
      throw err
    }
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresIn,
      refreshExpiresIn: Number(body.refresh_token_expires_in) || undefined,
      scope: typeof body.scope === 'string' ? body.scope.split(' ') : [],
    }
  }

  function exchangeCode({ code, verifier }) {
    return _requestTokens({ grant_type: 'authorization_code', code, code_verifier: verifier })
  }

  function refreshTokens(refreshToken) {
    return _requestTokens({ grant_type: 'refresh_token', refresh_token: refreshToken })
  }

  return { buildAuthorizeUrl, exchangeCode, refreshTokens }
}
