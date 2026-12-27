import crypto from 'node:crypto'
import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { fetchJson, fetchNothing } from '@overleaf/fetch-utils'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import {
  getGoogleDriveAdminOverride,
  hasGoogleDriveAccess,
} from './GoogleDriveAccess.mjs'
import GoogleDriveWatchManager from './GoogleDriveWatchManager.mjs'

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo'
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive'
const EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email'
const REFRESH_BUFFER_MS = 5 * 60 * 1000
const STATE_MAX_AGE_MS = 15 * 60 * 1000
const FETCH_TIMEOUT_MS = 30 * 1000

// One refresh per user at a time; concurrent callers share its result
const inFlightRefreshes = new Map()

function fail(code, status, message = code) {
  return Object.assign(new Error(message), { code, status })
}

function reconnectRequired() {
  return fail('reconnect_required', 401, 'Reconnect Google Drive')
}

function toObjectId(id) {
  return typeof id === 'string' && ObjectId.isValid(id) ? new ObjectId(id) : id
}

function findCredentials(userId) {
  return db.googleDriveUserCredentials.findOne({ user_id: toObjectId(userId) })
}

function encryptor() {
  if (!Settings.googleDriveEncryptorOptions) {
    throw fail(
      'google_drive_not_configured',
      503,
      'Google Drive token encryption secret is not configured'
    )
  }
  return new AccessTokenEncryptor(Settings.googleDriveEncryptorOptions)
}

async function encryptToken(text) {
  if (!text) return null
  return encryptor().promises.encryptJson({ token: text })
}

// Tokens stored before the switch to @overleaf/access-token-encryptor are
// `<ivHex>:<authTagHex>:<ciphertextHex>` (AES-256-GCM, key = sha256(secret)).
// They are read, then rewritten in the current format on the next refresh.
function isLegacyToken(stored) {
  return String(stored).split(':').length === 3
}

function decryptLegacyToken(stored) {
  const [ivHex, authTagHex, encryptedHex] = String(stored).split(':')
  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(authTagHex, 'hex')
  if (iv.length !== 12 || authTag.length !== 16) {
    throw fail('token_decryption_failed', 500, 'Invalid legacy encrypted token')
  }
  // Tokens linked before the module had its own secret used the session secret
  const secrets = [
    Settings.googleDrive?.tokenEncryptionSecret,
    Settings.security?.sessionSecret,
    Settings.security?.sessionSecretUpcoming,
    Settings.security?.sessionSecretFallback,
  ].filter(Boolean)
  let lastErr = null
  for (const secret of new Set(secrets)) {
    try {
      const key = crypto.createHash('sha256').update(secret).digest()
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(authTag)
      return Buffer.concat([
        decipher.update(Buffer.from(encryptedHex, 'hex')),
        decipher.final(),
      ]).toString('utf8')
    } catch (err) {
      lastErr = err
    }
  }
  throw fail('token_decryption_failed', 500, lastErr?.message)
}

async function decryptToken(stored) {
  if (isLegacyToken(stored)) return decryptLegacyToken(stored)
  const { token } = await encryptor().promises.decryptToJson(stored)
  return token
}

// Rewrites legacy-format tokens in the current format. Best effort: a token
// that cannot be read is left for the caller to report. Each write only
// applies if the stored value is unchanged, so it never overwrites a token a
// concurrent refresh just stored.
async function upgradeLegacyTokens(userId, creds) {
  for (const field of ['encryptedAccessToken', 'encryptedRefreshToken']) {
    const stored = creds[field]
    if (!stored || !isLegacyToken(stored)) continue
    try {
      const upgraded = await encryptToken(decryptLegacyToken(stored))
      await db.googleDriveUserCredentials.updateOne(
        { user_id: toObjectId(userId), [field]: stored },
        { $set: { [field]: upgraded } }
      )
      creds[field] = upgraded
    } catch (err) {
      logger.warn({ err, userId, field }, 'failed to re-encrypt legacy Google Drive token')
    }
  }
}

async function markReconnectRequired(userId) {
  await db.googleDriveUserCredentials.updateOne(
    { user_id: toObjectId(userId) },
    { $set: { reconnectRequired: true, updatedAt: new Date() } }
  )
}

// A stored token that cannot be decrypted means the user must link again
async function readStoredToken(userId, stored) {
  try {
    return await decryptToken(stored)
  } catch (err) {
    if (err.code === 'google_drive_not_configured') throw err
    logger.warn({ err, userId }, 'Google Drive token could not be decrypted')
    await markReconnectRequired(userId)
    throw reconnectRequired()
  }
}

function errorBody(err) {
  try {
    return typeof err.body === 'string' ? JSON.parse(err.body) : null
  } catch {
    return null
  }
}

async function tokenRequest(params) {
  try {
    return await fetchJson(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
  } catch (err) {
    if (errorBody(err)?.error === 'invalid_grant') {
      throw fail('invalid_grant', 400)
    }
    throw err
  }
}

/**
 * Same gate as the other integrations: the site flag, then the admin override
 * (true grants, false denies).
 */
export async function requireAccess(userId) {
  if (await hasGoogleDriveAccess(userId)) return
  throw fail('disabled_by_admin', 403, 'Google Drive sync is disabled by an administrator')
}

function oauthCredentials() {
  return {
    client_id: Settings.googleDrive?.clientId,
    client_secret: Settings.googleDrive?.clientSecret,
  }
}

/**
 * Signed CSRF state: `<userId>:<timestamp>:<nonce>.<hmacSha256>`
 */
function createOAuthState(userId, secret, timestamp = Date.now()) {
  const sec = secret || Settings.security?.sessionSecret
  if (!sec) {
    throw new Error('OAuth state generation unavailable: no security.sessionSecret configured')
  }
  const nonce = crypto.randomBytes(16).toString('hex')
  const payload = `${userId}:${timestamp}:${nonce}`
  const hmac = crypto.createHmac('sha256', sec).update(payload).digest('hex')
  return `${payload}.${hmac}`
}

function validateOAuthState(userId, state, maxAgeMs = STATE_MAX_AGE_MS) {
  const secret = Settings.security?.sessionSecret
  if (!secret || typeof state !== 'string' || !userId) return false
  const dotIndex = state.lastIndexOf('.')
  if (dotIndex === -1) return false
  const payload = state.slice(0, dotIndex)
  const parts = payload.split(':')
  if (parts.length !== 3 || parts[0] !== String(userId)) return false
  const timestamp = Number(parts[1])
  const now = Date.now()
  if (!Number.isFinite(timestamp) || now - timestamp > maxAgeMs || timestamp > now + 60000) {
    return false
  }
  const expected = Buffer.from(
    crypto.createHmac('sha256', secret).update(payload).digest('hex')
  )
  const given = Buffer.from(state.slice(dotIndex + 1))
  return given.length === expected.length && crypto.timingSafeEqual(given, expected)
}

function getAuthorizationUrl(userId) {
  const { client_id: clientId } = oauthCredentials()
  if (!clientId) {
    throw new Error('Google Drive OAuth unavailable: clientId is not configured')
  }
  const state = createOAuthState(userId)
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: Settings.googleDrive?.redirectUri || '',
    response_type: 'code',
    scope: `${DRIVE_SCOPE} ${EMAIL_SCOPE}`,
    access_type: 'offline',
    prompt: 'consent',
    state,
  })
  return { url: `${GOOGLE_AUTH_URL}?${params.toString()}`, state }
}

async function handleOAuthCallback(userId, code, state) {
  if (!validateOAuthState(userId, state)) {
    throw new Error('Invalid or expired OAuth state')
  }
  if (!code) throw new Error('Missing OAuth authorization code')
  await requireAccess(userId)
  const { client_id, client_secret } = oauthCredentials()
  if (!client_id || !client_secret) {
    throw new Error('Google Drive credentials missing in settings')
  }

  const tokens = await tokenRequest({
    code,
    ...oauthCredentials(),
    redirect_uri: Settings.googleDrive.redirectUri,
    grant_type: 'authorization_code',
  })
  const userInfo = await fetchJson(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  const now = new Date()
  const set = {
    user_id: toObjectId(userId),
    googleEmail: userInfo.email,
    googleUserId: userInfo.id,
    encryptedAccessToken: await encryptToken(tokens.access_token),
    tokenExpiry: new Date(now.getTime() + (tokens.expires_in || 3600) * 1000),
    reconnectRequired: false,
    updatedAt: now,
  }
  // Google omits the refresh token when the grant already exists: keep ours
  if (tokens.refresh_token) {
    set.encryptedRefreshToken = await encryptToken(tokens.refresh_token)
  }
  await db.googleDriveUserCredentials.updateOne(
    { user_id: toObjectId(userId) },
    { $set: set, $setOnInsert: { linkedAt: now } },
    { upsert: true }
  )
  inFlightRefreshes.delete(String(userId))
  logger.info({ userId }, 'Linked Google Drive account')

  try {
    await GoogleDriveWatchManager.ensureChannel(userId)
  } catch (err) {
    logger.warn({ err, userId }, 'could not create the Google Drive watch channel')
  }
  return { googleEmail: userInfo.email, googleUserId: userInfo.id }
}

async function doRefresh(userId) {
  const creds = await findCredentials(userId)
  if (!creds?.encryptedRefreshToken || creds.reconnectRequired) {
    throw reconnectRequired()
  }
  await upgradeLegacyTokens(userId, creds)
  const refreshToken = await readStoredToken(userId, creds.encryptedRefreshToken)
  let data
  try {
    data = await tokenRequest({
      ...oauthCredentials(),
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    })
  } catch (err) {
    if (err.code !== 'invalid_grant') throw err
    await markReconnectRequired(userId)
    throw reconnectRequired()
  }
  const update = {
    encryptedAccessToken: await encryptToken(data.access_token),
    tokenExpiry: new Date(Date.now() + (data.expires_in || 3600) * 1000),
    updatedAt: new Date(),
  }
  if (data.refresh_token) {
    update.encryptedRefreshToken = await encryptToken(data.refresh_token)
  }
  await db.googleDriveUserCredentials.updateOne(
    { user_id: toObjectId(userId) },
    { $set: update }
  )
  return data.access_token
}

/** Always makes a token request, used after Google rejected the access token. */
function refreshAccessToken(userId) {
  const key = String(userId)
  if (!inFlightRefreshes.has(key)) {
    inFlightRefreshes.set(
      key,
      doRefresh(userId).finally(() => inFlightRefreshes.delete(key))
    )
  }
  return inFlightRefreshes.get(key)
}

/** Usable without the access check: channel cleanup after access is turned off. */
async function getCleanupAccessToken(userId) {
  const creds = await findCredentials(userId)
  if (!creds?.encryptedRefreshToken || creds.reconnectRequired) {
    throw reconnectRequired()
  }
  const expiresAt = creds.tokenExpiry ? new Date(creds.tokenExpiry).getTime() : 0
  if (creds.encryptedAccessToken && expiresAt - Date.now() > REFRESH_BUFFER_MS) {
    try {
      return await decryptToken(creds.encryptedAccessToken)
    } catch (err) {
      logger.warn({ err, userId }, 'stored Google Drive access token unreadable')
    }
  }
  return refreshAccessToken(userId)
}

async function getValidAccessToken(userId) {
  await requireAccess(userId)
  return getCleanupAccessToken(userId)
}

async function revokeGrant(creds) {
  if (!creds) return
  try {
    const stored = creds.encryptedRefreshToken || creds.encryptedAccessToken
    if (!stored) return
    const token = await decryptToken(stored)
    await fetchNothing(GOOGLE_REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
  } catch (err) {
    // The local copy is removed regardless
    logger.warn({ err }, 'Failed to revoke Google Drive token')
  }
}

/**
 * Stops the watch channel, revokes the grant, removes the stored tokens and
 * cancels the account's sync state. Used by the user, admins and deletion.
 */
async function unlinkAccount(userId) {
  inFlightRefreshes.delete(String(userId))
  try {
    await GoogleDriveWatchManager.stopChannel(userId)
  } catch (err) {
    logger.warn({ err, userId }, 'failed to stop the Google Drive watch channel')
  }
  await revokeGrant(await findCredentials(userId))
  await db.googleDriveUserCredentials.deleteOne({ user_id: toObjectId(userId) })
  // Lazy: the projects module imports this one
  const { projects } = await import('./GoogleDriveProjects.mjs')
  await projects.accountUnlinked(userId)
  logger.info({ userId }, 'Unlinked Google Drive account')
  return { success: true }
}

async function isLinked(userId) {
  const turnedOff = !(await hasGoogleDriveAccess(userId))
  const creds = await findCredentials(userId)
  if (!creds?.encryptedRefreshToken) return { isLinked: false, turnedOff }
  return {
    isLinked: true,
    turnedOff,
    reconnectRequired: Boolean(creds.reconnectRequired),
    googleEmail: creds.googleEmail,
    googleUserId: creds.googleUserId,
    linkedAt: creds.linkedAt,
  }
}

const GoogleDriveOAuthManager = {
  requireAccess,
  createOAuthState,
  validateOAuthState,
  getAuthorizationUrl,
  handleOAuthCallback,
  refreshAccessToken,
  getValidAccessToken,
  getCleanupAccessToken,
  unlinkAccount,
  isLinked,
}

export default GoogleDriveOAuthManager
export {
  createOAuthState,
  validateOAuthState,
  getAuthorizationUrl,
  handleOAuthCallback,
  refreshAccessToken,
  getValidAccessToken,
  getCleanupAccessToken,
  unlinkAccount,
  isLinked,
  encryptToken,
  decryptToken,
}
