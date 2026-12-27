import { useTranslation } from 'react-i18next'
import { useCallback, useState } from 'react'
import { listSubmissions, submissionFileUrl } from '@modules/template-gallery/frontend/js/api/client'
import useAccountPage from './list/use-account-page'
import SourceBadge from '@modules/template-gallery/frontend/js/components/shared/source-badge'
import { StorageUsageBar } from '@modules/template-gallery/frontend/js/components/manage/storage-usage'
import type { TemplateStorage } from '@modules/template-gallery/frontend/js/api/types'
import SubmissionStatus from '@modules/template-gallery/frontend/js/components/shared/submission-status'
import { relativeTime } from '../utils/ui-dates'
import {
  AdminSection,
  ActionIcon,
  AdminTable,
  useCompactTable,
  EmptyRow,
  ListFooter,
  RowActions,
} from '@/shared/components/admin-panel'

// The templates the user published to the template gallery. Hidden when the
// gallery is off (its admin API does not exist then) or the user has none.
export default function AdminUserTemplatesCard({ userId }: { userId: string }) {
  const { t } = useTranslation()
  const compact = useCompactTable()
  const [storage, setStorage] = useState<TemplateStorage>()
  const loadTemplates = useCallback(async (page: number, pageSize: number, signal: AbortSignal) => {
    const result = await listSubmissions(
      { owner: userId, filter: 'all', page: page === 1 ? undefined : page, pageSize },
      signal
    )
    setStorage(result.storage)
    return { rows: result.items, total: result.total }
  }, [userId])
  const { rows: templates, loading, failed, footer } = useAccountPage(50, loadTemplates)

  if (templates.length === 0 && !failed) return null

  return (
    <AdminSection
      id="admin-user-templates-title"
      title={t('admin_user_gallery_templates')}
      actions={
        <>
          {storage && <StorageUsageBar storage={storage} />}
          <a href={`/admin/templates?tab=submissions&owner=${encodeURIComponent(userId)}`}>
            {t('admin_user_gallery_templates_review')}
          </a>
        </>
      }
    >
      <AdminTable loading={loading} label={t('admin_user_gallery_templates')}>
        <thead>
          <tr>
            <th scope="col">{t('title')}</th>
            {!compact && <th scope="col">{t('template_gallery_admin_submissions_col_state')}</th>}
            <th scope="col" className="d-none d-md-table-cell">
              {t('last_updated')}
            </th>
            <th scope="col" className="admin-panel-cell-actions">
              {t('actions', 'Actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {failed && (
            <EmptyRow colSpan={4}>
              {t('template_gallery_admin_load_failed', 'Could not load templates.')}
            </EmptyRow>
          )}
          {templates.map(template => {
            const preview = submissionFileUrl(
              template.token, template.draft?.version ?? template.version, 'pdf'
            )
            return (
              <tr key={template.id}>
                <td className="admin-panel-cell-user admin-panel-mobile-identity">
                  <div className="admin-panel-primary">
                    <a href={preview} target="_blank" rel="noopener noreferrer">
                      {template.draft?.title || template.title}
                    </a>
                    <SourceBadge row={template} />
                  </div>
                  {compact && (
                    <div className="admin-panel-secondary">
                      <SubmissionStatus row={template} />
                      {template.updatedAt && relativeTime(template.updatedAt)}
                    </div>
                  )}
                </td>
                {!compact && <td><SubmissionStatus row={template} /></td>}
                <td className="d-none d-md-table-cell admin-panel-cell-nowrap">
                  {template.updatedAt ? relativeTime(template.updatedAt) : ''}
                </td>
                <td className="admin-panel-cell-actions">
                  <RowActions>
                    {template.state === 'published' ? (
                      <ActionIcon
                        id={`admin-user-template-open-${template.id}`}
                        icon="open_in_new"
                        label={t('admin_user_gallery_templates_open', 'Open template')}
                        href={template.href}
                      />
                    ) : null}
                    <ActionIcon
                      id={`admin-user-template-review-${template.id}`}
                      icon="visibility"
                      label={t('view_pdf', 'View PDF')}
                      href={preview}
                      target="_blank"
                    />
                  </RowActions>
                </td>
              </tr>
            )
          })}
        </tbody>
      </AdminTable>
      <ListFooter id="admin-user-templates" {...footer} />
    </AdminSection>
  )
}
