import { pageLanguage } from '@/utils/dates'

type UsageCategory =
  | 'chat'
  | 'suggest-fix'
  | 'completion'
  | 'language'
  | 'writing'
  | 'texgpt'
  | 'generators'

export type FeatureUsage = {
  features: Record<UsageCategory, { credits: number; requests: number }>
  pending: number
}

// The user's newest request for more credits
export type CreditRequest = {
  id: string
  reason: string
  status: 'pending' | 'approved' | 'declined'
  credits: number | null
  createdAt: string
  decidedAt: string | null
}

export type CreditBalanceSnapshot = {
  // null when the admin set no limit
  allowance: number | null
  bonus: number
  used: number
  monthlyRemaining: number | null
  topUpRemaining: number
  topUpNextExpiry: string | null
  topUpLotsCount: number
  remaining: number | null
  asOf?: string
  cycleStart: string
  cycleEnd: string
  emailConfirmationRequired?: boolean
  request?: CreditRequest | null
  featureUsage?: FeatureUsage
}

export function formatCreditDeadline(iso: string | null | undefined) {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleString(pageLanguage(), {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
  })
}

export function creditRefreshDelay(
  balance: Pick<CreditBalanceSnapshot, 'asOf' | 'cycleEnd' | 'topUpNextExpiry'>,
  requestStarted: number,
  received: number
) {
  const deadlines = [balance.cycleEnd, balance.topUpNextExpiry]
    .map(date => Date.parse(date ?? ''))
    .filter(Number.isFinite)
  if (!deadlines.length) return null
  const asOf = Date.parse(balance.asOf ?? '')
  // Use server time, allowing for a response that crossed the deadline in flight.
  const now = Number.isFinite(asOf)
    ? asOf + Math.max(0, received - requestStarted)
    : received
  const delay = Math.min(...deadlines) - now
  // Avoid spinning on a stale response. A full month can also overflow the
  // browser's 32-bit timeout, so refresh once on the way for long windows.
  return delay <= 0 ? 1000 : Math.min(2 ** 31 - 1, delay)
}
