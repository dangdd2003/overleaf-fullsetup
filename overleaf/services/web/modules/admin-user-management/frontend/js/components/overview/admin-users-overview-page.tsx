import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getJSON } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import OLCard from '@/shared/components/ol/ol-card'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import UsersNavTabs from '../users-nav-tabs'
import { AdminSection } from '@/shared/components/admin-panel'

type Overview = {
  users: {
    all: number
    active: number
    suspended: number
    never_logged_in: number
    inactive: number
    deleted: number
  }
}

const STATUSES = [
  'all',
  'active',
  'suspended',
  'never_logged_in',
  'inactive',
  'deleted',
] as const

export default function AdminUsersOverviewPage() {
  const { t } = useTranslation()
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    getJSON<Overview>('/admin/users/api/overview')
      .then(setData)
      .catch((err: any) =>
        setError(err?.message || t('admin_overview_load_failed', 'Failed to load overview.'))
      )
  }, [t])

  const statusLabel: Record<(typeof STATUSES)[number], string> = {
    all: t('admin_overview_all_users', 'All users'),
    active: t('admin_overview_active', 'Active'),
    suspended: t('admin_overview_suspended', 'Suspended'),
    never_logged_in: t('admin_overview_never_logged_in', 'Never logged in'),
    inactive: t('admin_overview_inactive', 'Inactive'),
    deleted: t('admin_overview_deleted', 'Deleted'),
  }

  return (
    <div className="row">
      <div className="col-12">
        <OLCard>
          <div className="page-header">
            <h1>{t('admin_user_management', 'User Management')}</h1>
          </div>
          <UsersNavTabs active="overview" />
          {error ? (
            <Notification type="error" content={error} />
          ) : !data ? (
            <div className="text-center py-3">
              <OLSpinner />
            </div>
          ) : (
            <OverviewBody data={data} statusLabel={statusLabel} />
          )}
        </OLCard>
      </div>
    </div>
  )
}

function OverviewBody({
  data,
  statusLabel,
}: {
  data: Overview
  statusLabel: Record<(typeof STATUSES)[number], string>
}) {
  const { t } = useTranslation()
  return (
    <div>
      <AdminSection title={t('admin_overview_user_counts', 'User counts')}>
        <div className="row g-3">
          {STATUSES.map(status => (
            <div className="col-6 col-md-4 col-lg-2" key={status}>
              <a
                href={
                  status === 'all'
                    ? '/admin/users'
                    : `/admin/users?status=${status}`
                }
                className="text-decoration-none"
              >
                <div className="border rounded p-3">
                  <div className="text-muted small">{statusLabel[status]}</div>
                  <div className="h3 mb-0">{data.users[status]}</div>
                </div>
              </a>
            </div>
          ))}
        </div>
      </AdminSection>
    </div>
  )
}
