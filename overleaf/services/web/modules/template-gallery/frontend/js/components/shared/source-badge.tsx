import { useTranslation } from 'react-i18next'
import { AdminBadge } from '@/shared/components/admin-panel'
import type { TemplateSource } from '../../api/types'

// Marks a template that belongs to a project of its owner. An uploaded
// template has no badge.
export default function SourceBadge({ row }: { row: Pick<TemplateSource, 'source' | 'project'> }) {
  const { t } = useTranslation()
  if (row.source !== 'project') return null
  return (
    <span className="ms-2">
      {row.project ? (
        <AdminBadge
          variant="info"
          title={t('template_management_from_project_x', {
            name: row.project.name,
          })}
        >
          {t('template_management_from_project')}
        </AdminBadge>
      ) : (
        <AdminBadge>{t('template_management_project_deleted')}</AdminBadge>
      )}
    </span>
  )
}
