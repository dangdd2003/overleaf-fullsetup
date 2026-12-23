import { useTranslation } from 'react-i18next'
import OLCard from '@/shared/components/ol/ol-card'
import UsersNavTabs from '../users-nav-tabs'
import AdminStats from './stats/admin-stats'

export default function AdminUsersOverviewPage() {
  const { t } = useTranslation()
  return (
    <div className="row">
      <div className="col-12">
        <OLCard>
          <div className="page-header">
            <h1>{t('admin_user_management', 'User Management')}</h1>
          </div>
          <UsersNavTabs active="overview" />
          <AdminStats />
        </OLCard>
      </div>
    </div>
  )
}
