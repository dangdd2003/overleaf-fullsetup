import logger from '@overleaf/logger'

// Dropbox sends one webhook for a burst of changes, so polls wait this long
// after the last notification for an account.
export const WEBHOOK_DEBOUNCE_MS = 2000

/**
 * Debounced, per-account poll scheduling. The poll handler is set by the sync
 * worker; until then a scheduled poll does nothing.
 */
export function createAccountPollScheduler({
  debounceMs = WEBHOOK_DEBOUNCE_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const timers = new Map()
  let onPoll = async () => {}

  return {
    setPollHandler(handler) {
      onPoll = handler
    },
    schedule(accountId) {
      const key = String(accountId)
      const existing = timers.get(key)
      if (existing) clearTimer(existing)
      const timer = setTimer(() => {
        timers.delete(key)
        Promise.resolve()
          .then(() => onPoll(key))
          .catch(err =>
            logger.warn({ err }, 'dropbox-sync: scheduled poll failed')
          )
      }, debounceMs)
      timer?.unref?.()
      timers.set(key, timer)
    },
    pendingCount() {
      return timers.size
    },
    stop() {
      for (const timer of timers.values()) clearTimer(timer)
      timers.clear()
    },
  }
}

const dropboxPollScheduler = createAccountPollScheduler()
export default dropboxPollScheduler
