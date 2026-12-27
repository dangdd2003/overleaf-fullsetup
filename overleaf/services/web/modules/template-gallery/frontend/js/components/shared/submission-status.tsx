import { useTranslation } from 'react-i18next'
import {
  AdminBadge,
  Badges,
  type BadgeVariant,
} from '@/shared/components/admin-panel'
import type { SubmissionRow, SubmissionState } from '../../api/types'

const STATE_KEYS: Record<SubmissionState, string> = {
  uploaded: 'template_gallery_state_uploaded',
  pending: 'template_gallery_state_pending',
  published: 'template_gallery_state_published',
  rejected: 'template_gallery_state_rejected',
  unpublished: 'template_gallery_state_unpublished',
}

const STATE_VARIANT: Record<SubmissionState, BadgeVariant> = {
  uploaded: 'neutral',
  pending: 'warning',
  published: 'positive',
  rejected: 'danger',
  unpublished: 'neutral',
}

export default function SubmissionStatus({
  row,
}: {
  row: Pick<SubmissionRow, 'state'> & { draft: object | null }
}) {
  const { t } = useTranslation()
  return (
    <Badges>
      <AdminBadge variant={STATE_VARIANT[row.state]}>
        {t(STATE_KEYS[row.state])}
      </AdminBadge>
      {Boolean(row.draft) && (
        <AdminBadge variant="warning">
          {t('template_gallery_admin_submissions_update_pending')}
        </AdminBadge>
      )}
    </Badges>
  )
}
