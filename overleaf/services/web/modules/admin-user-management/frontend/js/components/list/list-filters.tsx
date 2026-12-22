import type { TFunction } from 'i18next'
import type { FilterOption } from '@/shared/components/admin-panel'
import {
  type EnabledLogins,
  type ProviderOption,
  type StatusFilter,
  type UserListCounts,
} from './list-types'

// The options of the column header filters on the user list

export function statusFilterOptions(
  t: TFunction,
  counts: UserListCounts
): FilterOption[] {
  const option = (
    value: StatusFilter,
    label: string,
    extra: Partial<FilterOption> = {}
  ): FilterOption => ({
    value,
    label,
    count: counts.status?.[value] ?? 0,
    ...extra,
  })
  return [
    option('all', t('all', 'All'), {
      help: t(
        'admin_filter_help_status',
        'All: every account. Active: signed in within the last year. Pending: never signed in yet. Inactive: signed in before, but not within the last year.'
      ),
    }),
    option('active', t('active', 'Active')),
    option('suspended', t('admin_status_suspended', 'Suspended')),
    option('never_logged_in', t('admin_status_never_logged_in', 'Never logged in')),
    option('inactive', t('admin_status_inactive', 'Inactive (over 1 year)')),
    option('deleted', t('admin_status_deleted', 'Deleted'), { separated: true }),
  ]
}

// External methods stay listed while switched on in the settings, even with no accounts
export function authFilterOptions({
  t,
  counts,
  providers,
  enabledLogins,
  auth,
}: {
  t: TFunction
  counts: UserListCounts
  providers: ProviderOption[]
  enabledLogins: EnabledLogins
  auth: string
}): FilterOption[] {
  const methods = [
    {
      value: 'local',
      label: t('admin_login_method_local', 'Local'),
      enabled: true,
    },
    { value: 'saml', label: t('saml', 'SAML'), enabled: enabledLogins.saml },
    { value: 'ldap', label: t('ldap', 'LDAP'), enabled: enabledLogins.ldap },
    {
      value: 'pending',
      label: t('pending', 'Pending'),
      enabled: true,
      help: t(
        'admin_filter_help_pending_login',
        'Pending: the account has no login method yet and has never signed in.'
      ),
    },
    ...providers.map(p => ({
      value: `oidc:${p.id}`,
      label: p.name,
      enabled: Boolean(p.configured),
    })),
  ]
  const shown = methods
    .map(method => ({ ...method, count: counts.auth?.[method.value] ?? 0 }))
    .filter(
      method => method.count > 0 || method.enabled || method.value === auth
    )
  return [
    { value: 'all', label: t('all', 'All'), count: counts.auth?.all },
    ...shown.map(method => ({
      value: method.value,
      label: method.label,
      help: 'help' in method ? method.help : undefined,
      count: method.count,
    })),
  ]
}

export function roleFilterOptions(
  t: TFunction,
  counts: UserListCounts
): FilterOption[] {
  const count = (value: string) =>
    counts.role?.[value] ?? 0
  return [
    { value: 'all', label: t('all', 'All'), count: count('all') },
    { value: 'admin', label: t('admin_menu_label', 'Admin'), count: count('admin') },
    { value: 'user', label: t('admin_status_user', 'User'), count: count('user') },
  ]
}
