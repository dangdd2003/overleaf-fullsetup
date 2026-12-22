import { useTranslation } from 'react-i18next'
import { useState, useEffect, useCallback, useRef } from 'react'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import { getJSON } from '@/infrastructure/fetch-json'
import getMeta from '@/utils/meta'
import TransferProjectModal from './transfer-project-modal'
import TexLiveVersionModal from './tex-live-version-modal'
import UserProjectActionModal, {
  type ProjectAction,
  type ActionProject,
} from './user-project-action-modal'
import { relativeTime, uiLocale } from '../utils/ui-dates'
import {
  ActionIcon,
  AdminBadge,
  AdminSection,
  AdminTable,
  EmptyRow,
  FilterHeader,
  ListFooter,
  ListSearch,
  ListToolbar,
  MoreActions,
  RowActions,
  SortButton,
  SortHeader,
  useCompactTable,
  useDebouncedSearch,
  type SortOrder,
} from '@/shared/components/admin-panel'

export type ProjectStatus = 'active' | 'archived' | 'trashed' | 'deleted'
export type ProjectFilter = 'all' | ProjectStatus
export type ProjectSort = 'name' | 'lastUpdated' | 'deletedAt'

export interface ProjectItem {
  _id: string
  name: string
  lastUpdated?: string | Date | null
  collaboratorCount: number
  accessLevel: string
  status: ProjectStatus
  deletedAt?: string | Date | null
  imageName?: string | null
}

export interface AdminUserProjectsCardProps {
  userId: string
  userEmail: string
  isSelf?: boolean
  onError: (err: string) => void
  onSuccess: (msg: string) => void
}

interface TransferConfig {
  show: boolean
  isBulk: boolean
  projectId?: string
  projectName?: string
  projectIds?: string[]
}

interface ActionConfig {
  action: ProjectAction
  projects: ActionProject[]
}

const PROJECT_FILTERS: ProjectFilter[] = [
  'all',
  'active',
  'archived',
  'trashed',
  'deleted',
]

// Direction a sort column starts in when it is picked
const DEFAULT_SORT_ORDER: Record<ProjectSort, SortOrder> = {
  name: 'asc',
  lastUpdated: 'desc',
  deletedAt: 'desc',
}

const COLUMN_COUNT = 7

export default function AdminUserProjectsCard({
  userId,
  userEmail,
  isSelf = false,
  onError,
  onSuccess,
}: AdminUserProjectsCardProps) {
  const { t } = useTranslation()
  const compact = useCompactTable()
  const [projects, setProjects] = useState<ProjectItem[]>([])
  const [total, setTotal] = useState(0)
  const [counts, setCounts] = useState<Partial<Record<ProjectFilter, number>>>({})
  const canDisplayProjectUrlLookup = getMeta('ol-navbar')?.canDisplayProjectUrlLookup
  const [totalPages, setTotalPages] = useState(1)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [searchQuery, setSearchQuery] = useState('')
  const [status, setStatus] = useState<ProjectFilter>('all')
  const [sort, setSort] = useState<ProjectSort>('lastUpdated')
  const [order, setOrder] = useState<SortOrder>('desc')
  const [selected, setSelected] = useState<string[]>([])
  const [isLoading, setIsLoading] = useState(true)

  const [transferConfig, setTransferConfig] = useState<TransferConfig>({
    show: false,
    isBulk: false,
  })
  const [actionConfig, setActionConfig] = useState<ActionConfig | null>(null)
  const [texLiveProject, setTexLiveProject] = useState<ProjectItem | null>(
    null
  )
  // the editor offers a TeX Live menu only when images are configured
  const canChangeTexLive = (getMeta('ol-imageNames') || []).length > 0

  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  const headerCheckboxRef = useRef<HTMLInputElement | null>(null)

  const search = useDebouncedSearch('', query => {
    setSearchQuery(query)
    setPage(1)
    setSelected([])
  })

  const request = useRef<AbortController | null>(null)
  const fetchProjects = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setIsLoading(true)
    try {
      const queryParams = new URLSearchParams({
        page: page.toString(),
        limit: String(pageSize),
        search: searchQuery,
        status,
        sort,
        order,
      })
      const res = await getJSON<{
        projects: ProjectItem[]
        total: number
        counts: Record<ProjectFilter, number>
        totalPages: number
        page: number
      }>(`/admin/users/api/users/${userId}/projects?${queryParams.toString()}`, {
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      setProjects(res.projects || [])
      setTotal(res.total ?? 0)
      setCounts(res.counts || {})
      setTotalPages(res.totalPages || 1)
      // The last project of a later page was removed: step back
      if ((res.projects || []).length === 0 && page > 1) {
        setPage(Math.max(1, res.totalPages || 1))
        setSelected([])
      }
    } catch (err: any) {
      if (controller.signal.aborted) return
      onErrorRef.current?.(
        err?.message ||
          t('admin_load_projects_failed', 'Failed to load user projects')
      )
    } finally {
      if (!controller.signal.aborted) setIsLoading(false)
    }
  }, [userId, page, pageSize, searchQuery, status, sort, order, t])

  useEffect(() => {
    fetchProjects()
    return () => request.current?.abort()
  }, [fetchProjects])

  const selectedProjects = projects.filter((p) => selected.includes(p._id))
  const allVisibleSelected =
    projects.length > 0 && selectedProjects.length === projects.length
  const someVisibleSelected = selectedProjects.length > 0 && !allVisibleSelected

  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = someVisibleSelected
    }
  }, [someVisibleSelected])

  function changeStatus(next: ProjectFilter) {
    setStatus(next)
    setPage(1)
    setSelected([])
    // Deletion date sorts the deleted list; other lists go back to last modified
    if (next === 'deleted') {
      setSort('deletedAt')
      setOrder(DEFAULT_SORT_ORDER.deletedAt)
    } else if (sort === 'deletedAt') {
      setSort('lastUpdated')
      setOrder(DEFAULT_SORT_ORDER.lastUpdated)
    }
  }

  function changeSort(key: ProjectSort) {
    if (key === sort) {
      setOrder((current) => (current === 'asc' ? 'desc' : 'asc'))
    } else {
      setSort(key)
      setOrder(DEFAULT_SORT_ORDER[key])
    }
    setPage(1)
    setSelected([])
  }

  function toggleSelected(id: string) {
    setSelected((current) =>
      current.includes(id) ? current.filter((x) => x !== id) : [...current, id]
    )
  }

  function toggleSelectAllVisible() {
    setSelected(allVisibleSelected ? [] : projects.map((p) => p._id))
  }

  function handleActionSuccess(msg: string) {
    onSuccess(msg)
    setSelected([])
    fetchProjects()
  }

  function handlePageClick(newPage: number) {
    setSelected([])
    setPage(newPage)
  }

  function downloadSelected() {
    window.location.assign(
      `/project/download/zip?project_ids=${selectedProjects.map((p) => p._id).join(',')}`
    )
  }

  const isDeletedList = status === 'deleted'
  const dateSortKey: ProjectSort = isDeletedList ? 'deletedAt' : 'lastUpdated'

  function renderStatusBadge(p: ProjectItem) {
    switch (p.status) {
      case 'deleted':
        return <AdminBadge variant="danger">{t('admin_project_status_deleted', 'Deleted')}</AdminBadge>
      case 'trashed':
        return <AdminBadge>{t('trashed', 'Trashed')}</AdminBadge>
      case 'archived':
        return <AdminBadge>{t('archived', 'Archived')}</AdminBadge>
      default:
        return <AdminBadge variant="positive">{t('active', 'Active')}</AdminBadge>
    }
  }

  function renderBulkActions() {
    if (selectedProjects.length === 0) return null

    return (
      <>
        <span className="d-inline-flex align-items-center gap-2">
          <AdminBadge variant="info">{selectedProjects.length}</AdminBadge>
          <span>
            {selectedProjects.length === 1
              ? t('admin_project_selected', 'project selected')
              : t('admin_projects_selected', 'projects selected')}
          </span>
        </span>
        <OLButton variant="secondary" size="sm" onClick={() => setSelected([])}>
          {t('admin_deselect_all', 'Deselect all')}
        </OLButton>
        <span className="admin-panel-actions" role="group" aria-label={t('actions', 'Actions')}>
          {isDeletedList ? (
            <>
              <ActionIcon id="admin-projects-bulk-restore" icon="restore_from_trash" label={t('admin_restore_selected', 'Restore Selected')} disabled={isSelf} onClick={() => setActionConfig({ action: 'restore', projects: selectedProjects })} />
              <ActionIcon id="admin-projects-bulk-purge" icon="delete_forever" label={t('admin_purge_selected', 'Purge Selected')} danger disabled={isSelf} onClick={() => setActionConfig({ action: 'purge', projects: selectedProjects })} />
            </>
          ) : (
            <>
              <ActionIcon id="admin-projects-bulk-download" icon="download" label={t('download', 'Download')} onClick={downloadSelected} />
              <ActionIcon id="admin-projects-bulk-owner" icon="drive_file_move" label={t('change_owner', 'Change owner')} disabled={isSelf} onClick={() => setTransferConfig({ show: true, isBulk: false, projectIds: selected })} />
              <ActionIcon id="admin-projects-bulk-delete" icon="delete" label={t('admin_delete_selected', 'Delete Selected')} danger disabled={isSelf} onClick={() => setActionConfig({ action: 'delete', projects: selectedProjects })} />
            </>
          )}
        </span>
      </>
    )
  }

  const dateSort = {
    label: isDeletedList ? t('deleted_at', 'Deleted At') : t('last_modified', 'Last modified'),
    active: sort === dateSortKey,
    order,
    onSort: () => changeSort(dateSortKey),
  }
  const statusFilter = (
    <FilterHeader
      inline={compact}
      id="admin-user-projects-status-filter"
      title={t('status', 'Status')}
      value={status}
      options={PROJECT_FILTERS.map((value) => ({
        value,
        count: counts[value],
        label:
          value === 'all'
            ? t('all', 'All')
            : value === 'active'
              ? t('active', 'Active')
              : value === 'archived'
                ? t('archived', 'Archived')
                : value === 'trashed'
                  ? t('trashed', 'Trashed')
                  : t('admin_project_status_deleted', 'Deleted'),
      }))}
      onChange={(value) => changeStatus(value as ProjectFilter)}
    />
  )

  const toolbarActions = (
    <>
      {renderBulkActions()}
      {total > 0 && !isDeletedList ? (
        <OLButton
          variant="secondary"
          size="sm"
          disabled={isSelf}
          onClick={() =>
            setTransferConfig({
              show: true,
              isBulk: true,
            })
          }
        >
          {t('admin_transfer_all_projects', 'Transfer All Projects')}
        </OLButton>
      ) : null}
    </>
  )

  return (
    <AdminSection
      id="admin-user-projects-title"
      title={
        <span className="d-inline-flex align-items-center gap-2">
          {t('admin_owned_projects', 'Owned Projects')}
          <AdminBadge variant={total > 0 ? 'info' : 'neutral'}>
            {total === 1
              ? t('admin_projects_count_one', '1 Project')
              : t('admin_projects_count_other', '__count__ Projects', {
                  count: total,
                })}
          </AdminBadge>
        </span>
      }
    >
      {isSelf ? (
        <div className="alert alert-info small">
          {t(
            'admin_transfer_self_disabled',
            'Projects owned by your own account cannot be transferred here.'
          )}
        </div>
      ) : null}

      <ListToolbar
        search={
          <ListSearch
            value={search.value}
            onChange={search.onChange}
            placeholder={t(
              'admin_search_projects_name_or_id',
              'Search projects by name or ID...'
            )}
          />
        }
        actions={toolbarActions}
      />

      {compact && (
        <div className="admin-panel-compact-filters">
          {statusFilter}
          <SortButton {...dateSort} />
        </div>
      )}
      <AdminTable
        loading={isLoading}
        label={t('admin_owned_projects', 'Owned Projects')}
      >
        <thead>
          <tr>
            <th scope="col" className="admin-panel-cell-checkbox">
              <OLFormCheckbox
                inputRef={headerCheckboxRef}
                autoComplete="off"
                checked={allVisibleSelected}
                onChange={toggleSelectAllVisible}
                aria-label={t(
                  'admin_select_all_projects_on_page',
                  'Select all projects on page'
                )}
              />
            </th>
            <SortHeader
              label={t('project_name', 'Project name')}
              active={sort === 'name'}
              order={order}
              onSort={() => changeSort('name')}
            />
            {!compact && (
              <>
                {statusFilter}
                <SortHeader {...dateSort} />
              </>
            )}
            <th scope="col" className="d-none d-md-table-cell">{t('collaborators', 'Collaborators')}</th>
            <th scope="col" className="d-none d-md-table-cell">{t('admin_access', 'Access')}</th>
            <th scope="col" className="admin-panel-cell-actions">
              {t('actions', 'Actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {isLoading && projects.length === 0 ? (
            <EmptyRow colSpan={COLUMN_COUNT}>
              <OLSpinner />
            </EmptyRow>
          ) : projects.length === 0 ? (
            <EmptyRow colSpan={COLUMN_COUNT}>
              {searchQuery || status !== 'all'
                ? t(
                    'admin_no_matching_projects',
                    'No projects matching your search query.'
                  )
                : t(
                    'admin_no_owned_projects',
                    'This user does not own any projects.'
                  )}
            </EmptyRow>
          ) : (
            projects.map((p) => {
              const isPublic =
                p.accessLevel === 'public' ||
                p.accessLevel === 'readAndWrite' ||
                p.accessLevel === 'readOnly'
              const isDeleted = p.status === 'deleted'
              const dateValue = isDeleted ? p.deletedAt : p.lastUpdated

              return (
                <tr key={p._id}>
                  <td className="admin-panel-cell-checkbox">
                    <OLFormCheckbox
                      autoComplete="off"
                      checked={selected.includes(p._id)}
                      onChange={() => toggleSelected(p._id)}
                      aria-label={t('admin_select_project', 'Select project')}
                    />
                  </td>
                  <td className="admin-panel-cell-user admin-panel-mobile-identity">
                    <div className="admin-panel-primary">
                      {canDisplayProjectUrlLookup ? (
                        <a
                          href={`/admin/project/${p._id}`}
                        >
                          {p.name}
                        </a>
                      ) : (
                        <span>{p.name}</span>
                      )}
                    </div>
                    <div className="admin-panel-secondary admin-panel-cell-break">
                      {p._id}
                    </div>
                    {compact && (
                      <div className="admin-panel-secondary">
                        {renderStatusBadge(p)} {dateValue ? relativeTime(dateValue) : '—'}
                      </div>
                    )}
                    <div className="admin-panel-secondary d-md-none">
                      {t('collaborators', 'Collaborators')}: {p.collaboratorCount}<br />
                      {t('admin_access', 'Access')}: {isPublic ? t('public', 'Public') : t('private', 'Private')}
                    </div>
                  </td>
                  {!compact && (
                    <>
                      <td>{renderStatusBadge(p)}</td>
                      <td
                        className="admin-panel-cell-nowrap"
                        title={
                          dateValue
                            ? new Date(dateValue).toLocaleString(uiLocale())
                            : undefined
                        }
                      >
                        {dateValue ? relativeTime(dateValue) : '—'}
                      </td>
                    </>
                  )}
                  <td className="d-none d-md-table-cell">{p.collaboratorCount}</td>
                  <td className="d-none d-md-table-cell">
                    {isPublic ? (
                      <AdminBadge variant="info">{t('public', 'Public')}</AdminBadge>
                    ) : (
                      <AdminBadge>{t('private', 'Private')}</AdminBadge>
                    )}
                  </td>
                  <td className="admin-panel-cell-actions">
                    <RowActions>
                      {isDeleted ? (
                        <ActionIcon
                          id={`admin-user-project-restore-${p._id}`}
                          icon="restore"
                          label={t('restore', 'Restore')}
                          disabled={isSelf}
                          onClick={() =>
                            setActionConfig({
                              action: 'restore',
                              projects: [p],
                            })
                          }
                        />
                      ) : (
                        <>
                          <ActionIcon
                            id={`admin-user-project-open-${p._id}`}
                            icon="open_in_new"
                            label={t('open_project', 'Open Project')}
                            href={`/project/${p._id}`}
                            target="_blank"
                          />
                          <ActionIcon
                            id={`admin-user-project-zip-${p._id}`}
                            icon="download"
                            label={t('download', 'Download')}
                            href={`/project/download/zip?project_ids=${p._id}`}
                          />
                        </>
                      )}
                      <MoreActions
                        id={`admin-user-project-actions-${p._id}`}
                        actions={
                          isDeleted
                            ? [
                                {
                                  key: 'purge',
                                  label: t(
                                    'admin_permanently_delete',
                                    'Permanently Delete'
                                  ),
                                  icon: 'delete_forever',
                                  danger: true,
                                  disabled: isSelf,
                                  onClick: () =>
                                    setActionConfig({
                                      action: 'purge',
                                      projects: [p],
                                    }),
                                },
                              ]
                            : [
                                {
                                  key: 'owner',
                                  label: t('change_owner', 'Change owner'),
                                  icon: 'drive_file_move',
                                  disabled: isSelf,
                                  onClick: () =>
                                    setTransferConfig({
                                      show: true,
                                      isBulk: false,
                                      projectId: p._id,
                                      projectName: p.name,
                                    }),
                                },
                                ...(canChangeTexLive
                                  ? [
                                      {
                                        key: 'tex-live',
                                        label: t(
                                          'admin_change_tex_live_version',
                                          'Change TeX Live version'
                                        ),
                                        icon: 'build',
                                        disabled: isSelf,
                                        onClick: () => setTexLiveProject(p),
                                      },
                                    ]
                                  : []),
                                {
                                  key: 'delete',
                                  label: t('delete', 'Delete'),
                                  icon: 'delete',
                                  danger: true,
                                  disabled: isSelf,
                                  separated: true,
                                  onClick: () =>
                                    setActionConfig({
                                      action: 'delete',
                                      projects: [p],
                                    }),
                                },
                              ]
                        }
                      />
                    </RowActions>
                  </td>
                </tr>
              )
            })
          )}
        </tbody>
      </AdminTable>

      {total > 0 ? (
        <ListFooter
          id="admin-user-projects"
          disabled={isLoading}
          total={total}
          page={page}
          totalPages={totalPages}
          onPageChange={handlePageClick}
          pageSize={pageSize}
          onPageSizeChange={size => {
            setPageSize(size)
            handlePageClick(1)
          }}
        />
      ) : null}

      <TransferProjectModal
        show={transferConfig.show}
        onHide={() => setTransferConfig((prev) => ({ ...prev, show: false }))}
        fromUserId={userId}
        fromUserEmail={userEmail}
        projectId={transferConfig.projectId}
        projectName={transferConfig.projectName}
        projectIds={transferConfig.projectIds}
        isBulk={transferConfig.isBulk}
        totalProjectCount={total}
        onSuccess={handleActionSuccess}
      />

      <TexLiveVersionModal
        userId={userId}
        project={texLiveProject}
        onHide={() => setTexLiveProject(null)}
        onSuccess={handleActionSuccess}
      />

      <UserProjectActionModal
        show={actionConfig !== null}
        onHide={() => setActionConfig(null)}
        userId={userId}
        action={actionConfig?.action ?? null}
        projects={actionConfig?.projects ?? []}
        onSuccess={handleActionSuccess}
      />
    </AdminSection>
  )
}
