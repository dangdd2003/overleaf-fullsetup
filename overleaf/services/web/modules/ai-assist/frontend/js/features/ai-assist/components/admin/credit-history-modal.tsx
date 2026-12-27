import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { bucketLabel, entryTypeLabel } from './credit-labels'
import { getJSON } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import {
  AdminBadge,
  AdminTable,
} from '@/shared/components/admin-panel'
import { formatCreditAmount } from '@/shared/utils/format-credit-balance'
import {
  formatCycleDate,
  type UserCreditHistoryResponse,
  type UserCreditRow,
} from './types'

type CreditHistoryModalProps = {
  user: UserCreditRow | null
  onHide(): void
}

export default function CreditHistoryModal({
  user,
  onHide,
}: CreditHistoryModalProps) {
  const { t, i18n } = useTranslation()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<UserCreditHistoryResponse | null>(null)

  useEffect(() => {
    if (!user) {
      setData(null)
      setError(null)
      return
    }
    let active = true
    setLoading(true)
    setError(null)
    getJSON<UserCreditHistoryResponse>(
      `/admin/ai/api/credits/${user.userId}/history`
    )
      .then((res) => {
        if (active) setData(res)
      })
      .catch((err: any) => {
        if (active)
          setError(
            err?.message ||
              t(
                'ai_assist_admin_load_history_error',
                'Failed to load credit history.'
              )
          )
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [user, t])

  return (
    <OLModal show={user !== null} onHide={onHide} size="lg">
      <OLModalHeader>
        <OLModalTitle style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {user
            ? t(
                'ai_assist_admin_credit_history_for',
                'Credit history — __user__',
                { user: user.email || user.userId }
              )
            : t('ai_assist_admin_credit_history', 'Credit history')}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {loading ? (
          <div className="text-center py-4">
            <OLSpinner />
          </div>
        ) : error ? (
          <Notification type="error" content={error} />
        ) : data ? (
          <div className="d-flex flex-column gap-3">
            <div>
              <h3 className="h6 mb-2">
                {t('ai_assist_admin_active_topup_lots', 'Active Top-Up Lots')}
              </h3>
              {data.lots.length === 0 ? (
                <p className="text-muted small mb-0">
                  {t(
                    'ai_assist_admin_no_active_topup_lots',
                    'No active top-up lots.'
                  )}
                </p>
              ) : (
                <AdminTable label={t('ai_assist_admin_active_topup_lots', 'Active Top-Up Lots')}>
                  <thead className="admin-panel-sticky-head">
                    <tr>
                      <th>{t('ai_assist_admin_col_lot', 'Lot')}</th>
                      <th className="d-none d-md-table-cell">{t('ai_assist_admin_col_source', 'Source')}</th>
                      <th>
                        {t(
                          'ai_assist_admin_col_remaining_initial',
                          'Remaining / Initial'
                        )}
                      </th>
                      <th className="d-none d-md-table-cell">{t('ai_assist_admin_col_expires', 'Expires')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.lots.map((lot) => (
                      <tr key={lot.lotId}>
                        <td className="admin-panel-cell-break">
                          <code>{lot.lotId}</code>
                          <div className="admin-panel-secondary d-md-none">{entryTypeLabel(lot.source, t)}</div>
                          <div className="admin-panel-secondary d-md-none">{t('ai_assist_admin_col_expires', 'Expires')}: {lot.expiresAt ? formatCycleDate(lot.expiresAt, i18n.language) : t('ai_assist_admin_never', 'Never')}</div>
                        </td>
                        <td className="d-none d-md-table-cell">{entryTypeLabel(lot.source, t)}</td>
                        <td>
                          {formatCreditAmount(lot.remaining, i18n.language)} / {formatCreditAmount(lot.initial, i18n.language)}
                        </td>
                        <td className="d-none d-md-table-cell">
                          {lot.expiresAt
                            ? formatCycleDate(lot.expiresAt, i18n.language)
                            : t('ai_assist_admin_never', 'Never')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </AdminTable>
              )}
            </div>

            <div>
              <h3 className="h6 mb-2">
                {t(
                  'ai_assist_admin_recent_ledger_entries',
                  'Recent Ledger Entries'
                )}
              </h3>
              {data.entries.length === 0 ? (
                <p className="text-muted small mb-0">
                  {t(
                    'ai_assist_admin_no_ledger_entries',
                    'No ledger entries yet.'
                  )}
                </p>
              ) : (
                <AdminTable label={t('ai_assist_admin_recent_ledger_entries', 'Recent Ledger Entries')}>
                  <thead className="admin-panel-sticky-head">
                    <tr>
                      <th>{t('ai_assist_admin_col_when', 'When')}</th>
                      <th>{t('ai_assist_admin_col_type', 'Type')}</th>
                      <th className="d-none d-md-table-cell">{t('ai_assist_admin_col_bucket', 'Bucket')}</th>
                      <th>{t('ai_assist_admin_col_amount', 'Amount')}</th>
                      <th className="d-none d-md-table-cell">{t('ai_assist_admin_col_details', 'Details')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.entries.map((entry) => (
                      <tr key={entry.id}>
                        <td className="small">
                          {formatCycleDate(entry.createdAt, i18n.language)}
                        </td>
                        <td>
                          <AdminBadge>{entryTypeLabel(entry.type, t)}</AdminBadge>
                          <div className="admin-panel-secondary d-md-none">{bucketLabel(entry.bucket, t)}</div>
                          <div className="admin-panel-secondary d-md-none admin-panel-cell-break">{[entry.feature, entry.model, entry.note].filter(Boolean).join(' · ')}</div>
                        </td>
                        <td className="small d-none d-md-table-cell">{bucketLabel(entry.bucket, t)}</td>
                        <td
                          className={
                            entry.amount >= 0
                              ? 'text-success fw-semibold'
                              : 'text-danger fw-semibold'
                          }
                        >
                          {entry.amount >= 0 && '+'}
                          {formatCreditAmount(entry.amount, i18n.language)}
                        </td>
                        <td className="small text-muted d-none d-md-table-cell admin-panel-cell-break">
                          {[entry.feature, entry.model, entry.note]
                            .filter(Boolean)
                            .join(' · ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </AdminTable>
              )}
            </div>
          </div>
        ) : null}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide}>
          {t('close', 'Close')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
