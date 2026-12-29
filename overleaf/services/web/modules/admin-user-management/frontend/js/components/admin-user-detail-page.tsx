import { useTranslation } from 'react-i18next'
import { ACTION_NOTICE_MS, useActionNotice, useAutoDismiss } from '@/shared/hooks/use-auto-dismiss'
import { useState, useEffect, useCallback, Fragment } from 'react'
import OLCard from '@/shared/components/ol/ol-card'
import OLButton from '@/shared/components/ol/ol-button'
import OLRow from '@/shared/components/ol/ol-row'
import OLCol from '@/shared/components/ol/ol-col'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import Notification from '@/shared/components/notification'
import MaterialIcon from '@/shared/components/material-icon'
import { CopyToClipboard } from '@/shared/components/copy-to-clipboard'
import getMeta from '@/utils/meta'
import { getJSON, postJSON } from '@/infrastructure/fetch-json'
import UserStatusBadge from './user-status-badge'
import { AdminBadge } from '@/shared/components/admin-panel'
import DeleteUserModal from './delete-user-modal'
import RestoreUserModal from './restore-user-modal'
import PurgeDeletedUserModal from './purge-deleted-user-modal'
import LoginMethodBadges from './list/login-method-badges'
import type { AuthMethod } from './list/list-types'
import AdminUserEmailsCard from './admin-user-emails-card'
import AdminUserSessionsCard from './admin-user-sessions-card'
import AdminUserProjectsCard from './admin-user-projects-card'
import AdminUserTemplatesCard from './admin-user-templates-card'
import AdminUserAuditTrailCard from './admin-user-audit-trail-card'
import AdminUserFeaturesTab from './account/admin-user-features-tab'
import AdminUserIntegrationsTab from './account/admin-user-integrations-tab'
import AdminUserAccountStatusCard from './account/admin-user-account-status-card'
import AdminUserPasswordCard from './account/admin-user-password-card'
import { adminErrorMessage } from './account/admin-user-error-message'
import AdminUserAiTab from './ai/admin-user-ai-tab'
import { uiLocale } from '../utils/ui-dates'

interface UserDetail {
  _id: string
  email: string
  first_name?: string
  last_name?: string
  isAdmin?: boolean
  suspended?: boolean
  holdingAccount?: boolean
  signUpDate?: string
  lastActive?: string
  lastLoggedIn?: string
  loginCount?: number
  hasPassword?: boolean
  role?: string
  institution?: string
  lastLoginIp?: string
  authMethods?: AuthMethod[]
  identifiers?: Array<{
    type: 'saml' | 'oidc'
    providerId?: string
    name?: string
    externalUserId?: string
  }>
  locked?: {
    details?: boolean
    isAdmin?: boolean
  }
  emails?: Array<{
    email: string
    confirmedAt?: string | Date
    createdAt?: string
    default?: boolean
  }>
  // a deleted account is read-only here, and can be restored or purged
  deleted?: boolean
  deletedAt?: string
  deleter?: {
    id?: string
    email?: string
    resolved?: boolean
    ipAddress?: string
  }
}

type TabId =
  | 'account'
  | 'features'
  | 'sessions'
  | 'projects'
  | 'integrations'
  | 'ai'
  | 'audit'

const TAB_LABELS: Record<TabId, { key: string; defaultValue: string }> = {
  account: { key: 'account', defaultValue: 'Account' },
  features: { key: 'features', defaultValue: 'Features' },
  sessions: { key: 'sessions', defaultValue: 'Sessions' },
  projects: { key: 'projects', defaultValue: 'Projects' },
  integrations: { key: 'integrations', defaultValue: 'Integrations' },
  ai: { key: 'admin_user_tab_ai', defaultValue: 'AI' },
  audit: { key: 'admin_user_tab_audit_log', defaultValue: 'Audit log' },
}

// The tabs a deleted account has: its details and its log
const DELETED_TABS: TabId[] = ['account', 'audit']

function hasMeta(name: string) {
  return Boolean(document.head.querySelector(`meta[name="${name}"]`))
}

function tabId(tab: TabId) {
  return `admin-user-tab-${tab}`
}

function panelId(tab: TabId) {
  return `admin-user-panel-${tab}`
}

export default function AdminUserDetailPage() {
  const { t } = useTranslation()
  const targetUserId = getMeta('ol-target-user-id') as string

  const githubSyncEnabled = hasMeta('ol-admin-github-sync-enabled')
  const gitlabSyncEnabled = hasMeta('ol-admin-gitlab-sync-enabled')
  const giteaSyncEnabled = hasMeta('ol-admin-gitea-sync-enabled')
  const dropboxSyncEnabled = hasMeta('ol-admin-dropbox-sync-enabled')
  const nextcloudSyncEnabled = hasMeta('ol-admin-nextcloud-sync-enabled')
  const pandocConversionsEnabled = hasMeta(
    'ol-admin-pandoc-conversions-enabled'
  )
  const bulkImportEnabled = hasMeta('ol-admin-bulk-import-enabled')
  const pythonRunnerEnabled = hasMeta('ol-admin-python-runner-enabled')
  const currentPageCompileEnabled = hasMeta(
    'ol-admin-current-page-compile-enabled'
  )
  const phitexEnabled = hasMeta('ol-admin-phitex-enabled')
  const typstEnabled = hasMeta('ol-admin-typst-enabled')
  const templateGalleryEnabled = hasMeta('ol-admin-template-gallery-enabled')
  const offlineEditingEnabled = hasMeta('ol-admin-offline-editing-enabled')
  const gitBridgeEnabled = hasMeta('ol-admin-git-bridge-enabled')
  const mcpEnabled = hasMeta('ol-admin-mcp-enabled')
  const referencesEnabled = hasMeta('ol-admin-references-enabled')
  const referenceManagersEnabled = hasMeta(
    'ol-admin-reference-managers-enabled'
  )
  const driveEnabled = hasMeta('ol-admin-drive-enabled')
  const aiEnabled = hasMeta('ol-admin-ai-enabled')

  const availableTabs: TabId[] = [
    'account',
    'features',
    'sessions',
    'projects',
    'integrations',
    ...(aiEnabled ? (['ai'] as TabId[]) : []),
    'audit',
  ]

  const [selectedTab, setTab] = useState<TabId>(() => {
    const fromHash = window.location.hash.replace('#', '') as TabId
    return availableTabs.includes(fromHash) ? fromHash : 'account'
  })
  // Tabs are mounted on first open and stay mounted afterwards.
  const [openedTabs, setOpenedTabs] = useState<TabId[]>(() => [selectedTab])

  const [user, setUser] = useState<UserDetail | null>(null)
  const [isSelf, setIsSelf] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useActionNotice()
  useAutoDismiss(Boolean(user && error), () => setError(null), ACTION_NOTICE_MS, error)

  // Profile Form state
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [isSavingProfile, setIsSavingProfile] = useState(false)

  // Admin Toggle Form state
  const [isAdmin, setIsAdmin] = useState(false)
  const [isSavingAdmin, setIsSavingAdmin] = useState(false)

  // Delete Modal state
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const [retentionDays, setRetentionDays] = useState(90)

  // Restore and purge, for a deleted account
  const [showRestoreModal, setShowRestoreModal] = useState(false)
  const [showPurgeModal, setShowPurgeModal] = useState(false)

  const fetchUser = useCallback(async () => {
    if (!targetUserId) {
      setError(t('admin_no_target_user_id', 'No target user ID provided'))
      setIsLoading(false)
      return
    }

    setIsLoading(true)
    setError(null)
    try {
      const res = await getJSON<{
        user: UserDetail
        isSelf?: boolean
        config?: { retentionDays?: number }
      }>(`/admin/users/api/users/${targetUserId}`)
      setUser(res.user)
      setIsSelf(
        typeof res.isSelf === 'boolean'
          ? res.isSelf
          : getMeta('ol-user_id') === res.user._id
      )
      setFirstName(res.user.first_name || '')
      setLastName(res.user.last_name || '')
      setIsAdmin(Boolean(res.user.isAdmin))
      if (res.config?.retentionDays) {
        setRetentionDays(res.config.retentionDays)
      }
    } catch (err: any) {
      setError(
        err?.message ||
          t('admin_load_user_details_failed', 'Failed to load user details')
      )
    } finally {
      setIsLoading(false)
    }
  }, [targetUserId, t])

  const handleError = useCallback((err: string) => setError(err), [])
  const handleSuccess = useCallback((msg: string) => {
    setError(null)
    setSuccessMessage(msg)
  }, [])

  useEffect(() => {
    fetchUser()
  }, [fetchUser])

  function selectTab(next: TabId) {
    setTab(next)
    setOpenedTabs(prev => (prev.includes(next) ? prev : [...prev, next]))
    window.history.replaceState(window.history.state, '', `#${next}`)
  }

  function handleRestoreSuccess() {
    setSuccessMessage(
      t('admin_user_restored_success', 'User restored successfully')
    )
    fetchUser()
  }

  function handlePurgeSuccess() {
    // the account is gone, so back to the list
    window.location.href = '/admin/users'
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault()
    setIsSavingProfile(true)
    setError(null)
    setSuccessMessage(null)
    try {
      const res = await postJSON<{
        success: boolean
        user: UserDetail
        error?: string
      }>(`/admin/users/api/users/${targetUserId}/profile`, {
        body: {
          first_name: firstName,
          last_name: lastName,
        },
      })
      if (res.error) {
        setError(res.error)
      } else {
        setUser(res.user)
        setSuccessMessage(
          t(
            'admin_profile_saved_success',
            'Profile information saved successfully.'
          )
        )
      }
    } catch (err: any) {
      setError(
        adminErrorMessage(
          t,
          err,
          t('admin_update_profile_failed', 'Failed to update profile')
        )
      )
    } finally {
      setIsSavingProfile(false)
    }
  }

  async function handleSaveAdmin(e: React.FormEvent) {
    e.preventDefault()
    setIsSavingAdmin(true)
    setError(null)
    setSuccessMessage(null)
    try {
      const res = await postJSON<{
        success: boolean
        isAdmin: boolean
        error?: string
      }>(`/admin/users/api/users/${targetUserId}/admin`, {
        body: {
          isAdmin,
        },
      })
      if (res.error) {
        setError(res.error)
      } else {
        setIsAdmin(res.isAdmin)
        if (user) {
          setUser({ ...user, isAdmin: res.isAdmin })
        }
        setSuccessMessage(
          res.isAdmin
            ? t(
                'admin_permissions_granted_success',
                'Administrator permissions granted successfully.'
              )
            : t(
                'admin_permissions_revoked_success',
                'Administrator permissions revoked successfully.'
              )
        )
      }
    } catch (err: any) {
      setError(
        adminErrorMessage(
          t,
          err,
          t(
            'admin_update_admin_permissions_failed',
            'Failed to update admin permissions'
          )
        )
      )
    } finally {
      setIsSavingAdmin(false)
    }
  }

  function handleDeleteSuccess() {
    window.location.href = '/admin/users'
  }

  if (isLoading) {
    return (
      <div className="py-5 text-center">
        <OLSpinner />
      </div>
    )
  }

  if (!user) {
    return (
      <div className="py-4">
        <Notification
          type="error"
          content={
            error || t('admin_user_not_found', 'User account not found.')
          }
          className="mb-4"
        />
        <OLButton
          href="/admin/users"
          variant="secondary"
          className="d-inline-flex align-items-center gap-2"
        >
          <MaterialIcon type="arrow_back" />
          <span>
            {t('admin_back_to_user_directory', 'Back to user directory')}
          </span>
        </OLButton>
      </div>
    )
  }

  const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ')
  const profileLocked = Boolean(user.locked?.details)
  const adminLocked = Boolean(user.locked?.isAdmin)
  const visibleTabs = user.deleted ? DELETED_TABS : availableTabs
  const tab = visibleTabs.includes(selectedTab) ? selectedTab : 'account'

  // Login methods, external ids and the dates of the account
  const metadataCard = (
    <OLCard className="mb-4">
      <div className="card-header bg-transparent py-3 px-3">
        <h2 className="h4 mb-0">
          {t('admin_account_metadata', 'Account Metadata')}
        </h2>
      </div>
      <div className="card-body">
        <dl className="row mb-0 small">
          <dt className="col-sm-5 text-muted">
            {t('admin_user_id_label', 'User ID:')}
          </dt>
          <dd className="col-sm-7 d-flex align-items-center gap-1">
            <span className="font-monospace text-break">{user._id}</span>
            <CopyToClipboard
              content={user._id}
              tooltipId="admin-user-copy-id"
            />
          </dd>

          <dt className="col-sm-5 text-muted">
            {t('admin_signed_up_label', 'Signed Up:')}
          </dt>
          <dd className="col-sm-7">
            {user.signUpDate
              ? new Date(user.signUpDate).toLocaleString(uiLocale())
              : '—'}
          </dd>

          <dt className="col-sm-5 text-muted">
            {t('admin_last_active_label', 'Last Active:')}
          </dt>
          <dd className="col-sm-7">
            {user.lastActive || user.lastLoggedIn
              ? new Date(
                  user.lastActive || user.lastLoggedIn!
                ).toLocaleString(uiLocale())
              : t('admin_never', 'Never')}
          </dd>

          <dt className="col-sm-5 text-muted">
            {t('admin_last_logged_in_label', 'Last Logged In:')}
          </dt>
          <dd className="col-sm-7">
            {user.lastLoggedIn
              ? new Date(user.lastLoggedIn).toLocaleString(uiLocale())
              : t('admin_never', 'Never')}
          </dd>

          <dt className="col-sm-5 text-muted">
            {t('admin_total_logins_label', 'Total Logins:')}
          </dt>
          <dd className="col-sm-7">{user.loginCount || 0}</dd>

          <dt className="col-sm-5 text-muted">
            {t('admin_last_login_ip_label', 'Last Login IP:')}
          </dt>
          <dd className="col-sm-7 font-monospace text-break">
            {user.lastLoginIp || '—'}
          </dd>

          <dt className="col-sm-5 text-muted">
            {t('admin_login_methods_label', 'Login Methods:')}
          </dt>
          <dd className="col-sm-7">
            <LoginMethodBadges authMethods={user.authMethods} />
          </dd>

          <dt className="col-sm-5 text-muted">
            {t('admin_password_set_label', 'Password Set:')}
          </dt>
          <dd className="col-sm-7">
            {user.hasPassword
              ? t('admin_access_yes', 'Yes')
              : t('admin_access_no', 'No')}
          </dd>

          {(user.identifiers ?? []).map(identifier => (
            <Fragment
              key={`${identifier.type}-${identifier.providerId ?? ''}-${identifier.externalUserId}`}
            >
              <dt className="col-sm-5 text-muted">
                {t('admin_external_id_label', '__provider__ User ID:', {
                  provider:
                    identifier.type === 'saml'
                      ? t('saml', 'SAML')
                      : identifier.name ||
                        t('admin_login_method_oidc', 'OIDC'),
                })}
              </dt>
              <dd className="col-sm-7 font-monospace text-break">
                {identifier.externalUserId || '—'}
              </dd>
            </Fragment>
          ))}

          <dt className="col-sm-5 text-muted">
            {t('admin_affiliation_label', 'Affiliation:')}
          </dt>
          <dd className="col-sm-7">
            {user.institution || user.role || '—'}
          </dd>

          {user.deleted ? (
            <>
              <dt className="col-sm-5 text-muted">
                {t('admin_deleted_at_label', 'Deleted At:')}
              </dt>
              <dd className="col-sm-7">
                {user.deletedAt
                  ? new Date(user.deletedAt).toLocaleString(uiLocale())
                  : '—'}
              </dd>

              <dt className="col-sm-5 text-muted">
                {t('admin_deleted_by_label', 'Deleted By:')}
              </dt>
              <dd className="col-sm-7">
                {user.deleter?.resolved && user.deleter.id ? (
                  <a href={`/admin/users/${user.deleter.id}`}>
                    {user.deleter.email || t('admin_deleted_user', 'Deleted user')}
                  </a>
                ) : (user.deleter?.email || t('admin_deleted_user', 'Deleted user'))}
                {user.deleter?.ipAddress ? (
                  <span className="font-monospace text-muted">
                    {' · '}
                    {user.deleter.ipAddress}
                  </span>
                ) : null}
              </dd>
            </>
          ) : null}
        </dl>
      </div>
    </OLCard>
  )

  // A deleted account: its details, read-only, and only its secondary emails
  // can change (removed, so that a restore is not blocked by them)
  const deletedAccountView = (
    <OLRow className="g-4">
      <OLCol lg={7}>
        <OLCard className="mb-4">
          <div className="card-header bg-transparent py-3 px-3">
            <h2 className="h4 mb-0">
              {t('admin_profile_information', 'Profile Information')}
            </h2>
          </div>
          <div className="card-body">
            <p className="small text-muted mb-3">
              {t(
                'admin_deleted_account_help',
                'This account is deleted. You can review it here, restore it, or permanently delete it.'
              )}
            </p>
            <dl className="row mb-0 small">
              <dt className="col-sm-4 text-muted">
                {t('first_name', 'First Name')}
              </dt>
              <dd className="col-sm-8">{user.first_name || '—'}</dd>
              <dt className="col-sm-4 text-muted">
                {t('last_name', 'Last Name')}
              </dt>
              <dd className="col-sm-8">{user.last_name || '—'}</dd>
            </dl>

            <hr className="my-4" />

            <AdminUserEmailsCard
              userId={user._id}
              primaryEmail={user.email}
              emails={user.emails}
              deleted
              onUserUpdated={(updatedUser: UserDetail) =>
                setUser(updatedUser)
              }
              onError={(err: string) => setError(err)}
              onSuccess={handleSuccess}
            />
          </div>
        </OLCard>
      </OLCol>
      <OLCol lg={5}>{metadataCard}</OLCol>
    </OLRow>
  )

  const tabContent: Record<TabId, React.ReactNode> = {
    account: user.deleted ? (
      deletedAccountView
    ) : (
      <OLRow className="g-4">
        {/* Left Column: Profile & Admin Controls */}
        <OLCol lg={7}>
          {/* Card 1: Profile Info */}
          <OLCard className="mb-4">
            <div className="card-header bg-transparent py-3 px-3">
              <h2 className="h4 mb-0">
                {t('admin_profile_information', 'Profile Information')}
              </h2>
            </div>
            <div className="card-body">
              <OLForm onSubmit={handleSaveProfile}>
                <OLRow className="g-3 mb-3">
                  <OLCol md={6}>
                    <OLFormGroup>
                      <OLFormLabel htmlFor="first-name">
                        {t('first_name', 'First Name')}
                      </OLFormLabel>
                      <OLFormControl
                        id="first-name"
                        type="text"
                        value={firstName}
                        disabled={profileLocked}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setFirstName(e.target.value)
                        }
                      />
                    </OLFormGroup>
                  </OLCol>
                  <OLCol md={6}>
                    <OLFormGroup>
                      <OLFormLabel htmlFor="last-name">
                        {t('last_name', 'Last Name')}
                      </OLFormLabel>
                      <OLFormControl
                        id="last-name"
                        type="text"
                        value={lastName}
                        disabled={profileLocked}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setLastName(e.target.value)
                        }
                      />
                    </OLFormGroup>
                  </OLCol>
                </OLRow>
                {profileLocked ? (
                  <small className="text-muted d-block mb-3">
                    {t(
                      'admin_profile_locked_help',
                      'Name is managed by SSO and cannot be changed here.'
                    )}
                  </small>
                ) : null}

                <div className="d-flex justify-content-end mb-3">
                  <OLButton
                    type="submit"
                    variant="primary"
                    isLoading={isSavingProfile}
                    loadingLabel={t('admin_saving', 'Saving...')}
                    disabled={profileLocked}
                  >
                    {t('admin_save_profile_changes', 'Save profile changes')}
                  </OLButton>
                </div>
              </OLForm>

              <hr className="my-4" />

              <AdminUserEmailsCard
                userId={user._id}
                primaryEmail={user.email}
                emails={user.emails}
                onUserUpdated={(updatedUser: UserDetail) =>
                  setUser(updatedUser)
                }
                onError={(err: string) => setError(err)}
                onSuccess={handleSuccess}
              />
            </div>
          </OLCard>

          {/* Card 2: Site Administrator Privileges */}
          <OLCard className="mb-4">
            <div className="card-header bg-transparent py-3 px-3">
              <h2 className="h4 mb-0">
                {t('admin_site_admin_access', 'Site Administrator Access')}
              </h2>
            </div>
            <div className="card-body">
              <OLForm onSubmit={handleSaveAdmin}>
                <div className="mb-3">
                  <OLFormCheckbox
                    id="is-site-admin"
                    type="checkbox"
                    label={t(
                      'admin_grant_site_admin_privileges',
                      'Grant Site Administrator Privileges'
                    )}
                    checked={isAdmin}
                    disabled={adminLocked || isSelf}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setIsAdmin(e.target.checked)
                    }
                  />
                  <small className="text-muted d-block mt-2">
                    {t(
                      'admin_site_admin_description',
                      'Site administrators have complete administrative control over all projects, server settings, maintenance modes, and user accounts on this Overleaf instance.'
                    )}
                  </small>
                  {adminLocked ? (
                    <small className="text-muted d-block mt-2">
                      {t(
                        'admin_site_admin_locked_help',
                        'Site administrator access is managed by SSO and cannot be changed here.'
                      )}
                    </small>
                  ) : isSelf ? (
                    <small className="text-muted d-block mt-2">
                      {t(
                        'admin_cannot_change_own_account',
                        'You cannot change your own account this way.'
                      )}
                    </small>
                  ) : null}
                </div>

                <div className="d-flex justify-content-end">
                  <OLButton
                    type="submit"
                    variant="primary"
                    isLoading={isSavingAdmin}
                    loadingLabel={t('admin_updating', 'Updating...')}
                    disabled={adminLocked || isSelf}
                  >
                    {t('admin_save_permissions', 'Save permissions')}
                  </OLButton>
                </div>
              </OLForm>
            </div>
          </OLCard>
        </OLCol>

        {/* Right Column: Account status, password & metadata */}
        <OLCol lg={5}>
          <AdminUserAccountStatusCard
            userId={user._id}
            userEmail={user.email}
            suspended={Boolean(user.suspended)}
            isSelf={isSelf}
            onSuspendedChange={(suspended: boolean) =>
              setUser(prev => (prev ? { ...prev, suspended } : prev))
            }
            onError={handleError}
            onSuccess={handleSuccess}
          />

          <AdminUserPasswordCard
            userId={user._id}
            userEmail={user.email}
            hasPassword={Boolean(user.hasPassword)}
            loginCount={user.loginCount || 0}
            suspended={Boolean(user.suspended)}
            isSelf={isSelf}
            onError={handleError}
            onSuccess={handleSuccess}
          />

          {metadataCard}

          {/* Card 4: Danger Zone */}
          <OLCard className="border-danger">
            <div className="card-header bg-transparent py-3 px-3">
              <h2 className="h4 mb-0 text-danger">
                {t('admin_danger_zone', 'Danger Zone')}
              </h2>
            </div>
            <div className="card-body">
              <p className="small text-muted mb-3">
                {t(
                  'admin_danger_zone_help',
                  'Soft-deleting this account will archive all projects owned by the user and revoke all active login sessions.'
                )}
              </p>
              {isSelf ? (
                <p className="small text-muted mb-3">
                  {t(
                    'admin_cannot_change_own_account',
                    'You cannot change your own account this way.'
                  )}
                </p>
              ) : null}
              <OLButton
                variant="danger"
                className="w-100"
                disabled={isSelf}
                onClick={() => setShowDeleteModal(true)}
              >
                {t('admin_delete_user_account', 'Delete User Account')}
              </OLButton>
            </div>
          </OLCard>
        </OLCol>
      </OLRow>
    ),
    features: (
      <AdminUserFeaturesTab
        user={user}
        driveEnabled={driveEnabled}
        githubSyncEnabled={githubSyncEnabled}
        gitlabSyncEnabled={gitlabSyncEnabled}
        giteaSyncEnabled={giteaSyncEnabled}
        dropboxSyncEnabled={dropboxSyncEnabled}
        nextcloudSyncEnabled={nextcloudSyncEnabled}
        pandocConversionsEnabled={pandocConversionsEnabled}
        bulkImportEnabled={bulkImportEnabled}
        pythonRunnerEnabled={pythonRunnerEnabled}
        currentPageCompileEnabled={currentPageCompileEnabled}
        phitexEnabled={phitexEnabled}
        typstEnabled={typstEnabled}
        templateGalleryEnabled={templateGalleryEnabled}
        offlineEditingEnabled={offlineEditingEnabled}
        gitBridgeEnabled={gitBridgeEnabled}
        mcpEnabled={mcpEnabled}
        referencesEnabled={referencesEnabled}
        referenceManagersEnabled={referenceManagersEnabled}
        aiEnabled={aiEnabled}
        onUserUpdated={(updatedUser: UserDetail) => setUser(updatedUser)}
        onError={handleError}
        onSuccess={handleSuccess}
      />
    ),
    sessions: (
      <OLCard>
        <AdminUserSessionsCard
          userId={user._id}
          userEmail={user.email}
          isSelf={isSelf}
          onError={handleError}
          onSuccess={handleSuccess}
        />
      </OLCard>
    ),
    projects: (
      <OLCard>
        <AdminUserProjectsCard
          userId={user._id}
          userEmail={user.email}
          isSelf={isSelf}
          onError={handleError}
          onSuccess={handleSuccess}
        />
        {getMeta('ol-navbar')?.canDisplayAdminTemplates && (
          <AdminUserTemplatesCard userId={user._id} />
        )}
      </OLCard>
    ),
    integrations: (
      <OLCard>
        <AdminUserIntegrationsTab
          userId={user._id}
          driveEnabled={driveEnabled}
          onError={handleError}
          onSuccess={handleSuccess}
        />
      </OLCard>
    ),
    ai: (
      <OLCard>
        <AdminUserAiTab userId={user._id} userEmail={user.email} />
      </OLCard>
    ),
    audit: (
      <OLCard>
        <AdminUserAuditTrailCard userId={targetUserId} />
      </OLCard>
    ),
  }

  return (
    <div className="row">
      <div className="col-12">
        {/* Breadcrumb & Navigation */}
        <div className="mb-3">
          <a
            href="/admin/users"
            className="text-decoration-none text-muted d-inline-flex align-items-center gap-2 fw-medium"
          >
            <MaterialIcon type="arrow_back" />
            <span>
              {t('admin_back_to_manage_users', 'Back to Manage Users')}
            </span>
          </a>
        </div>

        {/* User Header */}
        <div className="page-header d-flex justify-content-between align-items-center mb-4 flex-wrap gap-2">
          <div className="mw-100 admin-panel-cell-break">
            <div className="d-flex flex-wrap align-items-center gap-3">
              <h1 className="mb-0">{fullName || user.email}</h1>
              {user.deleted ? (
                <AdminBadge variant="danger">
                  {t('admin_status_deleted', 'Deleted')}
                </AdminBadge>
              ) : (
                <UserStatusBadge
                  isAdmin={user.isAdmin}
                  suspended={user.suspended}
                  holdingAccount={user.holdingAccount}
                />
              )}
            </div>
            <p className="text-muted mb-0 mt-1">{user.email}</p>
          </div>
          {user.deleted ? (
            <div className="d-flex gap-2 flex-wrap">
              <OLButton
                variant="primary"
                onClick={() => setShowRestoreModal(true)}
              >
                {t('admin_restore_account', 'Restore Account')}
              </OLButton>
              <OLButton
                variant="danger"
                onClick={() => setShowPurgeModal(true)}
              >
                {t('admin_permanently_delete_user', 'Permanently Delete User')}
              </OLButton>
            </div>
          ) : null}
        </div>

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
            <ul
              className="nav nav-tabs align-left"
              role="tablist"
              aria-label={t('admin_user_details', 'User details')}
            >
              {visibleTabs.map(item => (
                <li key={item} role="presentation">
                  <button
                    type="button"
                    role="tab"
                    id={tabId(item)}
                    aria-controls={panelId(item)}
                    aria-selected={tab === item}
                    tabIndex={tab === item ? 0 : -1}
                    className={`nav-link ${tab === item ? 'active' : ''}`}
                    onClick={() => selectTab(item)}
                  >
                    {t(TAB_LABELS[item].key, TAB_LABELS[item].defaultValue)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="tab-content">
          {visibleTabs.map(item =>
            item === tab || openedTabs.includes(item) ? (
              <div
                key={item}
                className={`tab-pane ${item === tab ? 'active' : ''}`}
                role="tabpanel"
                id={panelId(item)}
                aria-labelledby={tabId(item)}
                hidden={item !== tab}
                tabIndex={0}
              >
                {tabContent[item]}
              </div>
            ) : null
          )}
        </div>

        {/* Delete Confirmation Modal */}
        <DeleteUserModal
          show={showDeleteModal}
          userId={user._id}
          userEmail={user.email}
          retentionDays={retentionDays}
          onHide={() => setShowDeleteModal(false)}
          onSuccess={handleDeleteSuccess}
        />

        {user.deleted ? (
          <>
            <RestoreUserModal
              show={showRestoreModal}
              user={user}
              onHide={() => setShowRestoreModal(false)}
              onSuccess={handleRestoreSuccess}
            />
            <PurgeDeletedUserModal
              show={showPurgeModal}
              userRecord={{
                _id: user._id,
                deleterData: { deletedAt: user.deletedAt },
                user: {
                  _id: user._id,
                  email: user.email,
                  first_name: user.first_name,
                  last_name: user.last_name,
                },
              }}
              onHide={() => setShowPurgeModal(false)}
              onSuccess={handlePurgeSuccess}
            />
          </>
        ) : null}
      </div>
    </div>
  )
}
