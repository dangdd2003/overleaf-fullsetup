import { bucketLabel, entryTypeLabel } from '../../../../../ai-assist/frontend/js/features/ai-assist/components/admin/credit-labels'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FetchError, getJSON, postJSON } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import ConfirmActionModal from '../../../../../ai-assist/frontend/js/features/ai-assist/components/admin/confirm-action-modal'
import DeductCreditsModal from '../../../../../ai-assist/frontend/js/features/ai-assist/components/admin/deduct-credits-modal'
import GrantCreditsModal from '../../../../../ai-assist/frontend/js/features/ai-assist/components/admin/grant-credits-modal'
import MonthlyAllowanceModal from '../../../../../ai-assist/frontend/js/features/ai-assist/components/admin/monthly-allowance-modal'
import {
  AdminSection,
  AdminTable,
  EmptyRow,
} from '@/shared/components/admin-panel'
import {
  formatCreditAmount,
  formatCreditBalance,
  shownCredits,
} from '@/shared/utils/format-credit-balance'
import type {
  UserCreditHistoryResponse,
  UserCreditRow,
} from '../../../../../ai-assist/frontend/js/features/ai-assist/components/admin/types'

// Balance from AiAssistCredits.getCredits (served as { balance }).
type AiBalance = {
  // null: no monthly limit, the default
  allowance?: number | null
  customAllowance?: number | null
  bonus?: number
  used?: number
  monthlyRemaining?: number
  topUpRemaining?: number
  remaining?: number
  topUpNextExpiry?: string | null
  topUpLotsCount?: number
  cycleStart?: string
  cycleEnd?: string
}

type AiHistoryEntry = UserCreditHistoryResponse['entries'][number]

type Modal = 'grant' | 'deduct' | 'reset' | 'allowance' | null

export default function AdminUserAiTab({
  userId,
  userEmail,
  isSelf,
}: {
  userId: string
  userEmail: string
  isSelf: boolean
}) {
  const { t, i18n } = useTranslation()
  const base = `/admin/users/api/users/${encodeURIComponent(userId)}/ai`
  const [balance, setBalance] = useState<AiBalance | null>(null)
  const [history, setHistory] = useState<AiHistoryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [modal, setModal] = useState<Modal>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setLoading(true)
    setLoadError(null)
    Promise.all([
      getJSON<{ balance: AiBalance }>(base, { signal }),
      getJSON<UserCreditHistoryResponse>(`${base}/history?limit=20`, { signal }),
    ])
      .then(([ai, hist]) => {
        if (signal.aborted) return
        setBalance(ai.balance)
        setHistory(hist.entries)
      })
      .catch(() => {
        if (!signal.aborted) setLoadError(t('admin_ai_load_failed', 'Failed to load AI credits.'))
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [base, t, refreshKey])

  // The modals are shared with the AI admin page and expect a credit row.
  const row: UserCreditRow = {
    userId,
    email: userEmail,
    name: '',
    allowance: balance?.allowance ?? null,
    customAllowance: balance?.customAllowance ?? null,
    bonus: balance?.bonus ?? 0,
    used: balance?.used ?? 0,
    monthlyRemaining: balance?.monthlyRemaining ?? 0,
    topUpRemaining: balance?.topUpRemaining ?? 0,
    topUpNextExpiry: balance?.topUpNextExpiry ?? null,
    topUpLotsCount: balance?.topUpLotsCount ?? 0,
    remaining: balance?.remaining ?? 0,
    cycleStart: balance?.cycleStart ?? '',
    cycleEnd: balance?.cycleEnd ?? '',
  }

  const adjust = useCallback(async (payload: Record<string, unknown>) => {
    setBusy(true)
    setActionError(null)
    try {
      await postJSON(`${base}/adjust`, { body: payload })
      setModal(null)
      setNotice(t('admin_ai_adjust_success', 'AI credits updated.'))
      setRefreshKey(k => k + 1)
    } catch (err: any) {
      const isFetchError = err instanceof FetchError
      setActionError(
        isFetchError && err.data?.error === 'cannot_change_own_account'
          ? t('admin_ai_cannot_change_own', 'You cannot change AI credits on your own account.')
          : isFetchError && err.response?.status === 400
            ? t('admin_ai_adjust_invalid', 'Check the amount and try again.')
            : err?.message || t('admin_ai_adjust_failed', 'Failed to update AI credits.')
      )
    } finally {
      setBusy(false)
    }
  }, [base, t])

  const locale = i18n.language
  const shown = shownCredits(row)
  const date = (v: string | null | undefined) =>
    v ? new Date(v).toLocaleString(locale) : '-'

  return (
    <div>
      {notice && (
        <Notification type="success" content={notice} className="mb-3" />
      )}
      {loadError && <Notification type="error" content={loadError} className="mb-3" />}
      {isSelf && (
        <Notification
          type="info"
          content={t(
            'admin_ai_self_disabled',
            'You cannot grant, deduct or reset AI credits on your own account.'
          )}
          className="mb-3"
        />
      )}
      {loading ? (
        <div className="text-center py-3">
          <OLSpinner />
        </div>
      ) : (
        <>
          <AdminSection
            id="admin-user-ai-balance-title"
            title={t('admin_ai_balance', 'AI credits')}
            actions={
              <>
                <OLButton
                  variant="secondary"
                  size="sm"
                  disabled={isSelf}
                  onClick={() => setModal('allowance')}
                >
                  {t('ai_assist_monthly_allowance', 'Monthly allowance')}
                </OLButton>
                <OLButton
                  variant="secondary"
                  size="sm"
                  disabled={isSelf}
                  onClick={() => setModal('grant')}
                >
                  {t('ai_assist_admin_grant_credits', 'Grant credits')}
                </OLButton>
                <OLButton
                  variant="secondary"
                  size="sm"
                  disabled={isSelf}
                  onClick={() => setModal('deduct')}
                >
                  {t('ai_assist_admin_deduct_credits', 'Deduct credits')}
                </OLButton>
                <OLButton
                  variant="danger"
                  size="sm"
                  disabled={isSelf}
                  onClick={() => setModal('reset')}
                >
                  {t('admin_ai_reset_credits', 'Reset credits')}
                </OLButton>
              </>
            }
          >
            <dl className="row mb-0 small">
              <dt className="col-sm-4 admin-panel-muted">
                {t('ai_assist_monthly_allowance', 'Monthly allowance')}
              </dt>
              <dd className="col-sm-8">
                {row.allowance == null
                  ? t('unlimited')
                  : row.allowance}
                {row.allowance != null && balance?.customAllowance != null && (
                  <span className="text-muted">
                    {' '}({t('admin_ai_allowance_custom', 'custom')})
                  </span>
                )}
              </dd>
              <dt className="col-sm-4 admin-panel-muted">
                {t('admin_ai_monthly_used_cap', 'Monthly used / cap:')}
              </dt>
              <dd className="col-sm-8">
                {row.allowance == null
                  ? formatCreditBalance(shown.used, locale)
                  : `${formatCreditBalance(shown.used, locale)} / ${formatCreditBalance(shown.limit, locale)}`}
              </dd>
              <dt className="col-sm-4 admin-panel-muted">
                {t('ai_assist_admin_topup_wallet', 'Top-up wallet')}
              </dt>
              <dd className="col-sm-8">
                {formatCreditBalance(shown.topUpRemaining, locale)}
              </dd>
              <dt className="col-sm-4 admin-panel-muted">
                {t('ai_assist_admin_total_remaining', 'Total remaining')}
              </dt>
              <dd className="col-sm-8 mb-0">
                {formatCreditBalance(shown.remaining, locale)}
              </dd>
            </dl>
          </AdminSection>

          <AdminSection
            id="admin-user-ai-history-title"
            title={t('ai_assist_admin_credit_history', 'Credit history')}
          >
            <AdminTable>
              <thead>
                <tr>
                  <th scope="col">{t('admin_ai_col_date', 'Date')}</th>
                  <th scope="col">{t('admin_ai_col_type', 'Type')}</th>
                  <th scope="col" className="d-none d-md-table-cell">{t('admin_ai_col_bucket', 'Bucket')}</th>
                  <th scope="col">{t('admin_ai_col_amount', 'Amount')}</th>
                  <th scope="col" className="d-none d-md-table-cell">{t('admin_ai_col_note', 'Note')}</th>
                </tr>
              </thead>
              <tbody>
                {history.length === 0 ? (
                  <EmptyRow colSpan={5}>
                    {t('admin_ai_no_history', 'No credit history.')}
                  </EmptyRow>
                ) : (
                  history.map(entry => (
                    <tr key={entry.id}>
                      <td className="small">{date(entry.createdAt)}</td>
                      <td>{entryTypeLabel(entry.type, t)}
                        <div className="d-md-none small admin-panel-cell-break">
                          <div>{t('admin_ai_col_bucket', 'Bucket')}: {bucketLabel(entry.bucket, t)}</div>
                          <div>{t('admin_ai_col_note', 'Note')}: {entry.note}</div>
                        </div>
                      </td>
                      <td className="d-none d-md-table-cell">{bucketLabel(entry.bucket, t)}</td>
                      <td>{formatCreditAmount(entry.amount, locale)}</td>
                      <td className="admin-panel-cell-break d-none d-md-table-cell">{entry.note}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </AdminTable>
          </AdminSection>
        </>
      )}

      {modal === 'allowance' && (
        <MonthlyAllowanceModal
          user={row}
          busy={busy}
          error={actionError}
          onHide={() => setModal(null)}
          onSubmit={({ amount }) => adjust({ action: 'allowance', amount })}
        />
      )}
      {modal === 'grant' && (
        <GrantCreditsModal
          users={[row]}
          busy={busy}
          error={actionError}
          onHide={() => setModal(null)}
          onSubmit={({ amount, bucket, note }) =>
            adjust({ action: 'grant', amount, bucket, note })
          }
        />
      )}
      {modal === 'deduct' && (
        <DeductCreditsModal
          users={[row]}
          busy={busy}
          error={actionError}
          onHide={() => setModal(null)}
          onSubmit={({ amount, bucket, note }) =>
            adjust({ action: 'deduct', amount, bucket, note })
          }
        />
      )}
      <ConfirmActionModal
        show={modal === 'reset'}
        title={t('admin_ai_reset_credits', 'Reset credits')}
        body={
          <p>
            {t(
              'admin_ai_reset_confirm',
              'Reset the AI credit balance for __email__? Top-up lots and current cycle bonuses will be cleared.',
              { email: userEmail }
            )}
          </p>
        }
        confirmLabel={t('admin_ai_reset_credits', 'Reset credits')}
        busy={busy}
        error={actionError}
        onConfirm={() => adjust({ action: 'reset' })}
        onHide={() => setModal(null)}
      />
    </div>
  )
}
