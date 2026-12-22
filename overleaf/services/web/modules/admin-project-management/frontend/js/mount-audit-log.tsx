import { createRoot } from 'react-dom/client'
import localesReady from '@/i18n'
import AdminUserAuditTrailCard from '../../../admin-user-management/frontend/js/components/admin-user-audit-trail-card'

// The audit log tab: the user audit trail's card, reading the project's log
export async function mountProjectAuditLog(element: HTMLElement) {
  await localesReady
  createRoot(element).render(
    <AdminUserAuditTrailCard
      endpoint={`/admin/project/${element.dataset.projectId}/audit-logs`}
      title={element.dataset.title}
      emptyText={element.dataset.emptyText}
    />
  )
}
