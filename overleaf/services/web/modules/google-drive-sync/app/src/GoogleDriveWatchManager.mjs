import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { createDriveClient } from './GoogleDriveClient.mjs'

// A channel that expires sooner than this is replaced
const CHANNEL_RENEW_THRESHOLD_MS = 24 * 60 * 60 * 1000
const CHANNEL_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000

function toObjectId(id) {
  return typeof id === 'string' && ObjectId.isValid(id) ? new ObjectId(id) : id
}

function findCredentials(userId) {
  return db.googleDriveUserCredentials.findOne({ user_id: toObjectId(userId) })
}

// The channel token is an HMAC of the user id, so a webhook can be checked
// without a database lookup. Fails closed when no secret is configured.
function deriveChannelToken(userId) {
  const secret =
    Settings.googleDrive?.tokenEncryptionSecret ||
    Settings.security?.sessionSecret
  if (!secret) {
    throw new Error('Google Drive webhook token unavailable: no secret configured')
  }
  return crypto.createHmac('sha256', secret).update(String(userId)).digest('hex')
}

/**
 * Keeps one push channel per user while the module has a webhook URL.
 * A channel has a fixed lifetime, so it is replaced when close to expiry.
 */
async function ensureChannel(userId) {
  const webhookUrl = Settings.googleDrive?.webhookUrl
  if (!webhookUrl) return { skipped: 'no-webhook-url' }
  const creds = await findCredentials(userId)
  if (!creds?.encryptedRefreshToken) return { skipped: 'unlinked' }
  const expiresAt = creds.watchExpiresAt ? new Date(creds.watchExpiresAt).getTime() : 0
  if (creds.watchChannelId && expiresAt - Date.now() > CHANNEL_RENEW_THRESHOLD_MS) {
    return { reused: true }
  }

  const drive = createDriveClient(userId)
  const pageToken = await drive.startPageToken()
  if (creds.watchChannelId && creds.watchResourceId) {
    try {
      await drive.stopChannel({ id: creds.watchChannelId, resourceId: creds.watchResourceId })
    } catch (err) {
      logger.warn({ err, userId }, 'could not stop the old Google Drive channel')
    }
  }

  const channelId = crypto.randomUUID()
  const token = deriveChannelToken(userId)
  const watch = await drive.watchChanges(pageToken, {
    id: channelId,
    type: 'web_hook',
    address: webhookUrl,
    token,
  })
  const watchExpiresAt = watch.expiration
    ? new Date(Number(watch.expiration))
    : new Date(Date.now() + CHANNEL_LIFETIME_MS)
  await db.googleDriveUserCredentials.updateOne(
    { user_id: toObjectId(userId) },
    {
      $set: {
        watchChannelId: channelId,
        watchResourceId: watch.resourceId,
        watchChannelToken: token,
        watchExpiresAt,
        updatedAt: new Date(),
      },
    }
  )
  logger.info({ userId, channelId }, 'established a Google Drive watch channel')
  return { success: true, channelId }
}

/** Stops the channel at Google and forgets it. Best effort at Google. */
async function stopChannel(userId) {
  const creds = await findCredentials(userId)
  if (!creds?.watchChannelId || !creds.watchResourceId) {
    return { skipped: 'no-active-channel' }
  }
  try {
    await createDriveClient(userId).stopChannel({
      id: creds.watchChannelId,
      resourceId: creds.watchResourceId,
    })
  } catch (err) {
    logger.warn({ err, userId }, 'could not stop the Google Drive channel at Google')
  }
  await db.googleDriveUserCredentials.updateOne(
    { user_id: toObjectId(userId) },
    {
      $unset: {
        watchChannelId: '',
        watchResourceId: '',
        watchChannelToken: '',
        watchExpiresAt: '',
      },
    }
  )
  return { success: true }
}

const GoogleDriveWatchManager = {
  deriveChannelToken,
  ensureChannel,
  stopChannel,
}

export default GoogleDriveWatchManager
export { GoogleDriveWatchManager, CHANNEL_RENEW_THRESHOLD_MS, deriveChannelToken, ensureChannel, stopChannel }
