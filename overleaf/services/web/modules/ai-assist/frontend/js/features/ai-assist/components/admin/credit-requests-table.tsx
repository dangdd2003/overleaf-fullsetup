import { type ChangeEvent, type FormEvent, useEffect, useId, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { FetchError, getJSON, postJSON } from '@/infrastructure/fetch-json'
import { formatCreditBalance } from '@/shared/utils/format-credit-balance'
import Notification from '@/shared/components/notification'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import {
  ActionIcon,
  AdminBadge,
  AdminSection,
  AdminTable,
  EmptyRow,
  FilterHeader,
  ListSearch,
  ListToolbar,
  RowActions,
  type BadgeVariant,
  useCompactTable,
  useDebouncedSearch,
} from '@/shared/components/admin-panel'
import ConfirmActionModal from './confirm-action-modal'
import CreditTablePagination from './credit-table-pagination'
import {
  formatCycleDate,
  type CreditRequestRow,
  type CreditRequestsListResponse,
  type CreditRequestStatus,
  type FlashMessage,
} from './types'

type Props = {
  onFlash(type: FlashMessage['type'], content: string): void
  onDecided(): void
  onPendingCountChange(count: number): void
}

const STATUSES: CreditRequestStatus[] = ['pending', 'approved', 'declined']
const MAX_GRANT = 1000000

const STATUS_VARIANTS: Record<CreditRequestStatus, BadgeVariant> = {
  pending: 'warning',
  approved: 'positive',
  declined: 'neutral',
}

function statusLabel(t: TFunction, status: CreditRequestStatus) {
  switch (status) {
    case 'pending':
      return t('pending')
    case 'approved':
      return t('ai_assist_admin_request_status_approved', 'Approved')
    case 'declined':
      return t('ai_assist_admin_request_status_declined', 'Declined')
  }
}

function errorMessage(t: TFunction, error: unknown) {
  return error instanceof FetchError
    ? error.getUserFacingMessage()
    : t('ai_assist_please_try_again', 'Please try again.')
}

function isClosed(error: unknown) {
  return error instanceof FetchError && error.data?.code === 'creditRequestClosed'
}

function ApproveRequestModal({
  request,
  busy,
  error,
  onSubmit,
  onHide,
}: {
  request: CreditRequestRow
  busy: boolean
  error: string | null
  onSubmit(credits: number): void
  onHide(): void
}) {
  const { t } = useTranslation()
  const inputId = useId()
  const [amountInput, setAmountInput] = useState('')
  const credits = Number(amountInput)
  const isValid =
    amountInput.trim() !== '' &&
    Number.isInteger(credits) &&
    credits > 0 &&
    credits <= MAX_GRANT

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!isValid || busy) return
    onSubmit(credits)
  }

  return (
    <OLModal show onHide={onHide} size="sm">
      <OLForm onSubmit={handleSubmit}>
        <OLModalHeader>
          <OLModalTitle>
            {t('ai_assist_admin_approve_request', 'Approve credit request')}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          {error ? (
            <Notification type="error" content={error} className="mb-3" />
          ) : null}
          <p className="mb-3">
            {t(
              'ai_assist_admin_approve_request_for',
              'Grant top-up credits to __user__.',
              { user: request.email || request.userId }
            )}
          </p>
          <OLFormGroup>
            <OLFormLabel htmlFor={inputId}>
              {t('ai_assist_admin_credits_to_grant', 'Credits to grant')}
            </OLFormLabel>
            <OLFormControl
              id={inputId}
              type="number"
              min={1}
              max={MAX_GRANT}
              step={1}
              required
              placeholder={t('ai_assist_admin_grant_amount_placeholder', 'e.g. 500')}
              value={amountInput}
              disabled={busy}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setAmountInput(e.target.value)
              }
            />
          </OLFormGroup>
        </OLModalBody>
        <OLModalFooter>
          <OLButton variant="secondary" onClick={onHide} disabled={busy}>
            {t('cancel', 'Cancel')}
          </OLButton>
          <OLButton
            variant="primary"
            type="submit"
            disabled={!isValid || busy}
            isLoading={busy}
          >
            {t('ai_assist_admin_approve', 'Approve')}
          </OLButton>
        </OLModalFooter>
      </OLForm>
    </OLModal>
  )
}

export default function CreditRequestsTable({
  onFlash,
  onDecided,
  onPendingCountChange,
}: Props) {
  const { t, i18n } = useTranslation()
  const compact = useCompactTable()
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<'all' | CreditRequestStatus>('pending')
  const [page, setPage] = useState(1)
  const [limit, setLimit] = useState(20)
  const [revision, setRevision] = useState(0)
  const search = useDebouncedSearch('', next => {
    setQuery(next)
    setPage(1)
  })
  const [result, setResult] = useState<
    (CreditRequestsListResponse & { url: string }) | null
  >(null)
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  const [approving, setApproving] = useState<CreditRequestRow | null>(null)
  const [declining, setDeclining] = useState<CreditRequestRow | null>(null)
  const [decisionError, setDecisionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const params = new URLSearchParams()
  if (query) params.set('q', query)
  if (status !== 'all') params.set('status', status)
  if (page !== 1) params.set('page', String(page))
  if (limit !== 20) params.set('limit', String(limit))
  const url = `/admin/ai/api/credit-requests${params.size ? `?${params}` : ''}`

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError('')
    getJSON<CreditRequestsListResponse>(url, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return
        setResult({ ...data, url })
        onPendingCountChange(data.pendingCount)
        if (data.page) setPage(data.page)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted)
          setLoadError(
            t(
              'ai_assist_admin_load_requests_error',
              'Failed to load credit requests. __error__',
              { error: errorMessage(t, err) }
            )
          )
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [url, revision, t, onPendingCountChange])

  const current = result?.url === url ? result : null
  const requests = current?.requests ?? []
  const pendingCount = current?.pendingCount ?? 0
  const locked = loading || busy || search.value.trim() !== query || !current || Boolean(loadError)

  async function decide(
    request: CreditRequestRow,
    action: 'approve' | 'decline',
    credits?: number
  ) {
    if (busy) return
    setBusy(true)
    setDecisionError(null)
    try {
      await postJSON(
        `/admin/ai/api/credit-requests/${encodeURIComponent(request.id)}/${action}`,
        { body: action === 'approve' ? { credits } : {} }
      )
      setApproving(null)
      setDeclining(null)
      onFlash(
        'success',
        action === 'approve'
          ? t('ai_assist_admin_request_approved', 'Approved __amount__ top-up credits for __user__.', {
              amount: formatCreditBalance(credits ?? 0, i18n.language),
              user: request.email || request.userId,
            })
          : t('ai_assist_admin_request_declined', 'Declined the credit request from __user__.', {
              user: request.email || request.userId,
            })
      )
      setRevision(n => n + 1)
      onDecided()
    } catch (error) {
      const message = errorMessage(t, error)
      if (isClosed(error)) {
        // Someone else already decided it: show that and reload the list
        setApproving(null)
        setDeclining(null)
        onFlash(
          'error',
          t('ai_assist_admin_request_already_decided', 'This request was already decided. The list has been refreshed.')
        )
        setRevision(n => n + 1)
        onDecided()
      } else {
        setDecisionError(message)
      }
    } finally {
      setBusy(false)
    }
  }

  const statusFilter = (
    <FilterHeader
      inline={compact}
      id="ai-credit-requests-status"
      title={t('ai_assist_admin_col_status', 'Status')}
      options={[
        { value: 'all', label: t('ai_assist_admin_all_statuses', 'All statuses') },
        ...STATUSES.map(value => ({
          value,
          label: statusLabel(t, value),
        })),
      ]}
      value={status}
      onChange={value => {
        setStatus(value as 'all' | CreditRequestStatus)
        setPage(1)
      }}
    />
  )

  return (
    <AdminSection
      title={
        <>
          {t('ai_assist_admin_credit_requests', 'Credit requests')}{' '}
          {pendingCount > 0 && (
            <OLBadge bg="warning" className="ms-1">
              {pendingCount}
            </OLBadge>
          )}
        </>
      }
    >
      <ListToolbar
        search={
          <ListSearch
            value={search.value}
            placeholder={t(
              'ai_assist_admin_search_requests_placeholder',
              'Search by email or user ID…'
            )}
            onChange={value => search.onChange(value)}
          />
        }
        actions={
          <OLButton
            variant="secondary"
            size="sm"
            leadingIcon="refresh"
            isLoading={loading}
            disabled={busy || loading}
            onClick={() => setRevision(n => n + 1)}
          >
            {t('ai_assist_admin_refresh', 'Refresh')}
          </OLButton>
        }
      />
      {loadError && (
        <Notification type="error" className="mb-3" content={loadError} />
      )}
      {compact && <div className="admin-panel-compact-filters">{statusFilter}</div>}
      <AdminTable
        loading={loading}
        label={t('ai_assist_admin_credit_requests', 'Credit requests')}
      >
        <thead>
          <tr>
            <th scope="col">{t('ai_assist_admin_col_user', 'User')}</th>
            <th scope="col" className="d-none d-md-table-cell">{t('ai_assist_admin_col_reason', 'Reason')}</th>
            <th scope="col" className="d-none d-lg-table-cell">{t('date')}</th>
            <th scope="col" className="d-none d-md-table-cell">{t('ai_assist_admin_col_current_usage', 'Current usage')}</th>
            {!compact && statusFilter}
            <th scope="col" className="admin-panel-cell-actions">
              {t('ai_assist_admin_col_actions', 'Actions')}
            </th>
          </tr>
        </thead>
        <tbody>
          {!current && !loadError && (
            <EmptyRow colSpan={6}>
              <OLSpinner />
            </EmptyRow>
          )}
          {current && requests.length === 0 && (
            <EmptyRow colSpan={6}>
              {query || status !== 'all'
                ? t('ai_assist_admin_no_matching_requests', 'No requests match these filters.')
                : t('ai_assist_admin_no_requests_yet', 'No credit requests yet.')}
            </EmptyRow>
          )}
          {requests.map(request => {
            const pending = request.status === 'pending'
            const statusBadge = (
              <AdminBadge variant={STATUS_VARIANTS[request.status]}>
                {statusLabel(t, request.status)}
              </AdminBadge>
            )
            const { usage } = request
            const date = (
              <time dateTime={request.createdAt}>
                {formatCycleDate(request.createdAt, i18n.language)}
              </time>
            )
            const usageSummary = t(
              'ai_assist_admin_usage_summary',
              '__used__ / __cap__ monthly, __wallet__ wallet',
              {
                used: formatCreditBalance(usage.used, i18n.language),
                cap: usage.allowance == null
                  ? t('unlimited', 'Unlimited')
                  : formatCreditBalance(usage.allowance + usage.bonus, i18n.language),
                wallet: formatCreditBalance(usage.topUpRemaining, i18n.language),
              }
            )
            return (
              <tr key={request.id}>
                <td className="admin-panel-mobile-identity admin-panel-cell-break">
                  <div className="admin-panel-primary">{request.name || request.email || request.userId}</div>
                  {request.name && (
                    <div className="admin-panel-secondary admin-panel-cell-break">{request.email || request.userId}</div>
                  )}
                  {compact && <div>{statusBadge}</div>}
                  <div className="admin-panel-secondary d-md-none admin-panel-cell-break">{request.reason}</div>
                  <div className="admin-panel-secondary d-md-none">{usageSummary}</div>
                  <div className="admin-panel-secondary d-lg-none">{date}</div>
                </td>
                <td className="d-none d-md-table-cell admin-panel-cell-break" style={{ whiteSpace: 'pre-wrap', maxWidth: '24rem' }}>
                  {request.reason}
                </td>
                <td className="d-none d-lg-table-cell admin-panel-cell-nowrap">
                  {date}
                </td>
                <td className="d-none d-md-table-cell admin-panel-cell-nowrap">
                  {usageSummary}
                </td>
                {!compact && <td>{statusBadge}</td>}
                <td className="admin-panel-cell-actions">
                  <RowActions>
                    {pending && (
                      <>
                        <ActionIcon
                          id={`ai-credit-request-approve-${request.id}`}
                          icon="check_circle"
                          label={t('ai_assist_admin_approve', 'Approve')}
                          disabled={locked}
                          onClick={() => {
                            setDecisionError(null)
                            setApproving(request)
                          }}
                        />
                        <ActionIcon
                          id={`ai-credit-request-decline-${request.id}`}
                          icon="cancel"
                          label={t('decline')}
                          disabled={locked}
                          onClick={() => {
                            setDecisionError(null)
                            setDeclining(request)
                          }}
                        />
                      </>
                    )}
                  </RowActions>
                </td>
              </tr>
            )
          })}
        </tbody>
      </AdminTable>
      {current && (
        <CreditTablePagination
          id="ai-credit-requests"
          page={page}
          total={current.total ?? requests.length}
          limit={limit}
          onPageChange={setPage}
          onLimitChange={value => {
            setLimit(value)
            setPage(1)
          }}
          disabled={loading || busy}
        />
      )}
      {approving && (
        <ApproveRequestModal
          request={approving}
          busy={busy}
          error={decisionError}
          onSubmit={credits => decide(approving, 'approve', credits)}
          onHide={() => {
            if (!busy) setApproving(null)
          }}
        />
      )}
      <ConfirmActionModal
        show={declining !== null}
        title={t('ai_assist_admin_decline_request', 'Decline credit request')}
        body={
          declining && (
            <p className="mb-0">
              {t(
                'ai_assist_admin_decline_request_confirm',
                'Decline the credit request from __user__?',
                { user: declining.email || declining.userId }
              )}
            </p>
          )
        }
        confirmLabel={t('decline')}
        variant="danger"
        busy={busy}
        error={decisionError}
        onConfirm={() => declining && decide(declining, 'decline')}
        onHide={() => {
          if (!busy) setDeclining(null)
        }}
      />
    </AdminSection>
  )
}
