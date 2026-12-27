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

function ocsHeaders(loginName, password) {
  const auth = Buffer.from(`${loginName}:${password}`).toString('base64')
  return { Authorization: `Basic ${auth}`, 'OCS-APIREQUEST': 'true' }
}

async function hasAccess(userId, user) {
  if (!userId || !Settings.enableNextcloudSync) return false
  const override = (await getAdminOverride(user ?? userId)).nextcloudSync
  return typeof override === 'boolean' ? override : true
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
    { $set: { serverUrl, loginName, encryptedAppPassword: await encryptPassword(appPassword), reconnectRequired: false, updatedAt: now }, $unset: { remoteUserId: '' }, $setOnInsert: { linkedAt: now } },
    { upsert: true, new: true }
  )
  await revokePassword(previous)
}

// A sync that began before the account was linked again fails with the old,
// revoked password. That says nothing about the new one.
async function markReconnectRequired(userId, startedAt = new Date()) {
  await NextcloudCredentials.updateOne({ user_id: userId, updatedAt: { $not: { $gt: startedAt } } }, { $set: { reconnectRequired: true, updatedAt: new Date() } })
}

// WebDAV paths hold the user ID. The login name can be another name for the same
// user, such as an e-mail address or an LDAP attribute.
async function fetchRemoteUserId({ serverUrl, loginName }, appPassword) {
  const { body } = await GuardedHttpClient.request(`${serverUrl}/ocs/v2.php/cloud/user?format=json`, {
    headers: ocsHeaders(loginName, appPassword),
    maxBytes: 1024 * 1024,
  })
  const id = JSON.parse(body.toString('utf8')).ocs?.data?.id
  if (typeof id !== 'string' || !id) throw error('invalid_provider_response', 502, 'Invalid Nextcloud response')
  return id
}

async function session(userId) {
  await requireAccess(userId)
  const doc = await NextcloudCredentials.findOne({ user_id: userId })
  if (!doc?.encryptedAppPassword || doc.reconnectRequired) throw error('reconnect_required', 401, 'Reconnect Nextcloud')
  let appPassword
  try {
    appPassword = await decryptPassword(doc.encryptedAppPassword)
  } catch (err) {
    if (err.code === 'nextcloud_not_configured') throw err
    await markReconnectRequired(userId)
    throw error('reconnect_required', 401, 'Reconnect Nextcloud')
  }
  let { remoteUserId } = doc
  if (!remoteUserId) {
    remoteUserId = await fetchRemoteUserId(doc, appPassword)
    // Only next to the password it was read with, so a relink is never mixed up
    await NextcloudCredentials.updateOne(
      { user_id: userId, encryptedAppPassword: doc.encryptedAppPassword },
      { $set: { remoteUserId } }
    )
  }
  if (isLegacy(doc.encryptedAppPassword)) await upgradeLegacyPassword(userId, doc.encryptedAppPassword, appPassword)
  return { serverUrl: doc.serverUrl, loginName: doc.loginName, appPassword, userId: remoteUserId }
}

async function revokePassword(doc) {
  if (doc?.encryptedAppPassword) {
    try {
      const password = await decryptPassword(doc.encryptedAppPassword)
      await GuardedHttpClient.request(`${doc.serverUrl}/ocs/v2.php/core/apppassword`, {
        method: 'DELETE',
        headers: ocsHeaders(doc.loginName, password),
      })
    } catch {
      // Local credentials must be removed even when revocation fails.
    }
  }
}

async function unlink(userId) {
  // Lazy: the project module imports this one
  const { projects } = await import('./NextcloudProjects.mjs')
  await projects.accountUnlinked(userId)
  await revokePassword(await NextcloudCredentials.findOne({ user_id: userId }))
  await NextcloudCredentials.deleteOne({ user_id: userId })
}

export default { hasAccess, requireAccess, checkConfigured: encryptor, store, session, markReconnectRequired, unlink }
