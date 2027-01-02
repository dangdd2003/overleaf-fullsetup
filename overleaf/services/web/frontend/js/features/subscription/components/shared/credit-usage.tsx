import { useTranslation } from 'react-i18next'
import HoverHint from '@/shared/components/hover-hint'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import {
  formatCreditBalance,
  shownCredits,
} from '@/shared/utils/format-credit-balance'
import {
  formatCreditDeadline,
  type CreditBalanceSnapshot,
} from '../../util/credit-balance'
import CreditAmount from './credit-amount'
import CreditUsageBreakdown from './credit-usage-breakdown'
import CreditRequestStatus from './credit-request-status'
import RequestCreditsButton from './request-credits-button'

function monthlyUsage(balance: CreditBalanceSnapshot | null) {
  if (!balance || balance.allowance === null) return null
  const limit = balance.allowance + balance.bonus
  if (limit <= 0) return null
  return { limit, fraction: Math.min(1, balance.used / limit) }
}

function formatPercent(fraction: number, locale: string) {
  return fraction.toLocaleString(locale, { style: 'percent' })
}

type BalanceProps = { balance: CreditBalanceSnapshot | null }

export function UsageRing({ balance }: BalanceProps) {
  const fraction = monthlyUsage(balance)?.fraction ?? 0
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      className="flex-shrink-0 align-self-center"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.5" opacity="0.25" />
      <circle
        cx="8"
        cy="8"
        r="6.5"
        pathLength="1"
        strokeDasharray={`${fraction} 1`}
        transform="rotate(-90 8 8)"
      />
    </svg>
  )
}

export function UsagePreview({ balance }: BalanceProps) {
  const { t, i18n } = useTranslation()
  if (balance?.allowance === null) {
    return (
      <span className="small fw-normal">
        <CreditAmount credits={null} />
      </span>
    )
  }
  const usage = monthlyUsage(balance)
  if (!usage) return null
  const percent = formatPercent(usage.fraction, i18n.language)

  return (
    <span
      className="small fw-normal"
      title={t('ai_assist_context_percent_used', { percent })}
    >
      {percent}
    </span>
  )
}

// Label and reset time on the left, used share on the right; wraps into a
// stacked layout in narrow containers such as the AI panel popover.
export function MonthlyUsageLimit({
  balance,
}: {
  balance: CreditBalanceSnapshot
}) {
  const { t, i18n } = useTranslation()
  const usage = monthlyUsage(balance)
  const unlimited = balance.allowance === null
  const shown = shownCredits(balance)
  const used = usage || unlimited
    ? t('usage_credits_used', {
        used: formatCreditBalance(shown.used, i18n.language),
        limit: unlimited
          ? '∞'
          : formatCreditBalance(shown.limit, i18n.language),
      })
    : undefined
  const reset = formatCreditDeadline(balance.cycleEnd)

  return (
    <div className="credit-usage-limit">
      <div className="credit-usage-limit-label">
        <strong>{t('ai_assist_monthly_allowance')}</strong>
        {used && <div className="credit-usage-note">{used}</div>}
        {reset && (
          <div className="credit-usage-note">
            {t('ai_assist_resets_on', { date: reset })}
          </div>
        )}
      </div>
      {!unlimited && (
        <div className="credit-usage-limit-bar">
          {usage ? (
            <>
              <HoverHint description={used}>
                <div
                  role="meter"
                  aria-label={t('ai_assist_monthly_allowance')}
                  aria-valuemin={0}
                  aria-valuemax={usage.limit}
                  aria-valuenow={Math.min(balance.used, usage.limit)}
                  aria-valuetext={used}
                  className="credit-usage-meter"
                >
                  <div style={{ width: `${usage.fraction * 100}%` }} />
                </div>
              </HoverHint>
              <span>
                {t('ai_assist_context_percent_used', {
                  percent: formatPercent(usage.fraction, i18n.language),
                })}
              </span>
            </>
          ) : (
            <span className="ms-auto">{formatCreditBalance(0, i18n.language)}</span>
          )}
        </div>
      )}
    </div>
  )
}

export function EditorCreditUsage(props: BalanceProps & { loading: boolean }) {
  return (
    <div className="px-2">
      <CreditUsage {...props} />
      {props.balance?.allowance !== null && (
        <div className="mt-3 text-end">
          <RequestCreditsButton />
        </div>
      )}
    </div>
  )
}

export function CreditUsage({
  balance,
  loading,
}: BalanceProps & { loading: boolean }) {
  const { t, i18n } = useTranslation()
  if (loading) {
    return (
      <div role="status" className="text-center">
        <OLSpinner />
        <span className="visually-hidden">{t('loading')}</span>
      </div>
    )
  }
  if (!balance) return <div role="alert">{t('usage_load_error')}</div>

  const expiry = formatCreditDeadline(balance.topUpNextExpiry)
  const shown = shownCredits(balance)

  return (
    <section className="credit-usage" aria-label={t('ai_credits')}>
      <h3 className="h4 mb-3">{t('ai_credits')}</h3>
      <MonthlyUsageLimit balance={balance} />
      {balance.emailConfirmationRequired && (
        <p className="mt-3 mb-0">{t('ai_assist_confirm_email_body')}</p>
      )}
      <div className="credit-usage-section">
        <div className="credit-usage-row mb-2">
          <span>{t('ai_assist_monthly_remaining')}</span>
          <span>
            <CreditAmount
              credits={balance.allowance === null ? null : shown.monthlyRemaining}
            />
          </span>
        </div>
        {(balance.allowance !== null || balance.topUpRemaining > 0) && (
          <div className="credit-usage-row">
            <span>{t('ai_assist_topup_wallet')}</span>
            <span>{formatCreditBalance(balance.topUpRemaining, i18n.language)}</span>
          </div>
        )}
        {expiry && (
          <div className="credit-usage-note">
            {t('ai_assist_next_expiry', { date: expiry })}
          </div>
        )}
      </div>
      <div className="credit-usage-section">
        <div className="credit-usage-row fw-bold">
          <span>{t('ai_assist_total_remaining')}</span>
          <span>
            <CreditAmount credits={balance.remaining} />
          </span>
        </div>
        <div className="credit-usage-note">
          {t('credit_monthly_spent_first')}
        </div>
      </div>
      {balance.allowance !== null && <CreditRequestStatus balance={balance} />}
      {balance.featureUsage && (
        <CreditUsageBreakdown usage={balance.featureUsage} />
      )}
    </section>
  )
}
