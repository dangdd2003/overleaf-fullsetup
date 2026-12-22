import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import { ProviderError } from './ProviderError.mjs'
import { replaceTokens, requireCredentials } from './ReferencesCredentials.mjs'

// https://dev.mendeley.com/reference/topics/authorization_auth_code.html
const AUTHORIZE_URL = 'https://api.mendeley.com/oauth/authorize'
const TOKEN_URL = 'https://api.mendeley.com/oauth/token'
const TIMEOUT_MS = 15_000
// Renew slightly early, so a token does not expire during a request
const EXPIRY_MARGIN_MS = 60_000

/** @returns {{ state: string, url: string }} */
export function startAuthorization() {
  const { clientId, callbackUrl } = Settings.references.mendeley
  const state = crypto.randomBytes(24).toString('hex')
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl,
    response_type: 'code',
    scope: 'all',
    state,
  })
  return { state, url: `${AUTHORIZE_URL}?${query}` }
}

async function requestTokens(params) {
  const { clientId, clientSecret, callbackUrl } = Settings.references.mendeley
  const credentials = Buffer.from(`${clientId}:${clientSecret}`)
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials.toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ ...params, redirect_uri: callbackUrl }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) {
    // 400 invalid_grant: the refresh token was revoked or has expired
    throw new ProviderError(
      response.status === 400 || response.status === 401
        ? 'relink'
        : 'provider_error',
      'mendeley token request failed',
      { status: response.status }
    )
  }
  const body = await response.json()
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? params.refresh_token,
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
  }
}

export async function finishAuthorization(code) {
  return await requestTokens({ grant_type: 'authorization_code', code })
}

const refreshes = new Map()

const isValid = ({ expiresAt }) => expiresAt - EXPIRY_MARGIN_MS > Date.now()

async function renew(userId) {
  // Read again: an earlier refresh may have replaced the refresh token
  const { accountId, tokens } = await requireCredentials(userId, 'mendeley')
  if (isValid(tokens)) return tokens.accessToken
  const renewed = await requestTokens({
    grant_type: 'refresh_token',
    refresh_token: tokens.refreshToken,
  })
  await replaceTokens(userId, 'mendeley', accountId, renewed)
  return renewed.accessToken
}

/** The account's access token, renewed only once it has expired. */
export async function getAccessToken(userId) {
  const id = String(userId)
  const { tokens } = await requireCredentials(userId, 'mendeley')
  if (isValid(tokens)) return tokens.accessToken
  // Mendeley may rotate the refresh token, so only one refresh runs at a time
  if (!refreshes.has(id)) {
    refreshes.set(
      id,
      renew(userId).finally(() => refreshes.delete(id))
    )
  }
  return await refreshes.get(id)
}
