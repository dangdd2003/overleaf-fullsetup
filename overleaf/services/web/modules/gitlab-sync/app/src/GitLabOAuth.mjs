import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import GitlabSyncSettings from './ModuleSettings.mjs'

// gitlab.com OAuth 2.0 authorization code flow with PKCE (S256) and state.
export const GITLAB_OAUTH_SCOPE = 'api'
const AUTHORIZE_URL = 'https://gitlab.com/oauth/authorize'
const TOKEN_URL = 'https://gitlab.com/oauth/token'
const REVOKE_URL = 'https://gitlab.com/oauth/revoke'
const REQUEST_TIMEOUT_MS = 20 * 1000

function _base64url(buffer) {
  return buffer
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export function createPkcePair() {
  const verifier = _base64url(crypto.randomBytes(32))
  const challenge = _base64url(crypto.createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

export function createState() {
  return _base64url(crypto.randomBytes(24))
}

export function buildAuthorizeUrl({ state, challenge }) {
  const url = new URL(AUTHORIZE_URL)
  url.search = new URLSearchParams({
    client_id: GitlabSyncSettings.clientId,
    redirect_uri: GitlabSyncSettings.redirectUri,
    response_type: 'code',
    scope: GITLAB_OAUTH_SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString()
  return url.toString()
}

// invalid_grant: the user's grant is dead (revoked, expired, or a refresh
// token already used). Only this maps to reconnect for the user.
// invalid_client: our client id or secret is wrong or rotated. It says
// nothing about the user, so it is a configuration error, never reconnect.
export const DEAD_GRANT_ERRORS = new Set(['invalid_grant'])
export const CONFIG_ERRORS = new Set(['invalid_client'])

// Constant-time comparison of the state returned by GitLab with the value
// stored in the session when the flow started.
export function verifyState(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false
  const a = Buffer.from(expected)
  const b = Buffer.from(received)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

async function _postToken(params) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  let body = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok || !body || !body.access_token) {
    const err = new Error('GitLab token request failed')
    err.status = res.status
    err.oauthError = body?.error || null
    err.dead = DEAD_GRANT_ERRORS.has(body?.error)
    err.configError = CONFIG_ERRORS.has(body?.error)
    if (err.configError) {
      logger.error(
        { status: res.status, oauthError: body?.error },
        '[GitLabSync] token endpoint rejected the client credentials; check GITLAB_CLIENT_ID and GITLAB_CLIENT_SECRET'
      )
    }
    throw err
  }
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresIn: Number(body.expires_in) || 7200,
    scope: typeof body.scope === 'string' ? body.scope.split(' ') : [],
  }
}

export async function exchangeCode({ code, verifier }) {
  const tokens = await _postToken({
    client_id: GitlabSyncSettings.clientId,
    client_secret: GitlabSyncSettings.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: GitlabSyncSettings.redirectUri,
    code_verifier: verifier,
  })
  // Without a refresh token the link could not be kept alive, so refuse it
  if (!tokens.refreshToken) {
    const err = new Error('GitLab did not return a refresh token')
    err.code = 'gitlab_unavailable'
    throw err
  }
  return tokens
}

export async function refreshTokens(refreshToken) {
  const tokens = await _postToken({
    client_id: GitlabSyncSettings.clientId,
    client_secret: GitlabSyncSettings.clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
    redirect_uri: GitlabSyncSettings.redirectUri,
  })
  if (!tokens.refreshToken) {
    const err = new Error('GitLab did not return a rotated refresh token')
    err.code = 'gitlab_unavailable'
    throw err
  }
  return tokens
}

export async function revokeToken(token) {
  const res = await fetch(REVOKE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: GitlabSyncSettings.clientId,
      client_secret: GitlabSyncSettings.clientSecret,
      token,
    }).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`GitLab token revocation responded ${res.status}`)
}

export default {
  verifyState,
  createPkcePair,
  createState,
  buildAuthorizeUrl,
  exchangeCode,
  refreshTokens,
  revokeToken,
}
