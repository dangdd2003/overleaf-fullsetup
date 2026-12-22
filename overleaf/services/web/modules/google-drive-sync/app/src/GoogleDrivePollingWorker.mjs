import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import Features from '../../../../app/src/infrastructure/Features.mjs'
import { db } from '../../../../app/src/infrastructure/mongodb.mjs'
import GoogleDriveSyncManager from './GoogleDriveSyncManager.mjs'
import { runAccounts } from '../../../file-sync/app/src/FileSyncCore.mjs'

let pollIntervalTimer = null
let isPolling = false
let pollCycleCounter = 0
// Accounts whose poll is still running, even after its cycle deadline. Such an
// account is skipped in later cycles so it cannot take a pool slot every time.
const pollsInFlight = new Map()

const DEFAULT_POLL_CONCURRENCY = 4
const DEFAULT_POLL_USER_DEADLINE_MS = 120 * 1000

/**
 * Runs worker over items with at most limit in flight at once.
 */
async function runWithConcurrency(items, limit, worker) {
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]
      await worker(item)
    }
  })
  await Promise.all(runners)
}

/**
 * Background polling worker that regularly checks linked Google Drive accounts
 * for inbound remote file changes and triggers project reconciliation.
 */
const GoogleDrivePollingWorker = {
  /**
   * Polls linked Google Drive users sequentially for remote changes.
   * If a user has an active, unexpired push watch channel, they are polled
   * only every Nth cycle (watchedUserPollRatio) as a fallback.
   */
  async pollAllUsers() {
    if (isPolling) {
      logger.debug(
        'GoogleDrivePollingWorker: poll already in progress, skipping cycle'
      )
      return
    }

    isPolling = true
    pollCycleCounter++
    const cycle = pollCycleCounter
    const pollRatio = Settings.googleDrive?.watchedUserPollRatio || 10
    const now = Date.now()

    try {
      const cursor = db.googleDriveUserCredentials.find(
        {},
        {
          projection: {
            user_id: 1,
            watchChannelId: 1,
            watchExpiresAt: 1,
          },
        }
      )
      const due = []
      for await (const creds of cursor) {
        const isWatched =
          Boolean(creds.watchChannelId) &&
          Boolean(creds.watchExpiresAt) &&
          new Date(creds.watchExpiresAt).getTime() > now

        if (isWatched && cycle % pollRatio !== 0) {
          // Push notifications handle this user; skip this poll cycle
          continue
        }
        due.push(creds)
      }

      // Accounts run in parallel, so one slow account cannot hold up the others.
      const concurrency = Settings.googleDrive?.pollConcurrency || DEFAULT_POLL_CONCURRENCY
      const deadlineMs = Settings.googleDrive?.pollUserDeadlineMs || DEFAULT_POLL_USER_DEADLINE_MS
      await runWithConcurrency(due, concurrency, async creds => {
        const userKey = String(creds.user_id)
        if (pollsInFlight.has(userKey)) {
          logger.debug({ userId: userKey }, 'GoogleDrivePollingWorker: previous poll still running, skipping account')
          return
        }
        const inner = GoogleDriveSyncManager.pollUserChanges(creds.user_id)
        pollsInFlight.set(userKey, inner)
        inner
          .catch(() => {})
          .finally(() => pollsInFlight.delete(userKey))
        const [result] = await runAccounts([creds], () => inner, { deadlineMs })
        if (!result.ok) {
          const err = result.error
          logger.error(
            { err, userId: creds.user_id },
            'GoogleDrivePollingWorker: error polling changes for user'
          )
        }
      })
    } catch (err) {
      logger.error(
        { err },
        'GoogleDrivePollingWorker: unexpected error during pollAllUsers'
      )
    } finally {
      isPolling = false
    }
  },

  /**
   * Starts the recurring background polling timer.
   */
  start() {
    if (pollIntervalTimer) {
      return
    }

    if (!Features.hasFeature('google-drive-sync')) {
      return
    }

    const pollIntervalSeconds = Settings.googleDrive?.pollIntervalSeconds || 300
    const intervalMs = pollIntervalSeconds * 1000

    logger.info(
      { pollIntervalSeconds },
      'GoogleDrivePollingWorker: starting background polling worker'
    )

    pollIntervalTimer = setInterval(() => {
      GoogleDrivePollingWorker.pollAllUsers().catch(err => {
        logger.error(
          { err },
          'GoogleDrivePollingWorker: error during interval execution'
        )
      })
    }, intervalMs)
    pollIntervalTimer.unref()
  },

  /**
   * Stops the recurring background polling timer.
   */
  stop() {
    if (pollIntervalTimer) {
      clearInterval(pollIntervalTimer)
      pollIntervalTimer = null
      logger.info('GoogleDrivePollingWorker: stopped background polling worker')
    }
  },
}

export default GoogleDrivePollingWorker
export { GoogleDrivePollingWorker }
