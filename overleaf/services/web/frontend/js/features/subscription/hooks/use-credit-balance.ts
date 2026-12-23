import { useEffect, useState } from 'react'
import { FetchError, getJSON } from '@/infrastructure/fetch-json'
import { creditRefreshDelay, type CreditBalanceSnapshot } from '../util/credit-balance'

export default function useCreditBalance(
  running = false,
  { enabled = true } = {}
) {
  const [balance, setBalance] = useState<CreditBalanceSnapshot | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!enabled) {
      setBalance(null)
      setLoading(true)
      return
    }
    const controller = new AbortController()
    let timer: number | undefined
    let fetching = false

    async function refresh() {
      if (fetching || controller.signal.aborted || document.hidden) return
      fetching = true
      window.clearTimeout(timer)
      const started = Date.now()
      try {
        const next = await getJSON<CreditBalanceSnapshot>('/ai-assist/credits', {
          signal: controller.signal, cache: 'no-store', swallowAbortError: false,
        })
        if (controller.signal.aborted) return
        setBalance(next)
        let delay = creditRefreshDelay(next, started, Date.now())
        if (next.featureUsage?.pending) delay = Math.min(delay ?? Infinity, 10_000)
        if (delay !== null) timer = window.setTimeout(refresh, delay)
      } catch (error) {
        if (controller.signal.aborted) return
        setBalance(null) // Don't present an expired balance as still spendable.
        const status = error instanceof FetchError ? error.response?.status : undefined
        if (!status || status >= 500) timer = window.setTimeout(refresh, 60_000)
      } finally {
        fetching = false
        if (!controller.signal.aborted) setLoading(false)
      }
    }

    void refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [running, enabled])

  return { balance, loading }
}
