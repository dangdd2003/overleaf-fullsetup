import { ChangeEvent, useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import getMeta from '@/utils/meta'
import SourceBadge from '../shared/source-badge'
import SubmissionStatus from '../shared/submission-status'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import {
  ActionIcon,
  AdminTable,
  EmptyRow,
  useCompactTable,
  FilterHeader,
  type FilterOption,
  ListFooter,
  ListSearch,
  ListToolbar,
  useDebouncedSearch,
  MoreActions,
  RowActions,
} from '@/shared/components/admin-panel'
import {
  approveSubmission,
  deleteSubmission,
  listSubmissions,
  rejectSubmission,
  submissionFileUrl,
  unpublishSubmission,
} from '../../api/client'
import { errorMessage } from '../../api/errors'
import type {
  ListSubmissionsResponse,
  SubmissionFilter,
  SubmissionRow,
} from '../../api/types'
import { useAsyncAction } from '../../hooks/use-async-action'
import { formatCount } from '../../utils/format'
import { ConfirmActionModal } from '../shared/confirm-action-modal'
import type { Flash } from '../shared/flash'
import TimeAgo from '../shared/time-ago'

const COLUMN_COUNT = 4

const FILTERS: readonly SubmissionFilter[] = [
  'review',
  'published',
  'rejected',
  'unpublished',
  'all',
]

// Keys are looked up with t() at render time, so each value must exist in en.json
const FILTER_KEYS: Record<SubmissionFilter, string> = {
  review: 'template_gallery_admin_submissions_filter_review',
  published: 'template_gallery_state_published',
  rejected: 'template_gallery_state_rejected',
  unpublished: 'template_gallery_state_unpublished',
  all: 'template_gallery_admin_filter_all',
}

type Action = 'approve' | 'reject' | 'unpublish' | 'delete'

type SubmissionsTabProps = {
  onFlash(flash: Flash): void
}

export default function SubmissionsTab({ onFlash }: SubmissionsTabProps) {
  const { t } = useTranslation()
  const compact = useCompactTable()
  const [owner, setOwner] = useState(() =>
    new URLSearchParams(window.location.search).get('owner') ?? ''
  )
  const [filter, setFilter] = useState<SubmissionFilter>(owner ? 'all' : 'review')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const search = useDebouncedSearch(owner, value => {
    setOwner(value)
    setPage(1)
    const url = new URL(window.location.href)
    if (value) url.searchParams.set('owner', value)
    else url.searchParams.delete('owner')
    window.history.replaceState(window.history.state, '', url)
  })
  const [data, setData] = useState<ListSubmissionsResponse | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [version, setVersion] = useState(0)
  const [pending, setPending] = useState<{
    action: Action
    row: SubmissionRow
  } | null>(null)
  const [reason, setReason] = useState('')
  const action = useAsyncAction()

  useEffect(() => {
    const controller = new AbortController()
    setIsLoading(true)
    listSubmissions({ filter, owner, page, pageSize }, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        if (page > Math.max(1, result.totalPages)) {
          setPage(Math.max(1, result.totalPages))
          return
        }
        setData(result)
        setLoadError(false)
        setIsLoading(false)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setData(null)
        setLoadError(true)
        setIsLoading(false)
      })
    return () => controller.abort()
  }, [filter, owner, page, pageSize, version])

  const refresh = useCallback(() => setVersion(v => v + 1), [])

  function ask(next: Action, row: SubmissionRow) {
    action.clearError()
    setReason('')
    setPending({ action: next, row })
  }

  function confirm() {
    if (!pending) return
    const { row } = pending
    const expectedVersion = row.draft?.version ?? row.version
    void action.run(async () => {
      switch (pending.action) {
        case 'approve':
          await approveSubmission(row.token, expectedVersion)
          break
        case 'reject':
          await rejectSubmission(row.token, expectedVersion, reason.trim())
          break
        case 'unpublish':
          await unpublishSubmission(row.token, expectedVersion)
          break
        case 'delete':
          await deleteSubmission(row.token, expectedVersion)
          break
      }
      onFlash({
        type: 'success',
        content: t(`template_gallery_admin_submissions_${pending.action}_done`),
      })
      setPending(null)
      refresh()
    })
  }

  const items = data?.items ?? []
  const dimmed = isLoading && items.length > 0

  const filterOptions: FilterOption[] = FILTERS.map(option => ({
    value: option,
    label: t(FILTER_KEYS[option]),
    count:
      !owner && option === 'review'
        ? data?.counts.review
        : !owner && option === 'published'
          ? data?.counts.published
          : undefined,
  }))

  function changeFilter(value: string) {
    const next = FILTERS.find(option => option === value)
    if (next) {
      setFilter(next)
      setPage(1)
    }
  }

  const statusFilter = (
    <FilterHeader
      inline={compact}
      id="template-gallery-submissions-status-filter"
      title={t('template_gallery_admin_submissions_col_state')}
      options={filterOptions}
      value={filter}
      onChange={changeFilter}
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

      <ListToolbar
        search={
          <ListSearch
            value={search.value}
            onChange={search.onChange}
            loading={isLoading}
            placeholder={`${t('template_gallery_admin_submissions_col_owner')} · ${t('admin_audit_info_user_id', 'User ID')}`}
          />
        }
      />
      <AdminTable
        label={t('template_gallery_admin_tab_submissions')}
        loading={dimmed}
      >
        <thead>
          <tr>
            <th scope="col">
              {t('template_gallery_admin_col_title')}
              {compact && <div>{statusFilter}</div>}
            </th>
            {!compact && statusFilter}
            <th scope="col" className="d-none d-lg-table-cell">
              {t('template_gallery_admin_submissions_col_submitted')}
            </th>
            <th scope="col" className="admin-panel-cell-actions">
              {t('template_gallery_admin_col_actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <EmptyRow colSpan={COLUMN_COUNT}>
              {isLoading ? (
                <>
                  <OLSpinner />
                  <span className="visually-hidden">{t('loading')}</span>
                </>
              ) : (
                t('template_gallery_admin_submissions_empty')
              )}
            </EmptyRow>
          ) : (
            items.map(row => (
              <SubmissionTableRow
                key={row.id}
                row={row}
                busy={action.busy || isLoading}
                onAction={ask}
              />
            ))
          )}
        </tbody>
      </AdminTable>

      {data ? (
        <ListFooter
          id="template-gallery-submissions"
          disabled={isLoading}
          total={data.total}
          summary={owner
            ? undefined
            : t('template_gallery_admin_submissions_counts', {
                review: formatCount(data.counts.review),
                published: formatCount(data.counts.published),
              })}
          pageSize={pageSize}
          pageSizes={[10, 25, 50, 100]}
          onPageSizeChange={size => {
            setPageSize(size)
            setPage(1)
          }}
          page={page}
          totalPages={data.totalPages}
          onPageChange={setPage}
        />
      ) : null}

      {pending && (
        <ConfirmActionModal
          show
          title={t(`template_gallery_admin_submissions_${pending.action}_title`)}
          body={
            <>
              <p className="mb-3">
                {t(`template_gallery_admin_submissions_${pending.action}_body`, {
                  title: pending.row.draft?.title || pending.row.title,
                })}
              </p>
              {pending.action === 'reject' && (
                <OLFormGroup controlId="template-gallery-reject-reason">
                  <OLFormLabel>
                    {t('template_gallery_admin_submissions_reason')}
                  </OLFormLabel>
                  <OLFormControl
                    as="textarea"
                    rows={3}
                    maxLength={1000}
                    value={reason}
                    onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                      setReason(event.target.value)
                    }
                  />
                </OLFormGroup>
              )}
            </>
          }
          confirmLabel={t(`template_gallery_admin_submissions_${pending.action}`)}
          variant={pending.action === 'approve' ? 'primary' : 'danger'}
          busy={action.busy}
          error={action.error}
          onConfirm={confirm}
          onHide={() => setPending(null)}
        />
      )}
      {action.error && !pending ? (
        <Notification
          type="error"
          className="mt-3"
          content={errorMessage(t, action.error)}
        />
      ) : null}
    </>
  )
}

function SubmissionTableRow({
  row,
  busy,
  onAction,
}: {
  row: SubmissionRow
  busy: boolean
  onAction(action: Action, row: SubmissionRow): void
}) {
  const { t } = useTranslation()
  const underReview = row.state === 'pending' || Boolean(row.draft)
  const reviewVersion = row.draft?.version ?? row.version
  const preview = submissionFileUrl(row.token, reviewVersion, 'pdf')
  const owner = row.owner.email || row.owner.name || row.owner.id

  return (
    <tr>
      <td className="admin-panel-cell-user admin-panel-mobile-identity">
        <div className="admin-panel-primary admin-panel-cell-break">
          <a href={underReview || row.state !== 'published' ? preview : row.href} target="_blank" rel="noopener noreferrer">
            {row.draft?.title || row.title}
          </a>
          <SourceBadge row={row} />
        </div>
        <div className="admin-panel-secondary admin-panel-cell-break">
          {row.owner.id && getMeta('ol-navbar')?.canDisplayAdminUserManagement ? (
            <a href={`/admin/users/${row.owner.id}`}>{owner}</a>
          ) : owner}
          {row.draft && row.draft.title !== row.title ? (
            <div>{row.title}</div>
          ) : null}
        </div>
        <div className="admin-panel-secondary d-lg-none">
          {t('template_gallery_admin_submissions_col_submitted')}: <TimeAgo value={row.submittedAt} />
        </div>
        <div className="d-md-none"><SubmissionStatus row={row} /></div>
      </td>
      <td className="d-none d-md-table-cell">
        <SubmissionStatus row={row} />
      </td>
      <td className="d-none d-lg-table-cell">
        <TimeAgo value={row.submittedAt} />
      </td>
      <td className="admin-panel-cell-actions">
        <RowActions>
          <ActionIcon
            id={`template-gallery-submission-preview-${row.id}`}
            icon="visibility"
            label={t('view_pdf')}
            href={preview}
            target="_blank"
          />
          {row.approvable && (
            <ActionIcon
              id={`template-gallery-submission-approve-${row.id}`}
              icon="check_circle"
              label={t('template_gallery_admin_submissions_approve')}
              disabled={busy}
              onClick={() => onAction('approve', row)}
            />
          )}
          <MoreActions
            id={`template-gallery-submission-more-${row.id}`}
            actions={[
              ...(underReview
                ? [
                    {
                      key: 'reject',
                      label: t('template_gallery_admin_submissions_reject'),
                      icon: 'block',
                      disabled: busy,
                      onClick: () => onAction('reject', row),
                    },
                  ]
                : []),
              ...(row.state === 'published'
                ? [
                    {
                      key: 'unpublish',
                      label: t('template_gallery_admin_submissions_unpublish'),
                      icon: 'visibility_off',
                      disabled: busy,
                      onClick: () => onAction('unpublish', row),
                    },
                  ]
                : []),
              {
                key: 'zip',
                label: t('template_gallery_admin_submissions_download_zip'),
                icon: 'download',
                href: submissionFileUrl(row.token, reviewVersion, 'zip'),
              },
              // The template of an existing project can only be unpublished
              ...(row.deletable
                ? [
                    {
                      key: 'delete',
                      label: t('template_gallery_admin_submissions_delete'),
                      icon: 'delete',
                      disabled: busy,
                      separated: true,
                      danger: true,
                      onClick: () => onAction('delete', row),
                    },
                  ]
                : []),
            ]}
          />
        </RowActions>
      </td>
    </tr>
  )
}
