import crypto from 'node:crypto'
import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import Settings from '@overleaf/settings'
import { getAdminOverride } from '../../../admin-user-management/app/src/AdminUserFeatures.mjs'
import { DropboxSyncUserCredentials } from './models/DropboxSyncModels.mjs'
import * as OAuth from './DropboxOAuthManager.mjs'
import DropboxClient from './DropboxClient.mjs'

// Refresh well before expiry so a sync never starts with a token about to lapse
const REFRESH_EARLY_MS = 5 * 60 * 1000
const DEFAULT_EXPIRES_IN_SECONDS = 4 * 60 * 60

const inFlightRefreshes = new Map()

function httpError(code, status, message) {
  const err = new Error(message)
  err.code = code
  err.status = status
  return err
}

function reconnectRequired() {
  return httpError('reconnect_required', 401, 'Reconnect Dropbox')
}

// Tokens are encrypted with @overleaf/access-token-encryptor. The secret comes from
// DROPBOX_TOKEN_ENCRYPTION_SECRET; without it, linking is refused rather than
// storing tokens unprotected.
function encryptor() {
  if (!Settings.dropboxSyncEncryptorOptions) {
    throw httpError(
      'dropbox_not_configured',
      503,
      'Dropbox token encryption secret is not configured'
    )
  }
  return new AccessTokenEncryptor(Settings.dropboxSyncEncryptorOptions)
}

export async function encryptToken(plaintext) {
  if (!plaintext) return null
  return await encryptor().promises.encryptJson({ token: plaintext })
}

// Tokens stored before the switch to @overleaf/access-token-encryptor are
// `v1:<ivHex>:<authTagHex>:<dataHex>` (AES-256-GCM, HKDF key). They are only
// read; the next refresh stores them in the current format.
function isLegacyToken(stored) {
  return String(stored).startsWith('v1:')
}

function decryptLegacyToken(stored) {
  const [, ivHex, tagHex, dataHex] = String(stored).split(':')
  const secret = Settings.dropboxSync?.tokenEncryptionSecret
  if (!secret) {
    throw httpError(
      'dropbox_not_configured',
      503,
      'Dropbox token encryption secret is not configured'
    )
  }
  const key = Buffer.from(
    crypto.hkdfSync('sha256', secret, 'dropbox-sync', 'token-encryption', 32)
  )
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivHex, 'hex')
  )
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'))
  return Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]).toString('utf8')
}

export async function decryptToken(stored) {
  if (isLegacyToken(stored)) return decryptLegacyToken(stored)
  const { token } = await encryptor().promises.decryptToJson(String(stored))
  return token
}

/**
 * Same gate as GitHub sync: the site flag, then the admin override (true grants,
 * false denies).
 */
export async function hasAccess(userId, user) {
  if (!userId || !Settings.enableDropboxSync) return false
  const override = (await getAdminOverride(user ?? userId)).dropboxSync
  return typeof override === 'boolean' ? override : true
}

export async function requireAccess(userId) {
  if (!(await hasAccess(userId))) {
    throw httpError(
      'disabled_by_admin',
      403,
      'Dropbox sync is disabled by an administrator'
    )
  }
}

export function getCredentials(userId) {
  return DropboxSyncUserCredentials.findOne({ user_id: userId })
}

export async function storeCredentials(
  userId,
  { accountId, email, displayName, accessToken, refreshToken, expiresIn, scope }
) {
  await requireAccess(userId)
  const now = new Date()
  const previous = await getCredentials(userId)
  const saved = await DropboxSyncUserCredentials.findOneAndUpdate(
    { user_id: userId },
    {
      $set: {
        user_id: userId,
        dropboxAccountId: accountId,
        dropboxEmail: email,
        dropboxDisplayName: displayName,
        encryptedAccessToken: await encryptToken(accessToken),
        encryptedRefreshToken: await encryptToken(refreshToken),
        accessTokenExpiresAt: new Date(
          now.getTime() + (expiresIn || DEFAULT_EXPIRES_IN_SECONDS) * 1000
        ),
        scope,
        reconnectRequired: false,
        lastUsedAt: now,
        updatedAt: now,
      },
      $setOnInsert: { linkedAt: now },
    },
    { upsert: true, new: true }
  )
  await revokeGrant(previous)
  return saved
}

async function markReconnectRequired(userId) {
  await DropboxSyncUserCredentials.updateOne(
    { user_id: userId },
    { $set: { reconnectRequired: true, updatedAt: new Date() } }
  )
}

// One refresh per user at a time. Concurrent callers share the result.
function refreshStoredToken(userId, identity) {
  const key = `${userId}:${identity ?? ''}`
  if (!inFlightRefreshes.has(key)) {
    inFlightRefreshes.set(
      key,
      doRefresh(userId, identity).finally(() => inFlightRefreshes.delete(key))
    )
  }
  return inFlightRefreshes.get(key)
}

async function doRefresh(userId, identity) {
  const doc = await getCredentials(userId)
  if (!doc?.encryptedRefreshToken || doc.reconnectRequired || (identity && identity !== doc.dropboxAccountId)) {
    throw reconnectRequired()
  }
  let refreshToken
  try {
    refreshToken = await decryptToken(doc.encryptedRefreshToken)
  } catch (err) {
    if (err.code === 'dropbox_not_configured') throw err
    await markReconnectRequired(userId)
    throw reconnectRequired()
  }
  let tokens
  try {
    tokens = await OAuth.refreshAccessToken(refreshToken)
  } catch (err) {
    // Only invalid_grant means the user must reconnect. Outages and rate limits are
    // transient and must not lock the account.
    if (err.code === 'reconnect_required') {
      await markReconnectRequired(userId)
      throw reconnectRequired()
    }
    throw err
  }
  const now = new Date()
  const update = {
    encryptedAccessToken: await encryptToken(tokens.access_token),
    accessTokenExpiresAt: new Date(
      now.getTime() + (tokens.expires_in || DEFAULT_EXPIRES_IN_SECONDS) * 1000
    ),
    lastUsedAt: now,
    updatedAt: now,
  }
  // Dropbox does not rotate refresh tokens by default; store one if it arrives,
  // else store a legacy one again in the current format
  if (tokens.refresh_token || isLegacyToken(doc.encryptedRefreshToken)) {
    update.encryptedRefreshToken = await encryptToken(
      tokens.refresh_token || refreshToken
    )
  }
  const result = await DropboxSyncUserCredentials.updateOne(
    { user_id: userId, encryptedRefreshToken: doc.encryptedRefreshToken }, { $set: update }
  )
  if (result?.matchedCount === 0) throw reconnectRequired()
  return tokens.access_token
}

/** Returns a token that is valid for at least REFRESH_EARLY_MS, refreshing if needed. */
export async function getAccessToken(userId, identity) {
  await requireAccess(userId)
  const doc = await getCredentials(userId)
  if (!doc?.encryptedRefreshToken || doc.reconnectRequired || (identity && identity !== doc.dropboxAccountId)) {
    throw reconnectRequired()
  }
  const expiresAt = doc.accessTokenExpiresAt?.getTime() ?? 0
  if (doc.encryptedAccessToken && expiresAt - Date.now() > REFRESH_EARLY_MS) {
    try {
      return await decryptToken(doc.encryptedAccessToken)
    } catch (err) {
      if (err.code === 'dropbox_not_configured') throw err
      // An unreadable access token is replaced from the refresh token
    }
  }
  return refreshStoredToken(userId, identity)
}

/** Client for one user; a 401 from Dropbox forces one refresh through this path. */
export function createClientForUser(userId, identity) {
  const cfg = Settings.dropboxSync
  return new DropboxClient({
    apiBase: cfg.apiBase,
    contentBase: cfg.contentBase,
    getAccessToken: () => getAccessToken(userId, identity),
    refreshAccessToken: () => refreshStoredToken(userId, identity),
  })
}

export async function touch(userId) {
  await DropboxSyncUserCredentials.updateOne(
    { user_id: userId },
    { $set: { lastUsedAt: new Date() } }
  )
}

/**
 * Best effort. Dropbox revokes the whole grant, but only through a valid access
 * token, so an expired one is refreshed first.
 */
async function revokeGrant(doc) {
  if (!doc?.encryptedAccessToken) return
  try {
    const expired = !(doc.accessTokenExpiresAt?.getTime() > Date.now())
    const accessToken =
      expired && doc.encryptedRefreshToken
        ? (await OAuth.refreshAccessToken(await decryptToken(doc.encryptedRefreshToken))).access_token
        : await decryptToken(doc.encryptedAccessToken)
    await OAuth.revokeAccessToken(accessToken)
  } catch {
    // The local copy is removed or replaced regardless
  }
}

/** Revokes the grant (best effort), then removes the stored tokens. */
export async function deleteCredentials(userId) {
  // Lazy: the project module imports this one
  const { projects } = await import('./DropboxProjects.mjs')
  await projects.accountUnlinked(userId)
  await revokeGrant(await getCredentials(userId))
  await DropboxSyncUserCredentials.deleteOne({ user_id: userId })
}

const DropboxCredentialsManager = {
  hasAccess,
  requireAccess,
  getCredentials,
  storeCredentials,
  getAccessToken,
  createClientForUser,
  touch,
  deleteCredentials,
}

export default DropboxCredentialsManager
