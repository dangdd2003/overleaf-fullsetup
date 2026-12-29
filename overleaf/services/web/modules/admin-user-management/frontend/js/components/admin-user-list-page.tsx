import { adminErrorMessage } from './account/admin-user-error-message'
import { useTranslation } from 'react-i18next'
import { ACTION_NOTICE_MS, useActionNotice, useAutoDismiss } from '@/shared/hooks/use-auto-dismiss'
import { useState, useEffect, useCallback, useRef } from 'react'
import OLCard from '@/shared/components/ol/ol-card'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import Notification from '@/shared/components/notification'
import getMeta from '@/utils/meta'
import { getJSON, postJSON } from '@/infrastructure/fetch-json'
import UserStatusBadge from './user-status-badge'
import UsersNavTabs from './users-nav-tabs'
import ResetLinkModal from './list/reset-link-modal'
import RelativeDate from './list/relative-date'
import TransferProjectModal from './transfer-project-modal'
import RestoreUserModal from './restore-user-modal'
import CreateUsersModal from './create-users-modal'
import PurgeDeletedUserModal from './purge-deleted-user-modal'
import DeleteUserModal from './delete-user-modal'
import RevokeSessionsModal from './revoke-sessions-modal'
import BatchActionBar from './batch-action-bar'
import BatchDeleteUsersModal from './batch-delete-users-modal'
import BatchRevokeSessionsModal from './batch-revoke-sessions-modal'
import BatchRestoreUsersModal from './batch-restore-users-modal'
import BatchPurgeUsersModal from './batch-purge-users-modal'
import BatchUserActionModal, {
  type BatchUserActionKind,
} from './list/batch-user-action-modal'
import {
  authFilterOptions,
  roleFilterOptions,
  statusFilterOptions,
} from './list/list-filters'
import { listUrlSearch, readListUrlState } from './list/list-url-state'
import LoginMethodBadges from './list/login-method-badges'
import {
  PAGE_SIZES,
  type ActiveUser,
  type DeletedUserRecord,
  type ProviderOption,
  type SortBy,
  type SortOrder,
  type StatusFilter,
  type EnabledLogins,
  type UserListCounts,
} from './list/list-types'
import {
  ActionIcon,
  AdminBadge,
  AdminTable,
  useCompactTable,
  EmptyRow,
  FilterHeader,
  ListFooter,
  ListSearch,
  ListToolbar,
  MoreActions,
  RowActions,
  SortButton,
  SortHeader,
  useDebouncedSearch,
} from '@/shared/components/admin-panel'

// Read from the page's JSON meta tag; absent when the server did not render it
function readInitialUsers(): UsersResponse | undefined {
  const content = document.head
    .querySelector('meta[name="ol-admin-initial-users"]')
    ?.getAttribute('content')
  if (!content) return undefined
  try {
    return JSON.parse(content) as UsersResponse
  } catch {
    return undefined
  }
}

interface UsersResponse {
  users: ActiveUser[]
  total: number
  page?: number
  totalPages: number
  counts: UserListCounts
  providers?: ProviderOption[]
  enabledLogins?: EnabledLogins
}

interface DeletedUsersResponse extends Omit<UsersResponse, 'users'> {
  deletedUsers: DeletedUserRecord[]
}

const DELETED_SORTS: SortBy[] = ['deletedAt', 'name', 'email']
const EMPTY_COUNTS: UserListCounts = { status: {}, auth: {}, role: {} }

export default function AdminUserListPage() {
  const { t } = useTranslation()
  const compact = useCompactTable()
  // The first page of active users, rendered by the server for the URL's query
  const initialUsersRef = useRef<UsersResponse | undefined>(
    readInitialUsers()
  )
  // The list state comes from the URL, so a reload or shared link keeps it
  const [initialState] = useState(() =>
    readListUrlState(window.location.search)
  )
  // The "deleted" status filter switches to the deleted-users view.
  const [status, setStatus] = useState<StatusFilter>(initialState.status)
  const tab: 'active' | 'deleted' = status === 'deleted' ? 'deleted' : 'active'
  const [auth, setAuth] = useState(initialState.auth)
  const [role, setRole] = useState(initialState.role)
  const [sortBy, setSortBy] = useState<SortBy>(initialState.sortBy)
  const [sortOrder, setSortOrder] = useState<SortOrder>(initialState.sortOrder)
  const [pageSize, setPageSize] = useState(initialState.pageSize)
  const [counts, setCounts] = useState<UserListCounts>(
    initialUsersRef.current?.counts ?? EMPTY_COUNTS
  )
  const [providers, setProviders] = useState<ProviderOption[]>(
    initialUsersRef.current?.providers ?? []
  )
  const [enabledLogins, setEnabledLogins] = useState<EnabledLogins>(
    initialUsersRef.current?.enabledLogins ?? { ldap: false, saml: false }
  )
  const [search, setSearch] = useState(initialState.search)
  const [page, setPage] = useState(initialState.page)
  const [isLoading, setIsLoading] = useState(false)
  const [hasLoaded, setHasLoaded] = useState(Boolean(initialUsersRef.current))
  const [error, setError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useActionNotice()
  const [actionError, setActionError] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  // The SSO-only account option needs an external login to sign in with
  const ssoEnabled =
    enabledLogins.ldap || enabledLogins.saml || providers.some(p => p.configured)
  const [transferUser, setTransferUser] = useState<{
    user: ActiveUser
    projectCount: number
  } | null>(null)
  const [resetLink, setResetLink] = useState<{
    email: string
    link: string
    expiresAt?: string
    activation?: boolean
  } | null>(null)

  const [activeData, setActiveData] = useState<{
    users: ActiveUser[]
    total: number
    totalPages: number
  }>(() =>
    initialUsersRef.current
      ? {
          users: initialUsersRef.current.users,
          total: initialUsersRef.current.total,
          totalPages: initialUsersRef.current.totalPages,
        }
      : { users: [], total: 0, totalPages: 1 }
  )

  const [deletedData, setDeletedData] = useState<{
    deletedUsers: DeletedUserRecord[]
    total: number
    totalPages: number
  }>({ deletedUsers: [], total: 0, totalPages: 1 })

  // Selection states
  const [selectedActiveUsers, setSelectedActiveUsers] = useState<
    Map<string, ActiveUser>
  >(new Map())
  const [selectedDeletedUsers, setSelectedDeletedUsers] = useState<
    Map<string, DeletedUserRecord>
  >(new Map())

  // Single-action Modals
  const [userToRestore, setUserToRestore] = useState<DeletedUserRecord | null>(
    null
  )
  const [userToPurge, setUserToPurge] = useState<DeletedUserRecord | null>(null)
  const [userToDelete, setUserToDelete] = useState<ActiveUser | null>(null)
  const [userToRevokeSessions, setUserToRevokeSessions] =
    useState<ActiveUser | null>(null)
  const [showCreateModal, setShowCreateModal] = useState(false)

  // Batch-action Modals
  const [showBatchDeleteModal, setShowBatchDeleteModal] = useState(false)
  const [showBatchRevokeModal, setShowBatchRevokeModal] = useState(false)
  const [showBatchRestoreModal, setShowBatchRestoreModal] = useState(false)
  const [showBatchPurgeModal, setShowBatchPurgeModal] = useState(false)
  const [batchKind, setBatchKind] = useState<BatchUserActionKind | null>(null)

  const currentUserId = getMeta('ol-user_id') as string | undefined

  // Indeterminate refs for header checkboxes
  const activeHeaderCheckboxRef = useRef<HTMLInputElement | null>(null)
  const deletedHeaderCheckboxRef = useRef<HTMLInputElement | null>(null)

  useAutoDismiss(Boolean(actionError && error), () => setError(null), ACTION_NOTICE_MS, error)

  const searchInput = useDebouncedSearch(initialState.search, value => {
    setSearch(value)
    setPage(1)
  })

  const fetchData = useCallback(async () => {
    // A newer query supersedes any request still in flight
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const { signal } = controller
    // The server-rendered first page answers the first load only
    const preloaded = initialUsersRef.current
    initialUsersRef.current = undefined

    setActionError(false)
    setIsLoading(true)
    setError(null)
    try {
      if (tab === 'active') {
        const res =
          preloaded ??
          (await getJSON<UsersResponse>(
            `/admin/users/api/users?${new URLSearchParams({
              search,
              page: page.toString(),
              limit: pageSize.toString(),
              sortBy,
              sortOrder,
              status,
              auth,
              role,
            }).toString()}`,
            { signal }
          ))
        if (signal.aborted || !res) return
        setActiveData(res)
        setCounts(res.counts ?? EMPTY_COUNTS)
        setProviders(res.providers ?? [])
        if (res.enabledLogins) setEnabledLogins(res.enabledLogins)
        // The server moves a page past the last one back to the last page
        if (res.page !== undefined && res.page !== page) setPage(res.page)
      } else {
        const deletedRes = await getJSON<DeletedUsersResponse>(
          `/admin/users/api/deleted-users?${new URLSearchParams({
            search,
            page: page.toString(),
            limit: pageSize.toString(),
            auth,
            role,
            sortBy,
            sortOrder,
          }).toString()}`,
          { signal }
        )
        if (signal.aborted || !deletedRes) return
        setDeletedData(deletedRes)
        setCounts(deletedRes.counts ?? EMPTY_COUNTS)
        setProviders(deletedRes.providers ?? [])
        if (deletedRes.enabledLogins) setEnabledLogins(deletedRes.enabledLogins)
        if (deletedRes.page !== undefined && deletedRes.page !== page) {
          setPage(deletedRes.page)
        }
      }
      setHasLoaded(true)
    } catch (err: any) {
      if (signal.aborted) return
      setError(
        err?.message ||
          t('admin_load_user_directory_failed', 'Failed to load user directory')
      )
    } finally {
      if (!signal.aborted) setIsLoading(false)
    }
  }, [tab, search, page, pageSize, sortBy, sortOrder, status, auth, role, t])

  useEffect(() => {
    fetchData()
    return () => abortRef.current?.abort()
  }, [fetchData])

  // Each list query is its own URL, so a reload or a shared link opens it again
  useEffect(() => {
    const query = listUrlSearch({
      page,
      pageSize,
      status,
      auth,
      role,
      search,
      sortBy,
      sortOrder,
    })
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${query}`
    )
  }, [page, pageSize, status, auth, role, search, sortBy, sortOrder])

  // Selections belong to the rows on screen; a new query starts with none
  useEffect(() => {
    setSelectedActiveUsers(new Map())
    setSelectedDeletedUsers(new Map())
  }, [page, pageSize, status, auth, role, search, sortBy, sortOrder])

  function handleStatusChange(nextStatus: StatusFilter) {
    const nextTab = nextStatus === 'deleted' ? 'deleted' : 'active'
    if (nextTab !== tab) {
      setError(null)
      setSuccessMessage(null)
    }
    // the deleted view sorts by deletion date; the active view by sign-up date
    if (nextTab === 'deleted' && !DELETED_SORTS.includes(sortBy)) {
      setSortBy('deletedAt')
      setSortOrder('desc')
    } else if (nextTab === 'active' && sortBy === 'deletedAt') {
      setSortBy('signUpDate')
      setSortOrder('desc')
    }
    setStatus(nextStatus)
    setPage(1)
  }

  function handleAuthChange(nextAuth: string) {
    setAuth(nextAuth)
    setPage(1)
  }

  function handleRoleChange(nextRole: string) {
    setRole(nextRole)
    setPage(1)
  }

  function handlePageSizeChange(nextSize: number) {
    setPageSize(nextSize)
    setPage(1)
  }

  // Names and emails start A to Z; dates start with the newest
  function handleSort(column: SortBy) {
    if (sortBy === column) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')
    } else {
      setSortBy(column)
      setSortOrder(column === 'name' || column === 'email' ? 'asc' : 'desc')
    }
    setPage(1)
  }

  function handleRestoreSuccess(msgOrCount?: string | number) {
    setUserToRestore(null)
    if (typeof msgOrCount === 'number') {
      setSuccessMessage(
        msgOrCount === 1
          ? t(
              'admin_user_restored_with_projects_one',
              'User restored successfully (1 project restored)'
            )
          : t(
              'admin_user_restored_with_projects_other',
              'User restored successfully (__count__ projects restored)',
              { count: msgOrCount }
            )
      )
    } else if (msgOrCount) {
      setSuccessMessage(msgOrCount)
    } else {
      setSuccessMessage(
        t('admin_user_restored_success', 'User restored successfully')
      )
    }
    fetchData()
  }

  function handlePurgeSuccess(msg?: string) {
    setUserToPurge(null)
    if (msg) {
      setSuccessMessage(msg)
    } else {
      setSuccessMessage(
        t('admin_user_purged_success', 'User record purged permanently')
      )
    }
    fetchData()
  }

  function handleCreateSuccess(msg?: string) {
    setShowCreateModal(false)
    if (msg) {
      setSuccessMessage(msg)
    }
    fetchData()
  }

  async function handleToggleSuspended(user: ActiveUser) {
    try {
      await postJSON(`/admin/users/api/users/${user._id}/suspend`, {
        body: { suspended: !user.suspended },
      })
      setSuccessMessage(
        user.suspended
          ? t('admin_account_enabled_success', 'Account enabled.')
          : t('admin_account_suspended_success', 'Account suspended.')
      )
      fetchData()
    } catch (err) {
      setActionError(true)
      setError(adminErrorMessage(t, err, t('admin_account_status_failed', 'Failed to update account status')))
    }
  }

  async function handleTransferProjects(user: ActiveUser) {
    try {
      const { total } = await getJSON<{ total: number }>(
        `/admin/users/api/users/${user._id}/projects?limit=1`
      )
      if (total > 0) {
        setTransferUser({ user, projectCount: total })
      } else {
        setActionError(true)
        setError(t('admin_no_owned_projects', 'This user does not own any projects.'))
      }
    } catch (err) {
      setActionError(true)
      setError(adminErrorMessage(t, err, t('admin_load_projects_failed', 'Failed to load user projects')))
    }
  }

  async function handleSendAccountEmail(user: ActiveUser) {
    const activation = user.status === 'pending'
    try {
      const result = await postJSON<{ emailSent: boolean; link: string; expiresAt: string }>(
        `/admin/users/api/users/${user._id}/${activation ? 'send-activation' : 'send-password-reset'}`,
        { body: {} }
      )
      if (result.emailSent) {
        setSuccessMessage(activation
          ? t('admin_activation_email_sent_to', 'Activation email sent to __email__.', { email: user.email })
          : t('admin_password_reset_email_sent', 'Password reset email sent to __email__.', { email: user.email }))
      } else {
        setResetLink({ email: user.email, link: result.link, expiresAt: result.expiresAt, activation })
      }
    } catch {
      setActionError(true)
      setError(activation
        ? t('admin_activation_email_failed', 'Failed to send activation email')
        : t('admin_password_reset_email_failed', 'Failed to send password reset email'))
    }
  }

  async function handleCopyResetLink(user: ActiveUser) {
    const activation = user.status === 'pending'
    try {
      if (activation) {
        const res = await postJSON<{ link: string; expiresAt: string }>(
          `/admin/users/api/users/${user._id}/activation-link`
        )
        setResetLink({ email: user.email, link: res.link, expiresAt: res.expiresAt, activation: true })
      } else {
        const res = await postJSON<{ resetUrl: string; expiresAt?: string }>(
          `/admin/users/api/users/${user._id}/password-reset-link`
        )
        setResetLink({ email: user.email, link: res.resetUrl, expiresAt: res.expiresAt })
      }
    } catch (err: any) {
      setActionError(true)
      setError(activation && err?.data?.error === 'activation_link_not_found'
        ? t('admin_activation_link_unavailable', 'No valid activation link is available. Send a new activation email to create one.')
        : t('admin_generate_reset_link_failed', 'Failed to generate reset link'))
    }
  }

  async function handleToggleAdmin(user: ActiveUser) {
    try {
      const newIsAdmin = !user.isAdmin
      await postJSON(`/admin/users/api/users/${user._id}/admin`, {
        body: { isAdmin: newIsAdmin },
      })
      setSuccessMessage(
        newIsAdmin
          ? t(
              'admin_granted_admin_to_user',
              'Granted site admin privileges to __email__.',
              { email: user.email }
            )
          : t(
              'admin_revoked_admin_from_user',
              'Revoked site admin privileges from __email__.',
              { email: user.email }
            )
      )
      fetchData()
    } catch (err: any) {
      setActionError(true)
      setError(
        adminErrorMessage(t, err, t('admin_update_admin_status_failed', 'Failed to update admin status'))
      )
    }
  }

  // Active Users Selection Handlers
  // The own account is never selected: most batch actions refuse it
  const selectableActiveUsers = activeData.users.filter(
    u => u._id !== currentUserId
  )
  const allVisibleActiveSelected =
    selectableActiveUsers.length > 0 &&
    selectableActiveUsers.every(u => selectedActiveUsers.has(u._id))
  const someVisibleActiveSelected =
    selectableActiveUsers.some(u => selectedActiveUsers.has(u._id)) &&
    !allVisibleActiveSelected

  useEffect(() => {
    if (activeHeaderCheckboxRef.current) {
      activeHeaderCheckboxRef.current.indeterminate = someVisibleActiveSelected
    }
  }, [someVisibleActiveSelected])

  function handleToggleSelectAllActive() {
    const nextMap = new Map(selectedActiveUsers)
    if (allVisibleActiveSelected) {
      for (const u of selectableActiveUsers) {
        nextMap.delete(u._id)
      }
    } else {
      for (const u of selectableActiveUsers) {
        nextMap.set(u._id, u)
      }
    }
    setSelectedActiveUsers(nextMap)
  }

  function handleToggleActiveUser(user: ActiveUser) {
    const nextMap = new Map(selectedActiveUsers)
    if (nextMap.has(user._id)) {
      nextMap.delete(user._id)
    } else {
      nextMap.set(user._id, user)
    }
    setSelectedActiveUsers(nextMap)
  }

  // Deleted Users Selection Handlers
  const visibleDeletedRecords = deletedData.deletedUsers
  const allVisibleDeletedSelected =
    visibleDeletedRecords.length > 0 &&
    visibleDeletedRecords.every(r => selectedDeletedUsers.has(r._id))
  const someVisibleDeletedSelected =
    visibleDeletedRecords.some(r => selectedDeletedUsers.has(r._id)) &&
    !allVisibleDeletedSelected

  useEffect(() => {
    if (deletedHeaderCheckboxRef.current) {
      deletedHeaderCheckboxRef.current.indeterminate =
        someVisibleDeletedSelected
    }
  }, [someVisibleDeletedSelected])

  function handleToggleSelectAllDeleted() {
    const nextMap = new Map(selectedDeletedUsers)
    if (allVisibleDeletedSelected) {
      for (const r of visibleDeletedRecords) {
        nextMap.delete(r._id)
      }
    } else {
      for (const r of visibleDeletedRecords) {
        nextMap.set(r._id, r)
      }
    }
    setSelectedDeletedUsers(nextMap)
  }

  function handleToggleDeletedRecord(record: DeletedUserRecord) {
    const nextMap = new Map(selectedDeletedUsers)
    if (nextMap.has(record._id)) {
      nextMap.delete(record._id)
    } else {
      nextMap.set(record._id, record)
    }
    setSelectedDeletedUsers(nextMap)
  }

  const identityHeader = (
    <th
      scope="col"
      aria-sort={sortBy === 'name' || sortBy === 'email'
        ? sortOrder === 'asc' ? 'ascending' : 'descending'
        : 'none'}
    >
      <div className="d-flex flex-wrap gap-2">
        <SortButton
          label={t('name', 'Name')}
          active={sortBy === 'name'}
          order={sortOrder}
          onSort={() => handleSort('name')}
        />
        <SortButton
          label={t('email', 'Email')}
          active={sortBy === 'email'}
          order={sortOrder}
          onSort={() => handleSort('email')}
        />
      </div>
    </th>
  )

  const currentTotal = tab === 'active' ? activeData.total : deletedData.total
  const currentTotalPages =
    tab === 'active' ? activeData.totalPages : deletedData.totalPages
  const selectedCount =
    tab === 'active' ? selectedActiveUsers.size : selectedDeletedUsers.size
  const selectedAccounts = Array.from(selectedActiveUsers.values())
  const selfSelected = Boolean(
    currentUserId && selectedActiveUsers.has(currentUserId)
  )

  const statusOptions = statusFilterOptions(t, counts)
  const authOptions = authFilterOptions({
    t,
    counts,
    providers,
    enabledLogins,
    auth,
  })
  const roleOptions = roleFilterOptions(t, counts)

  function roleBadge(isAdmin?: boolean) {
    return isAdmin ? (
      <AdminBadge variant="info">{t('admin_menu_label', 'Admin')}</AdminBadge>
    ) : (
      <AdminBadge>{t('admin_status_user', 'User')}</AdminBadge>
    )
  }

  const columnFilters = (
    <>
      <FilterHeader
        inline={compact}
        id="admin-users-filter-auth"
        title={t('admin_login_methods', 'Login method')}
        options={authOptions}
        value={auth}
        onChange={handleAuthChange}
      />
      <FilterHeader
        inline={compact}
        id="admin-users-filter-role"
        title={t('role', 'Role')}
        options={roleOptions}
        value={role}
        onChange={handleRoleChange}
      />
      {tab === 'active' && (
        <FilterHeader
          inline={compact}
          id="admin-users-filter-status"
          title={t('status', 'Status')}
          options={statusOptions}
          value={status}
          onChange={value =>
            handleStatusChange(value as StatusFilter)
          }
        />
      )}
    </>
  )

  return (
    <div className="row">
      <div className="col-12">
        <OLCard>
          <div className="page-header">
            <h1>{t('admin_user_management', 'User Management')}</h1>
          </div>
          <UsersNavTabs active="users" />

          {successMessage ? (
            <Notification
              type="success"
              content={successMessage}
              className="mb-4"
            />
          ) : null}

          {error ? (
            <Notification type="error" content={error} className="mb-4" />
          ) : null}

          <div className="ol-tabs">
            <div className="nav-tabs-container">
              <ul className="nav nav-tabs align-left" role="tablist">
                <li role="presentation">
                  <button
                    type="button"
                    role="tab"
                    className={`nav-link ${tab === 'active' ? 'active' : ''}`}
                    aria-selected={tab === 'active'}
                    onClick={() => handleStatusChange('all')}
                  >
                    {t(
                      'admin_active_users_tab',
                      'Active Users (__count__)',
                      { count: counts.status.all ?? activeData.total }
                    )}
                  </button>
                </li>
                <li role="presentation">
                  <button
                    type="button"
                    role="tab"
                    className={`nav-link ${tab === 'deleted' ? 'active' : ''}`}
                    aria-selected={tab === 'deleted'}
                    onClick={() => handleStatusChange('deleted')}
                  >
                    {t(
                      'admin_deleted_users_tab',
                      'Deleted Users (__count__)',
                      { count: counts.status.deleted ?? deletedData.total }
                    )}
                  </button>
                </li>
              </ul>
            </div>

            <div className="tab-content">
              <div className="tab-pane active" role="tabpanel">
                <p className="text-muted mb-4">
                  {tab === 'active'
                    ? t(
                        'admin_active_users_description',
                        'Manage all active and registered user accounts on this Overleaf instance.'
                      )
                    : t(
                        'admin_deleted_users_description',
                        'Review soft-deleted user accounts, restore projects, or permanently purge accounts.'
                      )}
                </p>

                <ListToolbar
                  search={
                    <ListSearch
                      value={searchInput.value}
                      onChange={searchInput.onChange}
                      placeholder={t(
                        'admin_search_users_name_email_or_id',
                        'Search by name, email or ID...'
                      )}
                    />
                  }
                  actions={
                    <>
                      <BatchActionBar
                        selectedCount={selectedCount}
                        tab={tab}
                        selfSelected={selfSelected}
                        activationEligible={selectedAccounts.every(user =>
                          user.status === 'pending' && !user.suspended &&
                          user.authMethods?.some(method => method.type === 'local')
                        )}
                        canSuspend={selectedAccounts.every(user => !user.suspended)}
                        canUnsuspend={selectedAccounts.every(user => Boolean(user.suspended))}
                        canGrantAdmin={selectedAccounts.every(user => !user.isAdmin)}
                        canRevokeAdmin={selectedAccounts.every(user => Boolean(user.isAdmin))}
                        onDeselectAll={() => {
                          if (tab === 'active') {
                            setSelectedActiveUsers(new Map())
                          } else {
                            setSelectedDeletedUsers(new Map())
                          }
                        }}
                        onAction={kind => setBatchKind(kind)}
                        onRevokeSessions={() => setShowBatchRevokeModal(true)}
                        onDelete={() => setShowBatchDeleteModal(true)}
                        onRestore={() => setShowBatchRestoreModal(true)}
                        onPurge={() => setShowBatchPurgeModal(true)}
                      />
                      {tab === 'active' ? (
                        <OLButton
                          variant="primary"
                          leadingIcon="person_add"
                          onClick={() => setShowCreateModal(true)}
                        >
                          {t('admin_add_new_users', 'Add new users')}
                        </OLButton>
                      ) : null}
                    </>
                  }
                />

                {compact && (
                  <div className="admin-panel-compact-filters">
                    {columnFilters}
                    {tab === 'deleted' && (
                      <SortButton
                        label={t('admin_deleted_at', 'Deleted At')}
                        active={sortBy === 'deletedAt'}
                        order={sortOrder}
                        onSort={() => handleSort('deletedAt')}
                      />
                    )}
                  </div>
                )}

                {/* Matches among deleted users, shown from the active view */}
                {search && tab === 'active' && counts.status.deleted > 0 ? (
                  <p className="admin-panel-hint">
                    {t(
                      'admin_matching_deleted_users',
                      '__count__ matching deleted users',
                      { count: counts.status.deleted }
                    )}{' '}
                    <button
                      type="button"
                      className="admin-panel-link-button"
                      onClick={() => handleStatusChange('deleted')}
                    >
                      {t('admin_show_matches', 'Show')}
                    </button>
                  </p>
                ) : null}
                {search && tab === 'deleted' ? (
                  <p className="admin-panel-hint">
                    <button
                      type="button"
                      className="admin-panel-link-button"
                      onClick={() => handleStatusChange('all')}
                    >
                      {t('hide', 'Hide')}
                    </button>
                  </p>
                ) : null}

                {!hasLoaded ? (
                  <div className="text-center py-5">
                    <OLSpinner />
                  </div>
                ) : tab === 'active' ? (
                  <AdminTable loading={isLoading}>
                    <thead>
                      <tr>
                        <th scope="col" className="admin-panel-cell-checkbox">
                          <OLFormCheckbox
                            inputRef={activeHeaderCheckboxRef}
                            autoComplete="off"
                            checked={allVisibleActiveSelected}
                            onChange={handleToggleSelectAllActive}
                            aria-label={t(
                              'admin_select_all_active_users',
                              'Select all active users on page'
                            )}
                          />
                        </th>
                        {identityHeader}
                        {!compact && columnFilters}
                        <SortHeader
                          label={t('admin_signed_up', 'Signed up')}
                          active={sortBy === 'signUpDate'}
                          order={sortOrder}
                          onSort={() => handleSort('signUpDate')}
                          className="d-none d-xl-table-cell"
                        />
                        <SortHeader
                          label={t('last_logged_in', 'Last logged in')}
                          active={sortBy === 'lastLoggedIn'}
                          order={sortOrder}
                          onSort={() => handleSort('lastLoggedIn')}
                          className="d-none d-md-table-cell"
                        />
                        <SortHeader
                          label={t('admin_last_active', 'Last Active')}
                          active={sortBy === 'lastActive'}
                          order={sortOrder}
                          onSort={() => handleSort('lastActive')}
                          className="d-none d-lg-table-cell"
                        />
                        <th scope="col" className="admin-panel-cell-actions">
                          {t('actions', 'Actions')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeData.users.length === 0 ? (
                        <EmptyRow colSpan={9}>
                          {t('admin_no_active_users_found', 'No active users found.')}
                        </EmptyRow>
                      ) : (
                        activeData.users.map(user => {
                          const fullName = [user.first_name, user.last_name]
                            .filter(Boolean)
                            .join(' ')
                          const isSelected = selectedActiveUsers.has(user._id)
                          const isSelf = user._id === currentUserId

                          const loginMethods = <LoginMethodBadges authMethods={user.authMethods} />
                          const accountRole = roleBadge(user.isAdmin)
                          const statusBadge = (
                            <UserStatusBadge status={user.status} holdingAccount={user.holdingAccount} />
                          )
                          return (
                            <tr
                              key={user._id}
                              className={isSelected ? 'table-active' : undefined}
                            >
                              <td className="admin-panel-cell-checkbox">
                                <OLFormCheckbox
                                  autoComplete="off"
                                  checked={isSelected}
                                  disabled={isSelf}
                                  title={
                                    isSelf
                                      ? t(
                                          'admin_own_account_not_selectable',
                                          'You cannot select your own account'
                                        )
                                      : undefined
                                  }
                                  onChange={() => handleToggleActiveUser(user)}
                                  aria-label={t(
                                    'admin_select_user_aria',
                                    'Select user __email__',
                                    { email: user.email }
                                  )}
                                />
                              </td>
                              <td className="admin-panel-cell-user admin-panel-mobile-identity">
                                <div className="admin-panel-primary">
                                  <a href={`/admin/users/${user._id}`}>
                                    {fullName || user.email}
                                  </a>
                                  {isSelf ? (
                                    <AdminBadge variant="info">
                                      {t('you', 'You')}
                                    </AdminBadge>
                                  ) : null}
                                  {user.matchedEmails?.length ? (
                                    <AdminBadge variant="info">
                                      {t('primary', 'Primary')}
                                    </AdminBadge>
                                  ) : null}
                                </div>
                                {fullName ? (
                                  <div className="admin-panel-secondary admin-panel-cell-break">
                                    {user.email}
                                  </div>
                                ) : null}
                                {user.matchedEmails?.map(match => (
                                  <div
                                    key={match.email}
                                    className="admin-panel-secondary admin-panel-cell-break"
                                  >
                                    {t(
                                      'admin_matched_by_email',
                                      'Matched secondary email: __email__',
                                      { email: match.email }
                                    )}
                                  </div>
                                ))}
                                {compact && (
                                  <div className="admin-panel-badges mt-1">
                                    {loginMethods}
                                    {accountRole}
                                    {statusBadge}
                                  </div>
                                )}
                              </td>
                              {!compact && (
                                <>
                                  <td>{loginMethods}</td>
                                  <td>{accountRole}</td>
                                  <td>{statusBadge}</td>
                                </>
                              )}
                              <td className="d-none d-xl-table-cell">
                                {user.signUpDate ? (
                                  <RelativeDate date={user.signUpDate} />
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td className="d-none d-md-table-cell">
                                {user.lastLoggedIn ? (
                                  <RelativeDate date={user.lastLoggedIn} />
                                ) : (
                                  t('admin_never', 'Never')
                                )}
                              </td>
                              <td className="d-none d-lg-table-cell">
                                {user.lastActive ? (
                                  <RelativeDate date={user.lastActive} />
                                ) : (
                                  t('admin_never', 'Never')
                                )}
                              </td>
                              <td className="admin-panel-cell-actions">
                                <RowActions>
                                  <ActionIcon
                                    id={`active-user-manage-${user._id}`}
                                    icon="manage_accounts"
                                    label={t('admin_manage', 'Manage')}
                                    href={`/admin/users/${user._id}`}
                                  />
                                  <ActionIcon
                                    id={`active-user-suspend-${user._id}`}
                                    icon={user.suspended ? 'lock_open' : 'block'}
                                    label={
                                      user.suspended
                                        ? t('admin_enable_account', 'Enable Account')
                                        : t('admin_suspend_account', 'Suspend Account')
                                    }
                                    disabled={isSelf}
                                    onClick={() => handleToggleSuspended(user)}
                                  />
                                  <MoreActions
                                    id={`active-user-actions-${user._id}`}
                                    actions={[
                                      {
                                        key: 'transfer',
                                        label: t(
                                          'admin_transfer_all_projects',
                                          'Transfer All Projects'
                                        ),
                                        icon: 'drive_file_move',
                                        disabled: isSelf,
                                        onClick: () => handleTransferProjects(user),
                                      },
                                      {
                                        key: 'send-account-email',
                                        label: user.status === 'pending'
                                          ? t('admin_send_activation_email', 'Send activation email')
                                          : t('admin_send_password_reset_email', 'Send Password Reset Email'),
                                        icon: 'mail',
                                        disabled: isSelf || user.suspended || !['pending', 'active', 'inactive'].includes(user.status || '') || !user.authMethods?.some(method => method.type === 'local'),
                                        onClick: () => handleSendAccountEmail(user),
                                      },
                                      {
                                        key: 'reset-link',
                                        label: user.status === 'pending'
                                          ? t('admin_copy_activation_link', 'Copy activation link')
                                          : t('admin_copy_reset_link', 'Copy password reset link'),
                                        icon: 'link',
                                        disabled: isSelf || user.suspended || !['pending', 'active', 'inactive'].includes(user.status || '') || !user.authMethods?.some(method => method.type === 'local'),
                                        onClick: () => handleCopyResetLink(user),
                                      },
                                      {
                                        key: 'revoke-sessions',
                                        label: t(
                                          'admin_revoke_all_sessions',
                                          'Revoke All Sessions'
                                        ),
                                        icon: 'logout',
                                        onClick: () =>
                                          setUserToRevokeSessions(user),
                                      },
                                      {
                                        key: 'admin',
                                        label: user.isAdmin
                                          ? t(
                                              'admin_revoke_site_admin',
                                              'Revoke Site Admin'
                                            )
                                          : t(
                                              'admin_grant_site_admin',
                                              'Grant Site Admin'
                                            ),
                                        icon: user.isAdmin
                                          ? 'remove_moderator'
                                          : 'shield',
                                        disabled: isSelf,
                                        onClick: () => handleToggleAdmin(user),
                                      },
                                      {
                                        key: 'delete',
                                        label: t(
                                          'admin_delete_account',
                                          'Delete Account'
                                        ),
                                        icon: 'delete',
                                        danger: true,
                                        disabled: isSelf,
                                        separated: true,
                                        onClick: () => setUserToDelete(user),
                                      },
                                    ]}
                                  />
                                </RowActions>
                              </td>
                            </tr>
                          )
                        })
                      )}
                    </tbody>
                  </AdminTable>
                ) : (
                  <AdminTable loading={isLoading}>
                    <thead>
                      <tr>
                        <th scope="col" className="admin-panel-cell-checkbox">
                          <OLFormCheckbox
                            inputRef={deletedHeaderCheckboxRef}
                            autoComplete="off"
                            checked={allVisibleDeletedSelected}
                            onChange={handleToggleSelectAllDeleted}
                            aria-label={t(
                              'admin_select_all_deleted_users',
                              'Select all deleted users on page'
                            )}
                          />
                        </th>
                        {identityHeader}
                        {!compact && columnFilters}
                        <SortHeader
                          label={t('admin_deleted_at', 'Deleted At')}
                          active={sortBy === 'deletedAt'}
                          order={sortOrder}
                          onSort={() => handleSort('deletedAt')}
                          className="d-none d-md-table-cell"
                        />
                        <th scope="col" className="admin-panel-cell-actions">
                          {t('actions', 'Actions')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {deletedData.deletedUsers.length === 0 ? (
                        <EmptyRow colSpan={6}>
                          {t(
                            'admin_no_deleted_users_found',
                            'No soft-deleted users found.'
                          )}
                        </EmptyRow>
                      ) : (
                        deletedData.deletedUsers.map(record => {
                          const email = record.user?.email || '—'
                          const fullName = [
                            record.user?.first_name,
                            record.user?.last_name,
                          ]
                            .filter(Boolean)
                            .join(' ')
                          const isSelected = selectedDeletedUsers.has(
                            record._id
                          )

                          const loginMethods = <LoginMethodBadges authMethods={record.user?.authMethods} />
                          const accountRole = roleBadge(record.user?.isAdmin)
                          const deletedAt = record.deleterData?.deletedAt ? (
                            <RelativeDate date={record.deleterData.deletedAt} />
                          ) : '—'
                          return (
                            <tr
                              key={record._id}
                              className={isSelected ? 'table-active' : undefined}
                            >
                              <td className="admin-panel-cell-checkbox">
                                <OLFormCheckbox
                                  autoComplete="off"
                                  checked={isSelected}
                                  onChange={() =>
                                    handleToggleDeletedRecord(record)
                                  }
                                  aria-label={t(
                                    'admin_select_deleted_user_aria',
                                    'Select deleted user __email__',
                                    { email }
                                  )}
                                />
                              </td>
                              <td className="admin-panel-cell-user admin-panel-mobile-identity">
                                <div className="admin-panel-primary">
                                  {record.deleterData?.deletedUserId ? (
                                    <a href={`/admin/users/${record.deleterData.deletedUserId}`}>
                                      {fullName || email}
                                    </a>
                                  ) : (
                                    fullName || email
                                  )}
                                </div>
                                {fullName ? (
                                  <div className="admin-panel-secondary admin-panel-cell-break">
                                    {email}
                                  </div>
                                ) : null}
                                {compact && (
                                  <div className="admin-panel-badges mt-1">
                                    {loginMethods}
                                    {accountRole}
                                    <span className="admin-panel-secondary">
                                      {t('admin_deleted_at', 'Deleted At')}: {deletedAt}
                                    </span>
                                  </div>
                                )}
                              </td>
                              {!compact && (
                                <>
                                  <td>{loginMethods}</td>
                                  <td>{accountRole}</td>
                                  <td>{deletedAt}</td>
                                </>
                              )}
                              <td className="admin-panel-cell-actions">
                                <RowActions>
                                  <ActionIcon
                                    id={`deleted-user-restore-${record._id}`}
                                    icon="restore"
                                    label={t('restore', 'Restore')}
                                    onClick={() => setUserToRestore(record)}
                                  />
                                  <MoreActions
                                    id={`deleted-user-actions-${record._id}`}
                                    actions={[
                                      {
                                        key: 'purge',
                                        label: t(
                                          'admin_delete_permanently',
                                          'Delete Permanently'
                                        ),
                                        icon: 'delete_forever',
                                        danger: true,
                                        onClick: () => setUserToPurge(record),
                                      },
                                    ]}
                                  />
                                </RowActions>
                              </td>
                            </tr>
                          )
                        })
                      )}
                    </tbody>
                  </AdminTable>
                )}

                {/* Always shown, so the count and the page stay visible */}
                <ListFooter
                  id="admin-users"
                  disabled={isLoading}
                  total={currentTotal}
                  page={page}
                  totalPages={currentTotalPages}
                  onPageChange={setPage}
                  pageSize={pageSize}
                  pageSizes={PAGE_SIZES}
                  onPageSizeChange={handlePageSizeChange}
                />
              </div>
            </div>
          </div>
        </OLCard>

        {/* Single Item Modals */}
        <RestoreUserModal
          show={userToRestore !== null}
          user={userToRestore}
          onHide={() => setUserToRestore(null)}
          onSuccess={handleRestoreSuccess}
        />

        <PurgeDeletedUserModal
          show={userToPurge !== null}
          userRecord={userToPurge}
          onHide={() => setUserToPurge(null)}
          onSuccess={handlePurgeSuccess}
        />

        <CreateUsersModal
          show={showCreateModal}
          onHide={() => setShowCreateModal(false)}
          onSuccess={handleCreateSuccess}
          ssoEnabled={ssoEnabled}
        />

        {transferUser ? (
          <TransferProjectModal
            show
            onHide={() => setTransferUser(null)}
            fromUserId={transferUser.user._id}
            fromUserEmail={transferUser.user.email}
            isBulk
            totalProjectCount={transferUser.projectCount}
            onSuccess={message => {
              setSuccessMessage(message)
              fetchData()
            }}
          />
        ) : null}

        {resetLink ? (
          <ResetLinkModal
            show
            onHide={() => setResetLink(null)}
            email={resetLink.email}
            link={resetLink.link}
            expiresAt={resetLink.expiresAt}
            activation={resetLink.activation}
          />
        ) : null}

        {userToDelete ? (
          <DeleteUserModal
            show={userToDelete !== null}
            userId={userToDelete._id}
            userEmail={userToDelete.email}
            onHide={() => setUserToDelete(null)}
            onSuccess={() => {
              setUserToDelete(null)
              setSuccessMessage(
                t(
                  'admin_account_deleted_success',
                  'Account __email__ successfully deleted.',
                  { email: userToDelete.email }
                )
              )
              fetchData()
            }}
          />
        ) : null}

        {userToRevokeSessions ? (
          <RevokeSessionsModal
            show={userToRevokeSessions !== null}
            userId={userToRevokeSessions._id}
            userEmail={userToRevokeSessions.email}
            isSelf={Boolean(
              currentUserId && currentUserId === userToRevokeSessions._id
            )}
            onHide={() => setUserToRevokeSessions(null)}
            onSuccess={count => {
              setUserToRevokeSessions(null)
              setSuccessMessage(
                count === 1
                  ? t(
                      'admin_revoked_user_sessions_one',
                      'Successfully revoked 1 active session for __email__.',
                      { email: userToRevokeSessions.email }
                    )
                  : t(
                      'admin_revoked_user_sessions_other',
                      'Successfully revoked __count__ active sessions for __email__.',
                      { count, email: userToRevokeSessions.email }
                    )
              )
            }}
          />
        ) : null}

        {/* Batch Action Modals */}
        {batchKind ? (
          <BatchUserActionModal
            show={batchKind !== null}
            kind={batchKind}
            users={Array.from(selectedActiveUsers.values())}
            onHide={() => setBatchKind(null)}
            onDone={() => {
              setBatchKind(null)
              setSelectedActiveUsers(new Map())
              fetchData()
            }}
          />
        ) : null}

        {showBatchDeleteModal ? (
          <BatchDeleteUsersModal
            show={showBatchDeleteModal}
            users={Array.from(selectedActiveUsers.values())}
            onHide={() => setShowBatchDeleteModal(false)}
            onSuccess={count => {
              setShowBatchDeleteModal(false)
              setSelectedActiveUsers(new Map())
              setSuccessMessage(
                count === 1
                  ? t(
                      'admin_batch_delete_success_one',
                      'Successfully deleted 1 selected account.'
                    )
                  : t(
                      'admin_batch_delete_success_other',
                      'Successfully deleted __count__ selected accounts.',
                      { count }
                    )
              )
              fetchData()
            }}
          />
        ) : null}

        {showBatchRevokeModal ? (
          <BatchRevokeSessionsModal
            show={showBatchRevokeModal}
            users={Array.from(selectedActiveUsers.values())}
            onHide={() => setShowBatchRevokeModal(false)}
            onSuccess={count => {
              setShowBatchRevokeModal(false)
              setSelectedActiveUsers(new Map())
              setSuccessMessage(
                count === 1
                  ? t(
                      'admin_batch_revoke_success_one',
                      'Successfully revoked sessions for 1 selected user.'
                    )
                  : t(
                      'admin_batch_revoke_success_other',
                      'Successfully revoked sessions for __count__ selected users.',
                      { count }
                    )
              )
            }}
          />
        ) : null}

        {showBatchRestoreModal ? (
          <BatchRestoreUsersModal
            show={showBatchRestoreModal}
            records={Array.from(selectedDeletedUsers.values())}
            onHide={() => setShowBatchRestoreModal(false)}
            onSuccess={(count, pCount) => {
              setShowBatchRestoreModal(false)
              setSelectedDeletedUsers(new Map())
              setSuccessMessage(
                t(
                  'admin_batch_restore_success',
                  'Successfully restored __users__ user account(s) and __projects__ project(s).',
                  { users: count, projects: pCount }
                )
              )
              fetchData()
            }}
          />
        ) : null}

        {showBatchPurgeModal ? (
          <BatchPurgeUsersModal
            show={showBatchPurgeModal}
            records={Array.from(selectedDeletedUsers.values())}
            onHide={() => setShowBatchPurgeModal(false)}
            onSuccess={count => {
              setShowBatchPurgeModal(false)
              setSelectedDeletedUsers(new Map())
              setSuccessMessage(
                count === 1
                  ? t(
                      'admin_batch_purge_success_one',
                      'Successfully purged 1 deleted user record permanently.'
                    )
                  : t(
                      'admin_batch_purge_success_other',
                      'Successfully purged __count__ deleted user records permanently.',
                      { count }
                    )
              )
              fetchData()
            }}
          />
        ) : null}
      </div>
    </div>
  )
}
