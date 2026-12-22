import { useTranslation } from 'react-i18next'
import { AdminBadge, Badges } from '@/shared/components/admin-panel'
import type { UserStatus } from './list/list-types'

interface UserStatusBadgeProps {
  status?: UserStatus
  // the detail page passes only this; it alone decides suspended
  suspended?: boolean
  isAdmin?: boolean
  holdingAccount?: boolean
}

// The account's status, then the Admin badge for site admins. Suspended comes
// first, as it overrides the others.
export default function UserStatusBadge({
  status,
  suspended,
  isAdmin,
  holdingAccount,
}: UserStatusBadgeProps) {
  const { t } = useTranslation()

  let badge
  switch (suspended ? 'suspended' : status) {
    case 'suspended':
      badge = (
        <AdminBadge variant="danger">
          {t('admin_status_suspended', 'Suspended')}
        </AdminBadge>
      )
      break
    case 'pending':
      badge = (
        <AdminBadge variant="warning">{t('pending', 'Pending')}</AdminBadge>
      )
      break
    case 'inactive':
      badge = (
        <AdminBadge>{t('admin_status_inactive', 'Inactive (over 1 year)')}</AdminBadge>
      )
      break
    default:
      badge = (
        <AdminBadge variant="positive">
          {t('admin_status_active', 'Active')}
        </AdminBadge>
      )
  }

  return (
    <Badges>
      {badge}
      {holdingAccount ? (
        <AdminBadge variant="warning">
          {t('admin_status_holding', 'Holding')}
        </AdminBadge>
      ) : null}
      {isAdmin ? (
        <AdminBadge variant="info">{t('admin_menu_label', 'Admin')}</AdminBadge>
      ) : null}
    </Badges>
  )
}
