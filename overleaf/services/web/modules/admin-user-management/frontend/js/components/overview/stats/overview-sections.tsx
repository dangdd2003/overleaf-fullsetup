import { useTranslation } from 'react-i18next'
import { type Stat, StatCards, StatGrid, StatsSection } from './stats-blocks'
import type { Section } from './use-admin-stats'

export function UserCountSection({ section }: { section: Section }) {
  const { t } = useTranslation()
  const statuses = {
    all: t('admin_overview_all_users', 'All users'),
    active: t('admin_overview_active', 'Active'),
    suspended: t('admin_overview_suspended', 'Suspended'),
    never_logged_in: t('admin_overview_never_logged_in', 'Never logged in'),
    inactive: t('admin_overview_inactive', 'Inactive'),
    deleted: t('admin_overview_deleted', 'Deleted'),
  }
  return (
    <StatsSection section={section}>
      <StatGrid>
        <StatCards
          part={section.parts.statuses}
          stats={Object.entries(statuses).map(
            ([status, label]): Stat => [
              label,
              v => v[status],
              undefined,
              status === 'all'
                ? '/admin/users'
                : `/admin/users?status=${status}`,
            ]
          )}
        />
      </StatGrid>
    </StatsSection>
  )
}
