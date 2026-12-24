import crypto from 'node:crypto'
import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import Settings from '@overleaf/settings'
import { getAdminOverride } from '../../../admin-user-management/app/src/AdminUserFeatures.mjs'
import GuardedHttpClient from '../../../file-sync/app/src/GuardedHttpClient.mjs'
import { NextcloudCredentials } from './models/NextcloudSyncModels.mjs'

function error(code, status, message) {
  return Object.assign(new Error(message), { code, status })
}

function encryptor() {
  const options = Settings.nextcloudSyncEncryptorOptions
  if (!options) throw error('nextcloud_not_configured', 503, 'Nextcloud encryption secret is not configured')
  return new AccessTokenEncryptor(options)
}

export async function encryptPassword(password) {
  return await encryptor().promises.encryptJson({ appPassword: password })
}

// Passwords stored before the switch to @overleaf/access-token-encryptor are
// `v1:<ivHex>:<authTagHex>:<dataHex>` (AES-256-GCM, HKDF key). They are read,
// then stored again in the current format.
function isLegacy(stored) {
  return String(stored).startsWith('v1:')
}

function decryptLegacyPassword(stored) {
  const [, iv, tag, data] = String(stored).split(':')
  const secret = Settings.nextcloudSync?.tokenEncryptionSecret
  if (!secret) throw error('nextcloud_not_configured', 503, 'Nextcloud encryption secret is not configured')
  const key = Buffer.from(crypto.hkdfSync('sha256', secret, 'nextcloud-sync', 'token-encryption', 32))
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'))
  decipher.setAuthTag(Buffer.from(tag, 'hex'))
  return Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]).toString('utf8')
}

export async function decryptPassword(stored) {
  if (isLegacy(stored)) return decryptLegacyPassword(stored)
  const { appPassword } = await encryptor().promises.decryptToJson(String(stored))
  return appPassword
}

// Best effort, and only over the value that was read, so a relink is never overwritten
async function upgradeLegacyPassword(userId, stored, appPassword) {
  try {
    await NextcloudCredentials.updateOne(
      { user_id: userId, encryptedAppPassword: stored },
      { $set: { encryptedAppPassword: await encryptPassword(appPassword) } }
    )
  } catch {
    // Read again in the legacy format next time
  }
}

async function hasAccess(userId, user) {
  if (!userId || !Settings.enableNextcloudSync) return false
  return (await getAdminOverride(user ?? userId)).nextcloudSync !== false
}

async function requireAccess(userId) {
  if (!(await hasAccess(userId))) throw error('disabled_by_admin', 403, 'Nextcloud sync is disabled by an administrator')
}

async function store(userId, { serverUrl, loginName, appPassword }) {
  await requireAccess(userId)
  const now = new Date()
  const previous = await NextcloudCredentials.findOne({ user_id: userId })
  await NextcloudCredentials.findOneAndUpdate(
    { user_id: userId },
    { $set: { serverUrl, loginName, encryptedAppPassword: await encryptPassword(appPassword), reconnectRequired: false, updatedAt: now }, $setOnInsert: { linkedAt: now } },
    { upsert: true, new: true }
  )
  await revokePassword(previous)
}

async function markReconnectRequired(userId) {
  await NextcloudCredentials.updateOne({ user_id: userId }, { $set: { reconnectRequired: true, updatedAt: new Date() } })
}

async function session(userId) {
  await requireAccess(userId)
  const doc = await NextcloudCredentials.findOne({ user_id: userId })
  if (!doc?.encryptedAppPassword || doc.reconnectRequired) throw error('reconnect_required', 401, 'Reconnect Nextcloud')
  try {
    const appPassword = await decryptPassword(doc.encryptedAppPassword)
    if (isLegacy(doc.encryptedAppPassword)) await upgradeLegacyPassword(userId, doc.encryptedAppPassword, appPassword)
    return { serverUrl: doc.serverUrl, loginName: doc.loginName, appPassword }
  } catch (err) {
    if (err.code === 'nextcloud_not_configured') throw err
    await markReconnectRequired(userId)
    throw error('reconnect_required', 401, 'Reconnect Nextcloud')
  }
}

async function revokePassword(doc) {
  if (doc?.encryptedAppPassword) {
    try {
      const password = await decryptPassword(doc.encryptedAppPassword)
      const auth = Buffer.from(`${doc.loginName}:${password}`).toString('base64')
      await GuardedHttpClient.request(`${doc.serverUrl}/ocs/v2.php/core/apppassword`, {
        method: 'DELETE',
        headers: { Authorization: `Basic ${auth}`, 'OCS-APIREQUEST': 'true' },
      })
    } catch {
      // Local credentials must be removed even when revocation fails.
    }
  }
}

async function unlink(userId) {
  await revokePassword(await NextcloudCredentials.findOne({ user_id: userId }))
  await NextcloudCredentials.deleteOne({ user_id: userId })
}

export default { hasAccess, requireAccess, checkConfigured: encryptor, store, session, markReconnectRequired, unlink }
