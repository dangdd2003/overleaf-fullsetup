import { useTranslation } from 'react-i18next'
import HoverHint from '@/shared/components/hover-hint'
import OLTable from '@/shared/components/ol/ol-table'
import { formatCreditBalance } from '@/shared/utils/format-credit-balance'
import type { FeatureUsage } from '../../util/credit-balance'

export default function CreditUsageBreakdown({
  usage,
}: {
  usage: FeatureUsage
}) {
  const { t, i18n } = useTranslation()
  const { features, pending } = usage
  const rows = [
    { label: t('usage_chatbot'), ...features.chat },
    { label: t('usage_error_assist'), ...features['suggest-fix'] },
    { label: t('usage_inline_completion'), ...features.completion },
    { label: t('usage_language_suggestions'), ...features.language },
    { label: t('usage_writing_tools'), ...features.writing },
    { label: t('usage_texgpt'), ...features.texgpt },
    { label: t('usage_equation_table'), ...features.generators },
  ]
  // Sum of the figures as shown, so that the column adds up.
  const total = rows.reduce((sum, row) => sum + Math.round(row.credits), 0)
  const calls = rows.reduce((sum, row) => sum + row.requests, 0)
  const numbers = (value: number) => formatCreditBalance(value, i18n.language)
  const percent = new Intl.NumberFormat(i18n.language, { style: 'percent' })

  function usageRow(label: string, credits: number, requests: number) {
    const share = total > 0 ? credits / total : 0
    const value =
      share > 0 && share < 0.01
        ? `<${percent.format(0.01)}`
        : percent.format(share)
    return (
      <tr key={label}>
        <th scope="row">{label}</th>
        <td>{numbers(requests)}</td>
        <td>{numbers(credits)}</td>
        <td>
          <HoverHint
            description={`${label}: ${numbers(credits)} ${t('usage_credits')} (${value})`}
          >
            <div className="credit-usage-share">
              <div className="credit-usage-meter" aria-hidden="true">
                <div style={{ width: `${share * 100}%` }} />
              </div>
              {value}
            </div>
          </HoverHint>
        </td>
      </tr>
    )
  }

  return (
    <div className="credit-usage-section credit-usage-breakdown">
      <OLTable
        container={false}
        size="sm"
        className="mb-0"
        aria-label={t('usage_by_feature')}
      >
        <thead>
          <tr>
            <th scope="col">{t('usage_by_feature')}</th>
            <th scope="col">{t('usage_requests')}</th>
            <th scope="col">{t('usage_credits')}</th>
            <th scope="col">{t('usage_share')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => usageRow(row.label, row.credits, row.requests))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{t('usage_total')}</th>
            <td>{numbers(calls)}</td>
            <td>{numbers(total)}</td>
            <td>{percent.format(total > 0 ? 1 : 0)}</td>
          </tr>
        </tfoot>
      </OLTable>
      {pending > 0 && (
        <div className="credit-usage-row credit-usage-note" role="status">
          <span>{t('usage_pending')}</span>
          <span>{numbers(pending)}</span>
        </div>
      )}
      <div className="credit-usage-note">{t('usage_breakdown_hint')}</div>
    </div>
  )
}
