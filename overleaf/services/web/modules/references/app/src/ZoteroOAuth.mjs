import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import { ProviderError } from './ProviderError.mjs'

// Zotero only offers OAuth 1.0a, used once to obtain an API key:
// https://www.zotero.org/support/dev/web_api/v3/oauth
const REQUEST_URL = 'https://www.zotero.org/oauth/request'
const AUTHORIZE_URL = 'https://www.zotero.org/oauth/authorize'
const ACCESS_URL = 'https://www.zotero.org/oauth/access'
const TIMEOUT_MS = 15_000

// RFC 3986, stricter than encodeURIComponent
const encode = value =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )

/** HMAC-SHA1 signature of an OAuth 1.0a request (RFC 5849, section 3.4) */
export function sign({ method, url, params, clientSecret, tokenSecret = '' }) {
  const normalized = Object.entries(params)
    .map(([name, value]) => [encode(name), encode(value)])
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1))
    .map(pair => pair.join('='))
    .join('&')
  return crypto
    .createHmac('sha1', `${encode(clientSecret)}&${encode(tokenSecret)}`)
    .update([method.toUpperCase(), encode(url), encode(normalized)].join('&'))
    .digest('base64')
}

async function post(url, extra, tokenSecret) {
  const { clientKey, clientSecret } = Settings.references.zotero
  const params = {
    oauth_consumer_key: clientKey,
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_version: '1.0',
    ...extra,
  }
  params.oauth_signature = sign({
    method: 'POST',
    url,
    params,
    clientSecret,
    tokenSecret,
  })
  const header = Object.entries(params)
    .map(([name, value]) => `${encode(name)}="${encode(value)}"`)
    .join(', ')
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `OAuth ${header}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new ProviderError('provider_error', 'zotero oauth request failed', {
      status: response.status,
    })
  }
  return new URLSearchParams(await response.text())
}

/** @returns {Promise<{ token: string, secret: string, url: string }>} */
export async function startAuthorization() {
  const result = await post(REQUEST_URL, {
    oauth_callback: Settings.references.zotero.callbackUrl,
  })
  const token = result.get('oauth_token')
  const secret = result.get('oauth_token_secret')
  if (!token || !secret) {
    throw new ProviderError('provider_error', 'zotero sent no request token')
  }
  // A read-only key for the personal library and all groups
  const query = new URLSearchParams({
    oauth_token: token,
    name: Settings.appName,
    library_access: '1',
    notes_access: '0',
    write_access: '0',
    all_groups: 'read',
  })
  return { token, secret, url: `${AUTHORIZE_URL}?${query}` }
}

/** @returns {Promise<{ accountId: string, tokens: { apiKey: string } }>} */
export async function finishAuthorization({ token, secret, verifier }) {
  const result = await post(
    ACCESS_URL,
    { oauth_token: token, oauth_verifier: verifier },
    secret
  )
  const apiKey = result.get('oauth_token_secret')
  const accountId = result.get('userID')
  if (!apiKey || !/^\d+$/.test(accountId ?? '')) {
    throw new ProviderError('provider_error', 'zotero sent no API key')
  }
  return { accountId, tokens: { apiKey } }
}
