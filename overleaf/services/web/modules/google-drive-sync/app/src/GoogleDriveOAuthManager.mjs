import { hasGoogleDriveAccess } from './GoogleDriveAccess.mjs'
import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import OError from '@overleaf/o-error'
import { fetchJson, fetchNothing } from '@overleaf/fetch-utils'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import GoogleDriveWatchManager from './GoogleDriveWatchManager.mjs'
import GoogleDriveBulkSyncManager from './GoogleDriveBulkSyncManager.mjs'

async function assertAccess(userId) {
  if (await hasGoogleDriveAccess(userId)) return
  const err = new OError('Google Drive sync is disabled by an administrator', {
    userId,
  })
  err.code = 'disabled_by_admin'
  err.status = 403
  throw err
}

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo'
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

const DEFAULT_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ')

const REFRESH_BUFFER_MS = 5 * 60 * 1000 // 5 minutes
const STATE_MAX_AGE_MS = 15 * 60 * 1000 // 15 minutes
const OAUTH_FETCH_TIMEOUT_MS = 30_000

const _inFlightRefreshes = new Map()

class GoogleDriveDecryptionError extends OError {
  constructor(message, info) {
    super(message || 'Failed to decrypt token', info)
    this.name = 'GoogleDriveDecryptionError'
    this.code = 'token_decryption_failed'
  }
}

function _encryptor() {
  if (!Settings.googleDriveEncryptorOptions) {
    throw new OError(
      'Google Drive token encryption unavailable: GOOGLE_DRIVE_TOKEN_ENCRYPTION_SECRET is not configured'
    )
  }
  return new AccessTokenEncryptor(Settings.googleDriveEncryptorOptions)
}

// Tokens stored before the switch to @overleaf/access-token-encryptor are
// `<ivHex>:<authTagHex>:<ciphertextHex>` (AES-256-GCM, key = sha256(secret)).
// They are only read, then rewritten in the current format on next use.
function _isLegacyToken(encryptedText) {
  return encryptedText.split(':').length === 3
}

function _decryptLegacyToken(encryptedText) {
  const [ivHex, authTagHex, encryptedHex] = encryptedText.split(':')
  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(authTagHex, 'hex')
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new GoogleDriveDecryptionError('Invalid legacy encrypted token')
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
  throw new GoogleDriveDecryptionError(
    'Failed to decrypt legacy token: authentication tag verification failed',
    { cause: lastErr }
  )
}

/**
 * Safely converts string / ObjectId to an ObjectId instance if valid.
 *
 * @param {string|ObjectId} id
 * @returns {ObjectId|string}
 */
function _toObjectId(id) {
  if (!id) return null
  if (typeof id === 'object' && id._bsontype === 'ObjectID') {
    return id
  }
  if (typeof id === 'string' && ObjectId?.isValid?.(id)) {
    try {
      return new ObjectId(id)
    } catch {
      return id
    }
  }
  return id
}

/**
 * Encrypts a token with @overleaf/access-token-encryptor.
 *
 * @param {string} text Plaintext to encrypt
 * @returns {Promise<string|null>} Encrypted string or null if text is falsy
 */
async function encryptToken(text) {
  if (!text) return null
  return await _encryptor().promises.encryptJson({ token: text })
}

/**
 * Decrypts a token in the current format, or in the legacy format.
 *
 * @param {string} encryptedText Encrypted string
 * @returns {Promise<string|null>} Decrypted string or null if encryptedText is falsy
 */
async function decryptToken(encryptedText) {
  if (!encryptedText) return null
  if (_isLegacyToken(encryptedText)) return _decryptLegacyToken(encryptedText)
  const { promises } = _encryptor()
  try {
    const { token } = await promises.decryptToJson(encryptedText)
    return token
  } catch (err) {
    throw new GoogleDriveDecryptionError('Failed to decrypt token', {
      cause: err,
    })
  }
}

/**
 * Rewrites legacy-format tokens in the current format. Best effort: a token
 * that cannot be read is left for the caller to report. Each write only
 * applies if the stored value is unchanged, so it never overwrites a token a
 * concurrent refresh just stored.
 *
 * @param {ObjectId|string} userObjectId
 * @param {Object} creds Credentials document, updated in place
 */
async function _upgradeLegacyTokens(userObjectId, creds) {
  for (const field of ['encryptedAccessToken', 'encryptedRefreshToken']) {
    const stored = creds[field]
    if (!stored || !_isLegacyToken(stored)) continue
    try {
      const upgraded = await encryptToken(_decryptLegacyToken(stored))
      await db.googleDriveUserCredentials.updateOne(
        { user_id: userObjectId, [field]: stored },
        { $set: { [field]: upgraded } }
      )
      creds[field] = upgraded
    } catch (err) {
      logger.warn(
        { err, userId: userObjectId, field },
        'Failed to re-encrypt legacy Google Drive token'
      )
    }
  }
}

/**
 * Decrypts the first of the given encrypted tokens that can be decrypted.
 * Used where any one usable token is enough, such as revocation.
 *
 * @param {Array<string|null|undefined>} encryptedValues
 * @param {string} userId
 * @returns {Promise<string|null>}
 */
async function _decryptFirstAvailable(encryptedValues, userId) {
  for (const encrypted of encryptedValues) {
    if (!encrypted) continue
    try {
      return await decryptToken(encrypted)
    } catch (err) {
      logger.warn(
        { err, userId },
        'Failed to decrypt token for revocation during unlink'
      )
    }
  }
  return null
}

/**
 * Creates a signed CSRF state parameter for OAuth authorization.
 * Format: `<userId>:<timestamp>:<nonce>.<hmacSha256>`
 *
 * @param {string} userId
 * @param {string} [secret]
 * @param {number} [timestamp]
 * @returns {string} Signed state string
 */
function createOAuthState(userId, secret, timestamp = Date.now()) {
  const sec = secret || Settings.security?.sessionSecret
  if (!sec) {
    throw new OError(
      'OAuth state generation unavailable: no security.sessionSecret configured'
    )
  }
  const nonce = crypto.randomBytes(16).toString('hex')
  const payload = `${userId}:${timestamp}:${nonce}`
  const hmac = crypto.createHmac('sha256', sec).update(payload).digest('hex')
  return `${payload}.${hmac}`
}

/**
 * Validates a signed OAuth state parameter against a userId.
 *
 * @param {string} userId
 * @param {string} state
 * @param {number} [maxAgeMs]
 * @returns {boolean}
 */
function validateOAuthState(userId, state, maxAgeMs = STATE_MAX_AGE_MS) {
  const secret = Settings.security?.sessionSecret
  if (!secret || !state || typeof state !== 'string' || !userId) {
    return false
  }

  const dotIndex = state.lastIndexOf('.')
  if (dotIndex === -1) return false

  const payload = state.slice(0, dotIndex)
  const sig = state.slice(dotIndex + 1)

  const parts = payload.split(':')
  if (parts.length !== 3) return false

  const [stateUserId, timestampStr] = parts
  if (stateUserId !== String(userId)) return false

  const timestamp = Number(timestampStr)
  const now = Date.now()
  if (
    !Number.isFinite(timestamp) ||
    now - timestamp > maxAgeMs ||
    timestamp > now + 60000
  ) {
    return false
  }

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex')

  const sigBuf = Buffer.from(sig, 'hex')
  const expectedBuf = Buffer.from(expectedSig, 'hex')
  if (sigBuf.length !== expectedBuf.length) return false

  return crypto.timingSafeEqual(sigBuf, expectedBuf)
}

/**
 * Builds the Google OAuth2 authorization consent URL.
 *
 * @param {string} userId
 * @returns {{ url: string, state: string }}
 */
function getAuthorizationUrl(userId) {
  const clientId = Settings.googleDrive?.clientId
  if (!clientId) {
    throw new OError(
      'Google Drive OAuth unavailable: clientId is not configured in Settings.googleDrive'
    )
  }

  const state = createOAuthState(userId)
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: Settings.googleDrive?.redirectUri || '',
    response_type: 'code',
    scope: DEFAULT_SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    state,
  })

  return {
    url: `${GOOGLE_AUTH_URL}?${params.toString()}`,
    state,
  }
}

/**
 * Handles OAuth callback by validating state, exchanging auth code for tokens,
 * fetching user info, encrypting tokens, and saving credentials in MongoDB.
 *
 * @param {string} userId
 * @param {string} code
 * @param {string} state
 * @returns {Promise<{ googleEmail: string, googleUserId: string }>}
 */
async function handleOAuthCallback(userId, code, state) {
  if (!validateOAuthState(userId, state)) {
    throw new OError('Invalid or expired OAuth state')
  }

  if (!code) {
    throw new OError('Missing OAuth authorization code')
  }

  await assertAccess(userId)

  const clientId = Settings.googleDrive?.clientId
  const clientSecret = Settings.googleDrive?.clientSecret
  const redirectUri = Settings.googleDrive?.redirectUri

  if (!clientId || !clientSecret) {
    throw new OError(
      'Google Drive credentials missing in settings (clientId or clientSecret)'
    )
  }

  const tokenParams = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  })

  const tokenData = await fetchJson(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenParams.toString(),
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  })

  const userInfo = await fetchJson(GOOGLE_USERINFO_URL, {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
    },
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  })

  const encryptedAccessToken = await encryptToken(tokenData.access_token)
  let encryptedRefreshToken = tokenData.refresh_token
    ? await encryptToken(tokenData.refresh_token)
    : null

  const userObjectId = _toObjectId(userId)

  // If refresh_token was omitted (e.g. re-auth without prompt), retain existing refresh token
  if (!encryptedRefreshToken) {
    const existing = await db.googleDriveUserCredentials.findOne({
      user_id: userObjectId,
    })
    if (existing?.encryptedRefreshToken) {
      encryptedRefreshToken = existing.encryptedRefreshToken
    }
  }

  const expiresIn = tokenData.expires_in || 3600
  const tokenExpiry = new Date(Date.now() + expiresIn * 1000)

  const updateDoc = {
    $set: {
      user_id: userObjectId,
      googleEmail: userInfo.email,
      googleUserId: userInfo.id,
      encryptedAccessToken,
      tokenExpiry,
      updatedAt: new Date(),
    },
    $setOnInsert: {
      linkedAt: new Date(),
    },
  }

  if (encryptedRefreshToken) {
    updateDoc.$set.encryptedRefreshToken = encryptedRefreshToken
  }

  await db.googleDriveUserCredentials.updateOne(
    { user_id: userObjectId },
    updateDoc,
    { upsert: true }
  )
  _inFlightRefreshes.delete(String(userId))

  logger.info(
    { userId, googleEmail: userInfo.email },
    'Linked Google Drive account'
  )

  // Best-effort channel creation
  try {
    await GoogleDriveWatchManager.ensureChannel(userId)
  } catch (chanErr) {
    logger.warn(
      { err: chanErr, userId },
      'failed to establish initial push notification channel during link'
    )
  }

  return {
    googleEmail: userInfo.email,
    googleUserId: userInfo.id,
  }
}

async function _refreshAccessToken(userId, userObjectId, creds) {
  if (!creds.encryptedRefreshToken) {
    throw new OError(
      'No refresh token available to refresh Google Drive access token',
      { userId }
    )
  }

  const refreshToken = await decryptToken(creds.encryptedRefreshToken)
  const clientId = Settings.googleDrive?.clientId
  const clientSecret = Settings.googleDrive?.clientSecret

  const refreshParams = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  })

  const refreshData = await fetchJson(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: refreshParams.toString(),
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  })

  const newEncryptedAccessToken = await encryptToken(refreshData.access_token)
  const expiresIn = refreshData.expires_in || 3600
  const newTokenExpiry = new Date(Date.now() + expiresIn * 1000)

  const update = {
    $set: {
      encryptedAccessToken: newEncryptedAccessToken,
      tokenExpiry: newTokenExpiry,
      updatedAt: new Date(),
    },
  }

  if (refreshData.refresh_token) {
    update.$set.encryptedRefreshToken = await encryptToken(
      refreshData.refresh_token
    )
  }

  await db.googleDriveUserCredentials.updateOne(
    { user_id: userObjectId },
    update
  )

  return refreshData.access_token
}

/**
 * Retrieves a valid, decrypted access token for a user, automatically refreshing
 * the token if it is expired or expiring within 5 minutes.
 *
 * @param {string} userId
 * @returns {Promise<string>} Decrypted access token
 */
async function getValidAccessToken(userId) {
  await assertAccess(userId)
  return getCleanupAccessToken(userId)
}

// Only channel cleanup may use credentials after access was turned off.
async function getCleanupAccessToken(userId) {
  const userKey = String(userId)
  if (_inFlightRefreshes.has(userKey)) {
    return _inFlightRefreshes.get(userKey)
  }

  const userObjectId = _toObjectId(userId)
  const creds = await db.googleDriveUserCredentials.findOne({
    user_id: userObjectId,
  })

  if (!creds || !creds.encryptedAccessToken) {
    throw new OError('Google Drive account not linked for user', { userId })
  }

  await _upgradeLegacyTokens(userObjectId, creds)

  const now = Date.now()
  const expiryTime = creds.tokenExpiry
    ? new Date(creds.tokenExpiry).getTime()
    : 0
  const isExpiring = !creds.tokenExpiry || expiryTime - now < REFRESH_BUFFER_MS

  if (!isExpiring) {
    return await decryptToken(creds.encryptedAccessToken)
  }

  if (_inFlightRefreshes.has(userKey)) {
    return _inFlightRefreshes.get(userKey)
  }

  const refreshPromise = _refreshAccessToken(
    userId,
    userObjectId,
    creds
  ).finally(() => {
    if (_inFlightRefreshes.get(userKey) === refreshPromise) {
      _inFlightRefreshes.delete(userKey)
    }
  })
  _inFlightRefreshes.set(userKey, refreshPromise)
  return refreshPromise
}

/**
 * Unlinks a user's Google Drive account by revoking credentials and deleting
 * their record from the database.
 *
 * @param {string} userId
 * @returns {Promise<{ success: boolean }>}
 */
async function unlinkAccount(userId) {
  _inFlightRefreshes.delete(String(userId))
  const userObjectId = _toObjectId(userId)
  try {
    await GoogleDriveWatchManager.stopChannel(userId)
  } catch (chanErr) {
    logger.warn(
      { err: chanErr, userId },
      'failed to stop push notification channel during unlink'
    )
  }

  // Stopping the channel may refresh and rotate the stored grant.
  const creds = await db.googleDriveUserCredentials.findOne({
    user_id: userObjectId,
  })

  if (creds) {
    // Revoking a refresh token revokes the whole grant, including every access
    // token minted from it. Revoking only the access token would leave the
    // refresh token usable at Google after unlink, so it is preferred.
    const tokenToRevoke = await _decryptFirstAvailable(
      [creds.encryptedRefreshToken, creds.encryptedAccessToken],
      userId
    )

    if (tokenToRevoke) {
      try {
        // The token travels in the form body, never the URL, so it cannot
        // leak into request logs or error messages.
        await fetchNothing(GOOGLE_REVOKE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: tokenToRevoke }).toString(),
          signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
        })
      } catch (err) {
        logger.warn(
          { err, userId },
          'Failed to revoke Google Drive OAuth token during unlink'
        )
      }
    }
  }



  await db.googleDriveUserCredentials.deleteOne({ user_id: userObjectId })
  await db.googleDriveProjectStates?.deleteMany?.({ userId: userObjectId })

  // Queued bulk and import jobs would otherwise keep failing folder by folder
  // against credentials that no longer exist.
  await GoogleDriveBulkSyncManager.cancelActiveJobs(userObjectId)
  const now = new Date()
  await db.googleDriveImportJobs.updateMany(
    { userId: userObjectId, active: true },
    {
      $set: { status: 'cancelled', finishedAt: now, updatedAt: now },
      $unset: { active: '', leaseExpiresAt: '' },
    }
  )

  logger.info({ userId }, 'Unlinked Google Drive account')

  return { success: true }
}

/**
 * Checks whether a user has linked their Google Drive account.
 *
 * @param {string} userId
 * @returns {Promise<{ isLinked: boolean, googleEmail?: string, googleUserId?: string, linkedAt?: Date }>}
 */
async function isLinked(userId) {
  const userObjectId = _toObjectId(userId)
  const turnedOff = !(await hasGoogleDriveAccess(userId))
  const creds = await db.googleDriveUserCredentials.findOne({
    user_id: userObjectId,
  })

  if (!creds || !creds.encryptedAccessToken) {
    return {
      isLinked: false,
      turnedOff,
    }
  }

  try {
    await decryptToken(creds.encryptedAccessToken)
    return {
      isLinked: true,
      turnedOff,
      ...(creds.skippedFolders?.length ? { skippedFolders: creds.skippedFolders } : {}),
      googleEmail: creds.googleEmail,
      googleUserId: creds.googleUserId,
      linkedAt: creds.linkedAt,
    }
  } catch (err) {
    logger.warn(
      { err, userId },
      'Google Drive token decryption failed; re-authentication required'
    )
    return {
      isLinked: false,
      turnedOff,
      needsReauth: true,
      error: 'token_decryption_failed',
      googleEmail: creds.googleEmail,
      googleUserId: creds.googleUserId,
      linkedAt: creds.linkedAt,
    }
  }
}

const GoogleDriveOAuthManager = {
  GoogleDriveDecryptionError,
  encryptToken,
  decryptToken,
  createOAuthState,
  validateOAuthState,
  getAuthorizationUrl,
  handleOAuthCallback,
  getValidAccessToken,
  getCleanupAccessToken,
  unlinkAccount,
  isLinked,
}

export default GoogleDriveOAuthManager
export {
  GoogleDriveDecryptionError,
  encryptToken,
  decryptToken,
  createOAuthState,
  validateOAuthState,
  getAuthorizationUrl,
  handleOAuthCallback,
  getValidAccessToken,
  getCleanupAccessToken,
  unlinkAccount,
  isLinked,
}
