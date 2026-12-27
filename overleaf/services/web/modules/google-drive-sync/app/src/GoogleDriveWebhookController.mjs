import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import { db } from '../../../../app/src/infrastructure/mongodb.mjs'
import { projects } from './GoogleDriveProjects.mjs'

// Google sends a burst of notifications per change; one check covers them
const POLL_DEBOUNCE_MS = 20
const pollTimers = new Map()

function schedulePoll(userId) {
  clearTimeout(pollTimers.get(userId))
  const timer = setTimeout(() => {
    pollTimers.delete(userId)
    projects.pollUser(userId).catch(err => {
      logger.error({ err, userId }, 'google-drive-sync: webhook-triggered check failed')
    })
  }, POLL_DEBOUNCE_MS)
  timer.unref?.()
  pollTimers.set(userId, timer)
}

function sameText(a, b) {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

const GoogleDriveWebhookController = {
  /**
   * Google push notification. The answer comes first; the check runs after,
   * for the user whose channel token matches.
   */
  async handleWebhook(req, res) {
    const channelId = req.headers['x-goog-channel-id']
    const channelToken = req.headers['x-goog-channel-token']
    if (!channelId || !channelToken) return res.sendStatus(200)

    let creds
    try {
      creds = await db.googleDriveUserCredentials.findOne({
        watchChannelId: String(channelId),
      })
    } catch (err) {
      logger.error({ err, channelId }, 'google-drive-sync: could not look up channel')
      return res.sendStatus(200)
    }
    if (!creds?.watchChannelToken || !sameText(creds.watchChannelToken, channelToken)) {
      if (creds) {
        logger.warn({ channelId }, 'google-drive-sync: invalid channel token')
      }
      return res.sendStatus(200)
    }

    res.sendStatus(200)
    // 'sync' is the handshake Google sends when a channel is created
    if (req.headers['x-goog-resource-state'] === 'sync') return
    schedulePoll(creds.user_id.toString())
  },
}

export default GoogleDriveWebhookController
export { GoogleDriveWebhookController }
