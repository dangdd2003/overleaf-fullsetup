import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import { formatCreditBalance } from '@/shared/utils/format-credit-balance'
import {
  formatCreditDeadline,
  type CreditBalanceSnapshot,
} from '../../util/credit-balance'

// The state of the user's newest request for more credits. An answer is shown
// until the credit cycle it was given in ends.
export default function CreditRequestStatus({
  balance,
}: {
  balance: Pick<CreditBalanceSnapshot, 'cycleStart' | 'request'>
}) {
  const { t, i18n } = useTranslation()
  const { request, cycleStart } = balance
  if (!request) return null
  if (request.status === 'pending') {
    return (
      <Notification
        type="info"
        className="mt-3"
        content={t('ai_credit_request_pending')}
      />
    )
  }
  if (!request.decidedAt || request.decidedAt < cycleStart) return null
  const date = formatCreditDeadline(request.decidedAt)
  return request.status === 'approved' ? (
    <Notification
      type="success"
      className="mt-3"
      content={t('ai_credit_request_approved', {
        credits: formatCreditBalance(request.credits ?? 0, i18n.language),
        date,
      })}
    />
  ) : (
    <Notification
      type="warning"
      className="mt-3"
      content={t('ai_credit_request_declined', { date })}
    />
  )
}
