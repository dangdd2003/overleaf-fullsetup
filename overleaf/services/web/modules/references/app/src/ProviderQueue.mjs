import { setTimeout as sleep } from 'node:timers/promises'
import { ProviderError } from './ProviderError.mjs'

// Zotero asks for no more than 4. Mendeley documents no number.
const MAX_CONCURRENT = 4
// A longer pause than this fails the request instead of holding it open
const MAX_WAIT_MS = 2 * 60 * 1000
// The first pause after a 429 that does not say how long; it doubles each time
const FIRST_PAUSE_SECONDS = 5

const secondsOf = (response, name) => Number(response.headers.get(name)) || 0

/**
 * Limits one account to 4 requests at a time and pauses it for as long as the
 * provider asks (Backoff, or Retry-After with a 429 or 503). `interactive`
 * requests, a live search, go before waiting ones and fail during a pause.
 */
export class ProviderQueue {
  constructor() {
    this.accounts = new Map()
  }

  async run(accountKey, request, { signal, interactive = false } = {}) {
    const account = this.accounts.get(accountKey) ?? {
      active: 0,
      waiting: [],
      pausedUntil: 0,
      refusals: 0,
    }
    this.accounts.set(accountKey, account)
    if (interactive) failIfPaused(account)
    while (account.active >= MAX_CONCURRENT) {
      await turnOf(account, { signal, interactive })
    }
    account.active++
    try {
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted()
        const pause = account.pausedUntil - Date.now()
        if (pause > 0) {
          if (interactive || pause > MAX_WAIT_MS) failIfPaused(account)
          await sleep(pause, undefined, { signal })
        }
        const response = await request()
        const limited = response.status === 429 || response.status === 503
        let seconds = Math.max(
          secondsOf(response, 'backoff'),
          limited ? secondsOf(response, 'retry-after') : 0
        )
        if (limited) {
          seconds ||= FIRST_PAUSE_SECONDS * 2 ** account.refusals
          account.refusals++
        } else {
          account.refusals = 0
        }
        if (seconds > 0) {
          account.pausedUntil = Date.now() + seconds * 1000
        }
        if (!limited) return response
        await response.body?.cancel()
        if (interactive || attempt >= 2) failIfPaused(account)
      }
    } finally {
      account.active--
      account.waiting.shift()?.()
      if (
        account.active === 0 &&
        account.waiting.length === 0 &&
        account.pausedUntil <= Date.now()
      ) {
        this.accounts.delete(accountKey)
      }
    }
  }
}

function failIfPaused({ pausedUntil }) {
  const pause = pausedUntil - Date.now()
  if (pause <= 0) return
  throw new ProviderError('rate_limited', undefined, {
    retryAfter: Math.ceil(pause / 1000),
  })
}

/** Waits for a free place, unless the request is cancelled before. */
function turnOf(account, { signal, interactive }) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const take = () => {
      signal?.removeEventListener('abort', leave)
      resolve()
    }
    const leave = () => {
      account.waiting.splice(account.waiting.indexOf(take), 1)
      reject(signal.reason)
    }
    signal?.addEventListener('abort', leave, { once: true })
    if (interactive) account.waiting.unshift(take)
    else account.waiting.push(take)
  })
}
