import logger from '@overleaf/logger'
import { searchResponseScope } from './search-response.mjs'
import * as creditLedger from '../AiAssistCredits.mjs'
import { settleWithRetry } from '../AiAssistMeteredProvider.mjs'

const billingFailures = new WeakSet()
export const isSearchBillingFailure = err => billingFailures.has(err)

async function ledgerCall(operation) {
  try {
    return await operation()
  } catch (err) {
    billingFailures.add(err)
    throw err
  }
}

export function createSearchBilling(ledger) {
  return {
    cached(userId, source = 'chat') {
      return ledgerCall(() => ledger.debitCredits(userId, 0.1, { feature: 'web_search_cache', source }))
    },
    async fresh(userId, search, { source = 'chat', model } = {}) {
      const { reservation } = await ledgerCall(() =>
        ledger.reserveCredits(userId, 1, {
          feature: 'web_search', source, ...(model ? { model } : {}),
        })
      )
      const attempt = { ok: false }
      try {
        await ledgerCall(() => ledger.markReservationDispatched(userId, reservation))
        const result = await searchResponseScope.run(attempt, search)
        // Protocol-based adapters return a completed search rather than HTTP metadata.
        attempt.ok = true
        return result
      } finally {
        // A transient database error must not hold the credit until the daily recovery
        try {
          await settleWithRetry(userId, reservation, attempt.ok ? 1 : 0, undefined, ledger.settleReservation)
        } catch (err) {
          logger.error({ err, userId }, '[AiAssist] search credit settlement failed')
        }
      }
    },
  }
}

export const searchBilling = createSearchBilling(creditLedger)
