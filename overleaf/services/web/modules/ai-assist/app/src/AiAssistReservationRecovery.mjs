import logger from '@overleaf/logger'
import { recoverReservations } from './AiAssistCredits.mjs'

// Each pass has a fixed record budget; different workers can safely select
// the same hold. Drain the active pass before closing the database at shutdown.
export function startReservationRecovery() {
  let active
  function tick() {
    if (active) return
    active = recoverReservations((err, reservationId) => {
      logger.error({ err, reservationId }, '[AiAssist] credit recovery deferred')
    })
      .catch(err => logger.error({ err }, '[AiAssist] credit recovery sweep failed'))
      .finally(() => { active = null })
  }
  const timer = setInterval(tick, 60_000)
  timer.unref()
  tick()
  return async () => {
    clearInterval(timer)
    await active
  }
}
