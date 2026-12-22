import { useId } from 'react'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import { useTranslation } from 'react-i18next'
import { relativeTime, uiLocale } from '@modules/admin-user-management/frontend/js/utils/ui-dates'

// "3 hours ago", with the full date in the tooltip. A missing value is "Never".
export default function TimeAgo({ value }: { value: string | null }) {
  const { t } = useTranslation()
  const tooltipId = useId()
  if (!value) {
    return <span className="text-muted">{t('template_gallery_admin_never')}</span>
  }
  return (
    <OLTooltip id={tooltipId} description={new Date(value).toLocaleString(uiLocale())}>
      <span tabIndex={0}>{relativeTime(value)}</span>
    </OLTooltip>
  )
}
