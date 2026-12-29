import { Infinity as InfinityIcon } from '@phosphor-icons/react'
import { useTranslation } from 'react-i18next'
import { formatCreditBalance } from '@/shared/utils/format-credit-balance'

// Whole credits, or the infinity icon for null: no monthly limit.
export default function CreditAmount({ credits }: { credits: number | null }) {
  const { t, i18n } = useTranslation()
  if (credits !== null) return <>{formatCreditBalance(credits, i18n.language)}</>
  return (
    <>
      <InfinityIcon size="1.25em" className="align-text-bottom" aria-hidden="true" />
      <span className="visually-hidden">{t('unlimited')}</span>
    </>
  )
}
