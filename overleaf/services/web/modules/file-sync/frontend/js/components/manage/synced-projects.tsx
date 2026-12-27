import {
  type ComponentType,
  Fragment,
  useCallback,
  useEffect,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import MaterialIcon from '@/shared/components/material-icon'
import {
  ActionIcon,
  AdminBadge,
  AdminSection,
  AdminTable,
  Badges,
  type BadgeVariant,
  EmptyRow,
  FilterHeader,
  ListFooter,
  ListSearch,
  ListToolbar,
  MoreActions,
  RowActions,
  useCompactTable,
} from '@/shared/components/admin-panel'
import { ConfirmActionModal } from '@modules/template-gallery/frontend/js/components/shared/confirm-action-modal'
import type { Flash } from '@modules/template-gallery/frontend/js/components/shared/flash'
import TimeAgo from '@modules/template-gallery/frontend/js/components/shared/time-ago'
import { dropboxProviderUi } from '@modules/dropbox-sync/frontend/js/features/dropbox-sync/components/dropbox-sync-panel'
import { googleDriveProviderUi } from '@modules/google-drive-sync/frontend/js/features/google-drive-sync/components/google-drive-panel'
import { nextcloudProviderUi } from '@modules/nextcloud-sync/frontend/js/features/nextcloud-sync/components/nextcloud-sync-panel'
import { githubProviderUi } from '@modules/github-sync/frontend/js/features/github-sync/github-provider-ui'
import { gitlabProviderUi } from '@modules/gitlab-sync/frontend/js/features/gitlab-sync/gitlab-provider-ui'
import { giteaProviderUi } from '@modules/gitea-sync/frontend/js/features/gitea-sync/gitea-provider-ui'
import {
  describeGitSyncError,
  gitSyncRequest,
  GitSyncRequestError,
} from '@modules/git-sync/frontend/js/utils/git-sync-request'
import type { GitProviderUi } from '@modules/git-sync/frontend/js/types/git-sync-types'
import {
  describeSyncErrorCode,
  folderDisplayPath,
} from '../../cloud-sync-messages'

const REFRESH_MS = 5000

const gitProviders: GitProviderUi[] = [
  githubProviderUi,
  gitlabProviderUi,
  giteaProviderUi,
]

const cloudProviders: {
  id: string
  label: string
  enabled: () => boolean
  Logo: ComponentType<{ size?: number }>
}[] = [googleDriveProviderUi, dropboxProviderUi, nextcloudProviderUi]

const providers = [...cloudProviders, ...gitProviders]

type State =
  | 'up_to_date'
  | 'syncing'
  | 'pending'
  | 'conflict'
  | 'failed'
  | 'stopped'

type SyncError = { code?: string; message?: string; retryAt?: string }

type SyncedProject = {
  provider: string
  projectId: string
  name: string
  folder: string
  url?: string
  branch?: string
  state: State
  error?: SyncError | null
  canSync: boolean
  // Missing when the time is not known, null when never synced
  lastSyncedAt?: string | null
  conflicts?: number
  skipped?: number
}

// Keys are looked up with t() at render time, so each value must exist in en.json
const STATE_KEYS: Record<State, string> = {
  up_to_date: 'up_to_date',
  syncing: 'syncing',
  pending: 'sync_management_state_pending',
  conflict: 'sync_management_state_conflict',
  failed: 'failed',
  stopped: 'cloud_sync_not_syncing',
}

const STATE_VARIANT: Record<State, BadgeVariant> = {
  up_to_date: 'positive',
  syncing: 'info',
  pending: 'warning',
  conflict: 'warning',
  failed: 'danger',
  stopped: 'neutral',
}

// The worst state first, used for a project with several cloud services
const STATE_RANK: Record<State, number> = {
  failed: 0,
  conflict: 1,
  pending: 2,
  stopped: 3,
  syncing: 4,
  up_to_date: 5,
}

const STATES = Object.keys(STATE_KEYS) as State[]
const GIT_STATES = STATES.filter(state => state !== 'stopped')

const keyOf = (row: SyncedProject) => `${row.provider}-${row.projectId}`
const serviceRowId = (row: SyncedProject) => `cloud-service-${keyOf(row)}`
const providerOf = (row: SyncedProject) =>
  providers.find(({ id }) => id === row.provider)
const labelOf = (row: SyncedProject) => providerOf(row)?.label ?? row.provider
const isGit = (row: SyncedProject) =>
  gitProviders.some(({ id }) => id === row.provider)

// Conflicts show as a state, even when the last sync succeeded
const stateOf = (row: SyncedProject): State =>
  row.state === 'up_to_date' && row.conflicts ? 'conflict' : row.state
const inState = (row: SyncedProject, state: string) =>
  state === 'all' ||
  stateOf(row) === state ||
  (state === 'conflict' && Boolean(row.conflicts))

const serverOf = (url?: string) => {
  if (!url) return null
  try {
    return new URL(url).host
  } catch {
    return null
  }
}

type CloudProject = {
  projectId: string
  name: string
  services: SyncedProject[]
  state: State
}

function groupByProject(rows: SyncedProject[]): CloudProject[] {
  const groups = new Map<string, SyncedProject[]>()
  for (const row of rows) {
    groups.set(row.projectId, [...(groups.get(row.projectId) ?? []), row])
  }
  return [...groups.values()].map(services => ({
    projectId: services[0].projectId,
    name: services[0].name,
    services,
    state: services
      .map(stateOf)
      .sort((a, b) => STATE_RANK[a] - STATE_RANK[b])[0],
  }))
}

function describeError(row: SyncedProject, error: SyncError, t: TFunction) {
  const git = gitProviders.find(({ id }) => id === row.provider)
  if (!git || error.code === 'disabled_by_admin') {
    return describeSyncErrorCode(error.code, t, labelOf(row))
  }
  return describeGitSyncError(
    new GitSyncRequestError(
      error.message ?? '',
      error.code ?? '',
      0,
      error.retryAt
    ),
    t,
    git
  )
}

function failureText(row: SyncedProject, err: unknown, t: TFunction) {
  return err instanceof GitSyncRequestError
    ? describeError(row, err, t)
    : t('generic_something_went_wrong')
}

const requestSync = (row: SyncedProject, path: string) =>
  gitSyncRequest(`/project/${row.projectId}/${row.provider}/${path}`, {
    method: 'POST',
  })

/** The signed-in user's projects that sync with a cloud or Git service. */
export default function SyncedProjects({
  onFlash,
}: {
  onFlash(flash: Flash): void
}) {
  const { t } = useTranslation()
  const [projects, setProjects] = useState<SyncedProject[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [version, setVersion] = useState(0)
  // Rows with a request running. Several projects can sync at once.
  const [busy, setBusy] = useState<string[]>([])
  const [stopping, setStopping] = useState<SyncedProject | null>(null)

  const refresh = useCallback(() => setVersion(v => v + 1), [])

  useEffect(() => {
    let current = true
    gitSyncRequest<{ projects: SyncedProject[] }>('/user/sync/api/projects')
      .then(data => {
        if (!current) return
        setProjects(data.projects)
        setLoadError(false)
      })
      .catch(() => {
        if (current) setLoadError(true)
      })
    return () => {
      current = false
    }
  }, [version])

  // Our own list only, and only while something is syncing and the page is visible
  const syncing = projects?.some(row => row.state === 'syncing')
  useEffect(() => {
    if (!syncing) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh()
    }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [syncing, refresh])

  const cloudRows = (projects ?? []).filter(row => !isGit(row))
  const gitRows = (projects ?? []).filter(isGit)

  function addBusy(key: string) {
    setBusy(keys => [...keys, key])
  }
  function removeBusy(key: string) {
    setBusy(keys => keys.filter(k => k !== key))
  }

  async function run(
    row: SyncedProject,
    path: 'sync' | 'unlink' | 'conflicts/dismiss',
    done: string
  ) {
    const key = keyOf(row)
    addBusy(key)
    try {
      await requestSync(row, path)
      onFlash({ type: 'success', content: done })
    } catch (err) {
      onFlash({ type: 'error', content: failureText(row, err, t) })
    } finally {
      removeBusy(key)
      setStopping(null)
      refresh()
    }
  }

  // One request per service that can sync now. A partial failure names the services that failed.
  async function syncProject(project: CloudProject) {
    const targets = project.services.filter(
      row => row.canSync && row.state !== 'stopped' && row.state !== 'syncing'
    )
    if (targets.length === 0) return
    const key = `project-${project.projectId}`
    addBusy(key)
    try {
      const results = await Promise.allSettled(
        targets.map(row => requestSync(row, 'sync'))
      )
      const failures = results.flatMap((result, i) =>
        result.status === 'rejected'
          ? [{ row: targets[i], err: result.reason }]
          : []
      )
      // A service that waits for the user, such as a revoked access, did not sync
      for (const row of project.services) {
        if (row.state === 'failed' && !row.canSync) {
          failures.push({ row, err: null })
        }
      }
      if (failures.length === 0) {
        onFlash({
          type: 'success',
          content: t('sync_management_synced', { name: project.name }),
        })
      } else if (results.every(result => result.status === 'rejected')) {
        onFlash({
          type: 'error',
          content: failureText(failures[0].row, failures[0].err, t),
        })
      } else {
        onFlash({
          type: 'error',
          content: t('sync_management_partial_failure', {
            name: project.name,
            services: failures.map(({ row }) => labelOf(row)).join(', '),
          }),
        })
      }
    } finally {
      removeBusy(key)
      refresh()
    }
  }

  return (
    <>
      {loadError ? (
        <Notification
          type="error"
          className="mb-4"
          content={t('sync_management_load_failed')}
          action={
            <OLButton variant="secondary" size="sm" onClick={refresh}>
              {t('refresh')}
            </OLButton>
          }
        />
      ) : null}

      <AdminSection
        id="cloud-projects"
        title={t('sync_management_cloud_title')}
      >
        <CloudProjectsTable
          rows={projects === null ? null : cloudRows}
          loading={!projects && !loadError}
          busy={busy}
          onSyncProject={project => void syncProject(project)}
          onSync={row =>
            void run(
              row,
              'sync',
              t('sync_management_synced', { name: row.name })
            )
          }
          onDismiss={row =>
            void run(
              row,
              'conflicts/dismiss',
              t('sync_management_conflicts_dismissed')
            )
          }
          onStop={setStopping}
        />
      </AdminSection>

      <AdminSection
        id="git-repositories"
        title={t('sync_management_git_title')}
      >
        <GitRepositoriesTable
          rows={projects === null ? null : gitRows}
          loading={!projects && !loadError}
        />
      </AdminSection>

      {stopping && (
        <ConfirmActionModal
          show
          title={t('cloud_sync_stop_project')}
          body={
            <p className="mb-0">
              {t('integration_unlink_project_warning', {
                provider: labelOf(stopping),
              })}
            </p>
          }
          confirmLabel={t('sync_management_stop')}
          variant="danger"
          busy={busy.includes(keyOf(stopping))}
          onConfirm={() =>
            void run(
              stopping,
              'unlink',
              t('sync_management_stopped', {
                name: stopping.name,
                provider: labelOf(stopping),
              })
            )
          }
          onHide={() => setStopping(null)}
        />
      )}
    </>
  )
}

// The search, the service and state filters, and the pages of one table
function useTableControls() {
  const [search, setSearch] = useState('')
  const [service, setService] = useState('all')
  const [state, setState] = useState('all')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  return {
    search,
    service,
    state,
    setSearch: (value: string) => {
      setSearch(value)
      setPage(1)
    },
    setService: (value: string) => {
      setService(value)
      setPage(1)
    },
    setState: (value: string) => {
      setState(value)
      setPage(1)
    },
    page,
    setPage,
    pageSize,
    setPageSize: (size: number) => {
      setPageSize(size)
      setPage(1)
    },
  }
}

function matchesSearch(row: SyncedProject, search: string) {
  const query = search.trim().toLowerCase()
  return (
    !query ||
    [row.name, row.folder].some(text => text.toLowerCase().includes(query))
  )
}

function CloudProjectsTable({
  rows,
  loading,
  busy,
  onSyncProject,
  onSync,
  onDismiss,
  onStop,
}: {
  rows: SyncedProject[] | null
  loading: boolean
  busy: string[]
  onSyncProject(project: CloudProject): void
  onSync(row: SyncedProject): void
  onDismiss(row: SyncedProject): void
  onStop(row: SyncedProject): void
}) {
  const { t } = useTranslation()
  const compact = useCompactTable()
  const table = useTableControls()
  const { search, service, state } = table
  const [expanded, setExpanded] = useState<string[]>([])

  const found = groupByProject(rows ?? []).filter(project =>
    project.services.some(row => matchesSearch(row, search))
  )
  const hasService = (project: CloudProject, value: string) =>
    project.services.some(row => value === 'all' || row.provider === value)
  // Follows the status that the row shows, and also finds every conflict
  const hasState = (project: CloudProject, value: string) =>
    value === 'all' ||
    project.state === value ||
    (value === 'conflict' && project.services.some(row => row.conflicts))
  const matches = (project: CloudProject, s: string, st: string) =>
    hasService(project, s) && hasState(project, st)
  const projectsShown = found.filter(project =>
    matches(project, service, state)
  )
  const totalPages = Math.max(
    1,
    Math.ceil(projectsShown.length / table.pageSize)
  )
  const currentPage = Math.min(table.page, totalPages)

  const serviceFilter = (
    <FilterHeader
      inline={compact}
      id="cloud-projects-service-filter"
      title={t('sync_management_service')}
      options={[
        { id: 'all', label: t('all') },
        ...cloudProviders.filter(provider => provider.enabled()),
      ].map(({ id, label }) => ({
        value: id,
        label,
        count: found.filter(project => matches(project, id, state)).length,
      }))}
      value={service}
      onChange={table.setService}
    />
  )
  const stateFilter = (
    <FilterHeader
      inline={compact}
      id="cloud-projects-state-filter"
      title={t('status')}
      options={['all', ...STATES].map(value => ({
        value,
        label: value === 'all' ? t('all') : t(STATE_KEYS[value as State]),
        count: found.filter(project => matches(project, service, value)).length,
      }))}
      value={state}
      onChange={table.setState}
    />
  )

  return (
    <>
      <ListToolbar
        search={
          <ListSearch
            value={search}
            onChange={table.setSearch}
            placeholder={t('search_projects')}
          />
        }
        actions={
          <OLButton variant="secondary" href="/user/settings#project-sync">
            {t('account_settings')}
          </OLButton>
        }
      />
      <AdminTable label={t('sync_management_cloud_title')}>
        <thead>
          <tr>
            <th scope="col">
              {t('project_name')}
              {compact && (
                <div>
                  {serviceFilter}
                  {stateFilter}
                </div>
              )}
            </th>
            {!compact && serviceFilter}
            {!compact && stateFilter}
            <th scope="col" className="admin-panel-cell-actions">
              {t('actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {projectsShown.length === 0 ? (
            <EmptyRow colSpan={4}>
              {loading ? (
                <>
                  <OLSpinner />
                  <span className="visually-hidden">{t('loading')}</span>
                </>
              ) : (
                t('sync_management_empty')
              )}
            </EmptyRow>
          ) : (
            projectsShown
              .slice(
                (currentPage - 1) * table.pageSize,
                currentPage * table.pageSize
              )
              .map(project => {
                const open = expanded.includes(project.projectId)
                const syncable = project.services.some(
                  row => row.canSync && row.state !== 'stopped'
                )
                const running =
                  busy.includes(`project-${project.projectId}`) ||
                  project.services.some(row => row.state === 'syncing')
                return (
                  <Fragment key={project.projectId}>
                    <tr>
                      <td className="admin-panel-cell-user admin-panel-mobile-identity">
                        <div className="d-flex align-items-start gap-1">
                          <span className="admin-panel-actions">
                            <OLIconButton
                              variant="link"
                              icon={open ? 'expand_less' : 'expand_more'}
                              accessibilityLabel={
                                open ? t('collapse') : t('expand')
                              }
                              aria-expanded={open}
                              aria-controls={
                                open
                                  ? project.services.map(serviceRowId).join(' ')
                                  : undefined
                              }
                              className="action-btn"
                              onClick={() =>
                                setExpanded(ids =>
                                  open
                                    ? ids.filter(id => id !== project.projectId)
                                    : [...ids, project.projectId]
                                )
                              }
                            />
                          </span>
                          <div className="min-width-0">
                            <div className="admin-panel-primary admin-panel-cell-break">
                              <a href={`/project/${project.projectId}`}>
                                {project.name}
                              </a>
                            </div>
                            <div className="d-md-none">
                              <ServiceMarks services={project.services} />
                              <StatusBadges state={project.state} />
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="d-none d-md-table-cell">
                        <ServiceMarks services={project.services} />
                      </td>
                      <td className="d-none d-md-table-cell">
                        <StatusBadges state={project.state} />
                      </td>
                      <td className="admin-panel-cell-actions">
                        <RowActions>
                          {syncable && (
                            <ActionIcon
                              id={`synced-project-sync-${project.projectId}`}
                              icon="sync"
                              label={t('sync_now')}
                              loading={running}
                              onClick={() => onSyncProject(project)}
                            />
                          )}
                        </RowActions>
                      </td>
                    </tr>

                    {open &&
                      project.services.map(row => (
                        <ServiceRow
                          key={keyOf(row)}
                          row={row}
                          busy={busy.includes(keyOf(row))}
                          onSync={() => onSync(row)}
                          onDismiss={() => onDismiss(row)}
                          onStop={() => onStop(row)}
                        />
                      ))}
                  </Fragment>
                )
              })
          )}
        </tbody>
      </AdminTable>

      {rows ? (
        <ListFooter
          id="cloud-projects"
          total={projectsShown.length}
          pageSize={table.pageSize}
          pageSizes={[10, 25, 50, 100]}
          onPageSizeChange={table.setPageSize}
          page={currentPage}
          totalPages={totalPages}
          onPageChange={table.setPage}
        />
      ) : null}
    </>
  )
}

function GitRepositoriesTable({
  rows,
  loading,
}: {
  rows: SyncedProject[] | null
  loading: boolean
}) {
  const { t } = useTranslation()
  const compact = useCompactTable()
  const table = useTableControls()
  const { search, service, state } = table

  const found = (rows ?? []).filter(row => matchesSearch(row, search))
  const inService = (row: SyncedProject, value: string) =>
    value === 'all' || row.provider === value
  const shown = found.filter(
    row => inService(row, service) && inState(row, state)
  )
  const totalPages = Math.max(1, Math.ceil(shown.length / table.pageSize))
  const currentPage = Math.min(table.page, totalPages)

  const serviceFilter = (
    <FilterHeader
      inline={compact}
      id="git-repositories-service-filter"
      title={t('sync_management_service')}
      options={[
        { id: 'all', label: t('all') },
        ...gitProviders.filter(provider => provider.enabled()),
      ].map(({ id, label }) => ({
        value: id,
        label,
        count: found.filter(row => inService(row, id) && inState(row, state))
          .length,
      }))}
      value={service}
      onChange={table.setService}
    />
  )
  const stateFilter = (
    <FilterHeader
      inline={compact}
      id="git-repositories-state-filter"
      title={t('status')}
      options={['all', ...GIT_STATES].map(value => ({
        value,
        label: value === 'all' ? t('all') : t(STATE_KEYS[value as State]),
        count: found.filter(
          row => inService(row, service) && inState(row, value)
        ).length,
      }))}
      value={state}
      onChange={table.setState}
    />
  )

  return (
    <>
      <ListToolbar
        search={
          <ListSearch
            value={search}
            onChange={table.setSearch}
            placeholder={t('search_projects')}
          />
        }
        actions={
          <OLButton variant="secondary" href="/user/settings#project-sync">
            {t('account_settings')}
          </OLButton>
        }
      />
      <AdminTable label={t('sync_management_git_title')}>
        <thead>
          <tr>
            <th scope="col">
              {t('project_name')}
              {compact && (
                <div>
                  {serviceFilter}
                  {stateFilter}
                </div>
              )}
            </th>
            {!compact && serviceFilter}
            <th scope="col" className="d-none d-lg-table-cell">
              {t('sync_management_location')}
            </th>
            <th scope="col" className="d-none d-lg-table-cell">
              {t('git_sync_branch')}
            </th>
            {!compact && stateFilter}
            <th scope="col" className="d-none d-lg-table-cell">
              {t('last_synced')}
            </th>
            <th scope="col" className="admin-panel-cell-actions">
              {t('actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.length === 0 ? (
            <EmptyRow colSpan={7}>
              {loading ? (
                <>
                  <OLSpinner />
                  <span className="visually-hidden">{t('loading')}</span>
                </>
              ) : (
                t('sync_management_empty')
              )}
            </EmptyRow>
          ) : (
            shown
              .slice(
                (currentPage - 1) * table.pageSize,
                currentPage * table.pageSize
              )
              .map(row => <RepositoryRow key={keyOf(row)} row={row} />)
          )}
        </tbody>
      </AdminTable>

      {rows ? (
        <ListFooter
          id="git-repositories"
          total={shown.length}
          pageSize={table.pageSize}
          pageSizes={[10, 25, 50, 100]}
          onPageSizeChange={table.setPageSize}
          page={currentPage}
          totalPages={totalPages}
          onPageChange={table.setPage}
        />
      ) : null}
    </>
  )
}

// The service icons of a project. A mark shows a failure or conflicts, with text for screen readers.
function ServiceMarks({ services }: { services: SyncedProject[] }) {
  const { t } = useTranslation()
  return (
    <span className="d-inline-flex align-items-center gap-2 flex-wrap">
      {services.map(row => {
        const Logo = providerOf(row)?.Logo
        const state = stateOf(row)
        const failed = state === 'failed'
        const marked = failed || state === 'conflict'
        return (
          <span
            key={row.provider}
            className="d-inline-flex align-items-center gap-1"
            title={labelOf(row)}
          >
            {Logo ? <Logo size={20} /> : null}
            {marked && (
              <MaterialIcon
                type={failed ? 'error' : 'warning'}
                className={failed ? 'text-danger' : 'text-warning'}
              />
            )}
            <span className="visually-hidden">
              {labelOf(row)}
              {marked && `: ${t(STATE_KEYS[state])}`}
            </span>
          </span>
        )
      })}
    </span>
  )
}

function StatusBadges({ state }: { state: State }) {
  const { t } = useTranslation()
  return (
    <Badges>
      <AdminBadge variant={STATE_VARIANT[state]}>
        {t(STATE_KEYS[state])}
      </AdminBadge>
    </Badges>
  )
}

// The part of a project that is shown when its row is opened: one service
function ServiceRow({
  row,
  busy,
  onSync,
  onDismiss,
  onStop,
}: {
  row: SyncedProject
  busy: boolean
  onSync(): void
  onDismiss(): void
  onStop(): void
}) {
  const { t } = useTranslation()
  const id = keyOf(row)
  const Logo = providerOf(row)?.Logo
  const running = busy || row.state === 'syncing'

  const status = (
    <Badges>
      <AdminBadge variant={STATE_VARIANT[row.state]}>
        {t(STATE_KEYS[row.state])}
      </AdminBadge>
      {row.conflicts ? (
        <AdminBadge variant="warning">
          {t('sync_management_state_conflict')}
        </AdminBadge>
      ) : null}
    </Badges>
  )
  // Long paths wrap after a slash before they wrap inside a name
  const folder = folderDisplayPath(row.provider, row.folder, row.url)
    .split('/')
    .map((part, i) => (
      <Fragment key={i}>
        {i > 0 && (
          <>
            /<wbr />
          </>
        )}
        {part}
      </Fragment>
    ))
  const location = row.url ? (
    <a href={row.url} target="_blank" rel="noopener noreferrer" translate="no">
      {folder}
    </a>
  ) : (
    <span translate="no">{folder}</span>
  )
  let syncLabel = t('sync_now')
  if (row.state === 'stopped') syncLabel = t('cloud_sync_start')
  else if (row.error?.code === 'folder_missing')
    syncLabel = t('cloud_sync_recreate_folder')

  return (
    <tr id={serviceRowId(row)}>
      <td className="admin-panel-cell-break ps-5">
        <span className="d-inline-flex align-items-center gap-2">
          {Logo ? <Logo size={20} /> : null}
          {labelOf(row)}
        </span>
        <div className="admin-panel-secondary admin-panel-cell-break">
          {location}
        </div>
        {row.state === 'failed' && row.error ? (
          <div className="admin-panel-secondary admin-panel-cell-break">
            {describeError(row, row.error, t)}
          </div>
        ) : null}
        {row.skipped ? (
          <div className="admin-panel-secondary">
            {t('skipped_files_title')}
          </div>
        ) : null}
        {row.lastSyncedAt === undefined ? null : (
          <div className="admin-panel-secondary">
            <TimeAgo value={row.lastSyncedAt} />
          </div>
        )}
        <div className="d-md-none">{status}</div>
      </td>
      <td className="d-none d-md-table-cell" />
      <td className="d-none d-md-table-cell">{status}</td>
      <td className="admin-panel-cell-actions">
        <RowActions>
          {row.canSync && (
            <ActionIcon
              id={`synced-project-sync-${id}`}
              icon="sync"
              label={syncLabel}
              loading={running}
              onClick={onSync}
            />
          )}
          <MoreActions
            id={`synced-project-more-${id}`}
            actions={[
              {
                key: 'project',
                label: t('open_project'),
                icon: 'description',
                href: `/project/${row.projectId}`,
              },
              ...(row.conflicts
                ? [
                    {
                      key: 'dismiss',
                      label: t('dismiss_conflicts'),
                      icon: 'done_all',
                      disabled: busy,
                      onClick: onDismiss,
                    },
                  ]
                : []),
              ...(row.state === 'stopped'
                ? []
                : [
                    {
                      key: 'stop',
                      label: t('cloud_sync_stop_project'),
                      icon: 'link_off',
                      disabled: running,
                      separated: true,
                      danger: true,
                      onClick: onStop,
                    },
                  ]),
            ]}
          />
        </RowActions>
      </td>
    </tr>
  )
}

// One linked Git repository. Git is synced in the project, so the row only opens things.
function RepositoryRow({ row }: { row: SyncedProject }) {
  const { t } = useTranslation()
  const id = keyOf(row)
  const Logo = providerOf(row)?.Logo
  const server = serverOf(row.url)
  const repo = row.url ? (
    <a href={row.url} target="_blank" rel="noopener noreferrer" translate="no">
      {row.folder}
    </a>
  ) : (
    <span translate="no">{row.folder}</span>
  )
  const status = (
    <AdminBadge variant={STATE_VARIANT[stateOf(row)]}>
      {t(STATE_KEYS[stateOf(row)])}
    </AdminBadge>
  )

  return (
    <tr>
      <td className="admin-panel-cell-user admin-panel-mobile-identity">
        <div className="admin-panel-primary admin-panel-cell-break">
          <a href={`/project/${row.projectId}`}>{row.name}</a>
        </div>
        {row.state === 'failed' && row.error ? (
          <div className="admin-panel-secondary admin-panel-cell-break">
            {describeError(row, row.error, t)}
          </div>
        ) : null}
        <div className="admin-panel-secondary admin-panel-cell-break d-lg-none">
          <span className="d-md-none">{labelOf(row)} · </span>
          {repo}
          {row.branch ? (
            <>
              {' · '}
              <span translate="no">{row.branch}</span>
            </>
          ) : null}
        </div>
        <div className="d-md-none">
          <Badges>{status}</Badges>
        </div>
      </td>
      <td className="d-none d-md-table-cell admin-panel-cell-nowrap">
        <span className="d-inline-flex align-items-center gap-2">
          {Logo ? <Logo size={20} /> : null}
          {labelOf(row)}
        </span>
      </td>
      <td className="d-none d-lg-table-cell admin-panel-cell-break">
        {repo}
        {server ? (
          <div className="admin-panel-secondary" translate="no">
            {server}
          </div>
        ) : null}
      </td>
      <td
        className="d-none d-lg-table-cell admin-panel-cell-break"
        translate="no"
      >
        {row.branch}
      </td>
      <td className="d-none d-md-table-cell">
        <Badges>{status}</Badges>
      </td>
      <td className="d-none d-lg-table-cell">
        {row.lastSyncedAt === undefined ? null : (
          <TimeAgo value={row.lastSyncedAt} />
        )}
      </td>
      <td className="admin-panel-cell-actions">
        <RowActions>
          {row.url ? (
            <ActionIcon
              id={`git-repo-open-${id}`}
              icon="open_in_new"
              label={t('sync_management_open_repo')}
              href={row.url}
              target="_blank"
            />
          ) : null}
          <ActionIcon
            id={`git-project-open-${id}`}
            icon="description"
            label={t('open_project')}
            href={`/project/${row.projectId}`}
          />
        </RowActions>
      </td>
    </tr>
  )
}
