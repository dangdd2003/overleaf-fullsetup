import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import {
  ActionIcon,
  AdminTable,
  EmptyRow,
  FilterHeader,
  ListFooter,
  ListSearch,
  ListToolbar,
  type MoreAction,
  MoreActions,
  RowActions,
  useCompactTable,
} from '@/shared/components/admin-panel'
import {
  deleteOwnTemplate,
  listOwnTemplates,
  ownTemplateFileUrl,
  withdrawOwnTemplate,
} from '../../api/client'
import type {
  OwnTemplate,
  OwnTemplatesResponse,
  SubmissionState,
} from '../../api/types'
import { useAsyncAction } from '../../hooks/use-async-action'
import { formatBytes } from '../../utils/format'
import type { ProjectTemplateResponse } from '../publish/publish-api'
import PublishTemplateModal from '../publish/publish-template-modal'
import { ConfirmActionModal } from '../shared/confirm-action-modal'
import type { Flash } from '../shared/flash'
import SourceBadge from '../shared/source-badge'
import SubmissionStatus from '../shared/submission-status'
import TimeAgo from '../shared/time-ago'
import ChooseProjectModal from './choose-project-modal'
import { StorageUsageBar } from './storage-usage'
import UploadTemplateModal from './upload-template-modal'

const COLUMN_COUNT = 5

type StatusFilter = SubmissionState | 'all'

// Keys are looked up with t() at render time, so each value must exist in en.json
const FILTER_KEYS: Record<StatusFilter, string> = {
  all: 'template_gallery_admin_filter_all',
  uploaded: 'template_gallery_state_uploaded',
  pending: 'template_gallery_state_pending',
  published: 'template_gallery_state_published',
  rejected: 'template_gallery_state_rejected',
  unpublished: 'template_gallery_state_unpublished',
}

const FILTERS = Object.keys(FILTER_KEYS) as StatusFilter[]

type Action = 'withdraw_update' | 'withdraw' | 'unpublish' | 'delete'

const ACTION_KEYS: Record<
  Action,
  { title: string; body: string; done: string; confirm: string }
> = {
  withdraw_update: {
    title: 'template_gallery_publish_withdraw_update',
    body: 'template_management_withdraw_update_body',
    done: 'template_management_withdraw_done',
    confirm: 'template_gallery_publish_withdraw_update',
  },
  withdraw: {
    title: 'template_gallery_publish_withdraw',
    body: 'template_management_withdraw_body',
    done: 'template_management_withdraw_done',
    confirm: 'template_gallery_publish_withdraw',
  },
  unpublish: {
    title: 'template_gallery_admin_submissions_unpublish_title',
    body: 'template_management_unpublish_body',
    done: 'template_gallery_admin_submissions_unpublish_done',
    confirm: 'unpublish',
  },
  delete: {
    title: 'template_gallery_admin_submissions_delete_title',
    body: 'template_gallery_admin_submissions_delete_body',
    done: 'template_gallery_admin_submissions_delete_done',
    confirm: 'template_gallery_admin_submissions_delete',
  },
}

type PublishTarget = {
  source: { projectId: string } | { token: string }
  name: string
  template: OwnTemplate | null
}

const titleOf = (row: OwnTemplate) => row.draft?.title || row.title

// Whether the owner can send the template to the gallery: a project at any
// time, an upload when it is not listed or waiting for review.
function canPublish(row: OwnTemplate) {
  return row.source === 'project'
    ? Boolean(row.project)
    : row.state !== 'published' && row.state !== 'pending'
}

function publishTarget(row: OwnTemplate): PublishTarget {
  return {
    source: row.project
      ? { projectId: row.project.id }
      : { token: row.token },
    name: row.project?.name ?? row.title,
    template: row,
  }
}

/**
 * The signed-in user's templates: from their projects and from uploaded ZIPs.
 */
export default function MyTemplates({ onFlash }: { onFlash(flash: Flash): void }) {
  const { t } = useTranslation()
  const compact = useCompactTable()
  const [data, setData] = useState<OwnTemplatesResponse | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [version, setVersion] = useState(0)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [dialog, setDialog] = useState<'project' | 'upload' | null>(null)
  const [publishing, setPublishing] = useState<PublishTarget | null>(null)
  const [pending, setPending] = useState<{
    action: Action
    row: OwnTemplate
  } | null>(null)
  const action = useAsyncAction()

  useEffect(() => {
    const controller = new AbortController()
    setIsLoading(true)
    listOwnTemplates(controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        setData(result)
        setLoadError(false)
        setIsLoading(false)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setLoadError(true)
        setIsLoading(false)
      })
    return () => controller.abort()
  }, [version])

  const refresh = useCallback(() => setVersion(v => v + 1), [])

  function ask(next: Action, row: OwnTemplate) {
    action.clearError()
    setPending({ action: next, row })
  }

  function confirm() {
    if (!pending) return
    const { row } = pending
    const expectedVersion = row.draft?.version ?? row.version
    void action.run(async () => {
      if (pending.action === 'delete') {
        await deleteOwnTemplate(row.token, expectedVersion)
      } else {
        await withdrawOwnTemplate(
          row.token,
          expectedVersion,
          pending.action === 'withdraw_update'
        )
      }
      onFlash({ type: 'success', content: t(ACTION_KEYS[pending.action].done) })
      setPending(null)
      refresh()
    })
  }

  function handlePublished({ mode }: ProjectTemplateResponse) {
    onFlash({
      type: 'success',
      content: t(
        mode === 'direct'
          ? 'template_management_published'
          : 'template_management_submitted'
      ),
    })
    setPublishing(null)
    refresh()
  }

  function handleUploaded(template: OwnTemplate) {
    setDialog(null)
    setPublishing(publishTarget(template))
    refresh()
  }

  const templates = data?.templates ?? []
  const query = search.trim().toLowerCase()
  const found = templates.filter(
    row =>
      !query ||
      [row.title, row.draft?.title, row.project?.name].some(text =>
        text?.toLowerCase().includes(query)
      )
  )
  const matches = (row: OwnTemplate, value: StatusFilter) =>
    value === 'all' ||
    row.state === value ||
    (value === 'pending' && Boolean(row.draft))
  const rows = found.filter(row => matches(row, filter))
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const mode = data?.mode ?? null

  const statusFilter = (
    <FilterHeader
      inline={compact}
      id="my-templates-status-filter"
      title={t('template_gallery_admin_submissions_col_state')}
      options={FILTERS.map(value => ({
        value,
        label: t(FILTER_KEYS[value]),
        count: found.filter(row => matches(row, value)).length,
      }))}
      value={filter}
      onChange={value => {
        setFilter(value as StatusFilter)
        setPage(1)
      }}
    />
  )

  return (
    <>
      {loadError ? (
        <Notification
          type="error"
          className="mb-4"
          content={t('template_gallery_admin_load_failed')}
          action={
            <OLButton variant="secondary" size="sm" onClick={refresh}>
              {t('refresh')}
            </OLButton>
          }
        />
      ) : null}
      {data && !mode ? (
        <Notification
          type="warning"
          className="mb-4"
          content={t('template_gallery_publish_submissions_disabled')}
        />
      ) : null}

      <ListToolbar
        search={
          <ListSearch
            value={search}
            onChange={value => {
              setSearch(value)
              setPage(1)
            }}
            placeholder={t('template_gallery_admin_search_placeholder')}
          />
        }
        actions={
          data ? (
            <>
              <StorageUsageBar storage={data.storage} />
              {mode ? (
                <>
                  <OLButton variant="secondary" onClick={() => setDialog('project')}>
                    {t('template_management_publish_project')}
                  </OLButton>
                  <OLButton variant="primary" onClick={() => setDialog('upload')}>
                    {t('template_management_upload')}
                  </OLButton>
                </>
              ) : null}
            </>
          ) : undefined
        }
      />
      <AdminTable
        label={t('template_management_my_templates')}
        loading={isLoading && templates.length > 0}
      >
        <thead>
          <tr>
            <th scope="col">
              {t('template_gallery_admin_col_title')}
              {compact && <div>{statusFilter}</div>}
            </th>
            {!compact && statusFilter}
            <th scope="col" className="d-none d-lg-table-cell">
              {t('size')}
            </th>
            <th scope="col" className="d-none d-lg-table-cell">
              {t('last_updated')}
            </th>
            <th scope="col" className="admin-panel-cell-actions">
              {t('template_gallery_admin_col_actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <EmptyRow colSpan={COLUMN_COUNT}>
              {isLoading && !data ? (
                <>
                  <OLSpinner />
                  <span className="visually-hidden">{t('loading')}</span>
                </>
              ) : (
                t('template_gallery_admin_submissions_empty')
              )}
            </EmptyRow>
          ) : (
            rows
              .slice((currentPage - 1) * pageSize, currentPage * pageSize)
              .map(row => (
                <TemplateRow
                  key={row.id}
                  row={row}
                  busy={action.busy || isLoading}
                  onPublish={
                    mode && canPublish(row)
                      ? () => setPublishing(publishTarget(row))
                      : undefined
                  }
                  onAction={ask}
                />
              ))
          )}
        </tbody>
      </AdminTable>

      {data ? (
        <ListFooter
          id="my-templates"
          total={rows.length}
          pageSize={pageSize}
          pageSizes={[10, 25, 50, 100]}
          onPageSizeChange={size => {
            setPageSize(size)
            setPage(1)
          }}
          page={currentPage}
          totalPages={totalPages}
          onPageChange={setPage}
        />
      ) : null}

      {dialog === 'project' && (
        <ChooseProjectModal
          usedProjectIds={
            new Set(templates.flatMap(({ project }) => project?.id ?? []))
          }
          onChoose={project => {
            setDialog(null)
            setPublishing({
              source: { projectId: project._id },
              name: project.name,
              template: null,
            })
          }}
          onHide={() => setDialog(null)}
        />
      )}
      {dialog === 'upload' && data && (
        <UploadTemplateModal
          storage={data.storage}
          onUploaded={handleUploaded}
          onHide={() => {
            setDialog(null)
            refresh()
          }}
        />
      )}
      {publishing && data && (
        <PublishTemplateModal
          show
          inManagement
          source={publishing.source}
          projectName={publishing.name}
          userName={data.userName}
          data={{ mode, template: publishing.template }}
          onChanged={handlePublished}
          onHide={() => setPublishing(null)}
        />
      )}
      {pending && (
        <ConfirmActionModal
          show
          title={t(ACTION_KEYS[pending.action].title)}
          body={
            <p className="mb-0">
              {t(ACTION_KEYS[pending.action].body, {
                title: titleOf(pending.row),
              })}
              {pending.action === 'unpublish' && mode === 'review' ? (
                <> {t('template_management_unpublish_review')}</>
              ) : null}
            </p>
          }
          confirmLabel={t(ACTION_KEYS[pending.action].confirm)}
          variant="danger"
          busy={action.busy}
          error={action.error}
          onConfirm={confirm}
          onHide={() => setPending(null)}
        />
      )}
    </>
  )
}

function TemplateRow({
  row,
  busy,
  onPublish,
  onAction,
}: {
  row: OwnTemplate
  busy: boolean
  onPublish?: () => void
  onAction(action: Action, row: OwnTemplate): void
}) {
  const { t } = useTranslation()
  const currentVersion = row.draft?.version ?? row.version
  const preview = ownTemplateFileUrl(row.token, currentVersion, 'pdf')
  const listed = row.state === 'published'
  const inUse = listed || row.state === 'pending'
  const reason = row.review?.state === 'rejected' ? row.review.reason : ''

  const ownerAction = (key: Action, label: string, icon: string): MoreAction => ({
    key,
    label,
    icon,
    disabled: busy,
    onClick: () => onAction(key, row),
  })

  return (
    <tr>
      <td className="admin-panel-cell-user admin-panel-mobile-identity">
        <div className="admin-panel-primary admin-panel-cell-break">
          <a
            href={listed && !row.draft ? row.href : preview}
            target="_blank"
            rel="noopener noreferrer"
          >
            {titleOf(row)}
          </a>
          <SourceBadge row={row} />
        </div>
        {reason ? (
          <div className="admin-panel-secondary admin-panel-cell-break">
            {t('template_gallery_publish_reason', { reason })}
          </div>
        ) : null}
        <div className="admin-panel-secondary d-lg-none">
          {row.size !== null && <>{formatBytes(row.size)} · </>}
          <TimeAgo value={row.updatedAt} />
        </div>
        <div className="d-md-none">
          <SubmissionStatus row={row} />
        </div>
      </td>
      <td className="d-none d-md-table-cell">
        <SubmissionStatus row={row} />
      </td>
      <td className="d-none d-lg-table-cell admin-panel-cell-nowrap">
        {row.size !== null && formatBytes(row.size)}
      </td>
      <td className="d-none d-lg-table-cell">
        <TimeAgo value={row.updatedAt} />
      </td>
      <td className="admin-panel-cell-actions">
        <RowActions>
          <ActionIcon
            id={`my-template-preview-${row.id}`}
            icon="visibility"
            label={t('view_pdf')}
            href={preview}
            target="_blank"
          />
          {onPublish && (
            <ActionIcon
              id={`my-template-publish-${row.id}`}
              icon="publish"
              label={inUse ? t('template_gallery_publish_update') : t('publish')}
              disabled={busy}
              onClick={onPublish}
            />
          )}
          <MoreActions
            id={`my-template-more-${row.id}`}
            actions={[
              ...(listed
                ? [
                    {
                      key: 'gallery',
                      label: t('view_in_template_gallery'),
                      icon: 'open_in_new',
                      href: row.href,
                    },
                  ]
                : []),
              ...(row.project
                ? [
                    {
                      key: 'project',
                      label: t('open_project'),
                      icon: 'description',
                      href: `/project/${row.project.id}`,
                    },
                  ]
                : []),
              {
                key: 'zip',
                label: t('template_gallery_admin_submissions_download_zip'),
                icon: 'download',
                href: ownTemplateFileUrl(row.token, currentVersion, 'zip'),
              },
              ...(row.draft
                ? [
                    ownerAction(
                      'withdraw_update',
                      t('template_gallery_publish_withdraw_update'),
                      'undo'
                    ),
                  ]
                : []),
              ...(row.state === 'pending'
                ? [
                    ownerAction(
                      'withdraw',
                      t('template_gallery_publish_withdraw'),
                      'undo'
                    ),
                  ]
                : []),
              ...(listed
                ? [ownerAction('unpublish', t('unpublish'), 'visibility_off')]
                : []),
              // The template of an existing project cannot be deleted
              {
                ...ownerAction(
                  'delete',
                  t('template_gallery_admin_submissions_delete'),
                  'delete'
                ),
                disabled: busy || !row.deletable,
                description: row.deletable
                  ? undefined
                  : t('template_management_delete_needs_no_project'),
                separated: true,
                danger: true,
              },
            ]}
          />
        </RowActions>
      </td>
    </tr>
  )
}
