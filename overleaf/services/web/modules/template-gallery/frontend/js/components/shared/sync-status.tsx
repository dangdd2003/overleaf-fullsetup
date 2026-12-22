import { useId } from 'react'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import { useTranslation } from 'react-i18next'
import { AdminBadge, type BadgeVariant } from '@/shared/components/admin-panel'
import type { SyncDetailStatus } from '../../api/types'

// Keys are looked up with t() at render time, so each value must exist in en.json
export const DETAIL_STATUS_KEYS: Record<SyncDetailStatus, string> = {
  ok: 'template_gallery_admin_status_ok',
  syncing: 'template_gallery_admin_status_syncing',
  queued: 'template_gallery_admin_status_queued',
  failed: 'template_gallery_admin_status_failed',
  removed: 'template_gallery_admin_status_removed',
}

const DETAIL_TONE: Record<SyncDetailStatus, BadgeVariant> = {
  ok: 'positive',
  syncing: 'info',
  queued: 'warning',
  failed: 'danger',
  removed: 'neutral',
}

// `title` shows on hover, e.g. the last error of a failed item
export function DetailStatusBadge({
  status,
  title,
}: {
  status: SyncDetailStatus
  title?: string
}) {
  const { t } = useTranslation()
  const tooltipId = useId()
  const badge = (
    <AdminBadge variant={DETAIL_TONE[status]}>
      {t(DETAIL_STATUS_KEYS[status])}
    </AdminBadge>
  )
  if (!title) return badge
  return (
    <OLTooltip id={tooltipId} description={title}>
      <span tabIndex={0}>{badge}</span>
    </OLTooltip>
  )
}
