import { adminErrorMessage } from './account/admin-user-error-message'
import { useTranslation } from 'react-i18next'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'
import { useEffect, useRef, useState } from 'react'
import {
  OLModal,
  OLModalHeader,
  OLModalTitle,
  OLModalBody,
  OLModalFooter,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import Notification from '@/shared/components/notification'
import MaterialIcon from '@/shared/components/material-icon'
import { postJSON } from '@/infrastructure/fetch-json'

export interface BatchRestoreUsersModalProps {
  show: boolean
  records: Array<{
    _id: string
    user?: { _id?: string; email?: string }
    deletedUserEmail?: string
  }>
  onHide: () => void
  onSuccess: (restoredCount: number, restoredProjectsCount: number) => void
}

export default function BatchRestoreUsersModal({
  show,
  records,
  onHide,
  onSuccess,
}: BatchRestoreUsersModalProps) {
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useActionNotice()
  const [remainingUserIds, setRemainingUserIds] = useState<string[] | null>(
    null
  )
  const completed = useRef({ accounts: 0, projects: 0 })
  useEffect(() => {
    if (show) {
      setRemainingUserIds(null)
      completed.current = { accounts: 0, projects: 0 }
      setError(null)
      setActionError(null)
    }
  }, [show, setActionError])

  async function handleRestore() {
    setIsLoading(true)
    setError(null)
    setActionError(null)
    try {
      const userIds =
        remainingUserIds || records.map(r => r.user?._id || r._id)
      const res = await postJSON<{
        success: boolean
        restoredCount: number
        restoredProjectsCount: number
        failed?: Array<{ userId: string; reason: string }>
        error?: string
      }>('/admin/users/api/users/batch-restore', {
        body: { userIds },
      })

      if (res.error) {
        setActionError(res.error)
      } else if (res.failed?.length) {
        completed.current.accounts += res.restoredCount ?? 0
        completed.current.projects += res.restoredProjectsCount ?? 0
        setRemainingUserIds(res.failed.map(item => item.userId))
        setError(
          t(
            'admin_batch_restore_partial_error',
            'Some accounts or projects still need recovery: __failures__. Retry to resume incomplete restorations.',
            {
              failures: res.failed
                .map(item => `${item.userId}: ${adminErrorMessage(t, item.reason, t('admin_restore_account_failed', 'Failed to restore account'))}`)
                .join('; '),
            }
          )
        )
      } else {
        onSuccess(
          completed.current.accounts + (res.restoredCount ?? 0),
          completed.current.projects + (res.restoredProjectsCount ?? 0)
        )
        onHide()
      }
    } catch (err: any) {
      setActionError(
        err?.message ||
          t(
            'admin_batch_restore_failed',
            'Failed to restore selected accounts'
          )
      )
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <OLModal show={show} onHide={onHide}>
      <OLModalHeader closeButton>
        <OLModalTitle className="d-flex align-items-center gap-2">
          <MaterialIcon type="restore_from_trash" />
          {records.length === 1
            ? t('admin_batch_restore_title_one', 'Restore 1 User Account')
            : t(
                'admin_batch_restore_title_other',
                'Restore __count__ User Accounts',
                { count: records.length }
              )}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {actionError ? (
          <Notification type="error" content={actionError} className="mb-3" />
        ) : null}
        {error ? (
          <Notification type="error" content={error} className="mb-3" />
        ) : null}
        <p>
          {records.length === 1
            ? t(
                'admin_batch_restore_confirm_one',
                'Are you sure you want to restore the following 1 deleted user account?'
              )
            : t(
                'admin_batch_restore_confirm_other',
                'Are you sure you want to restore the following __count__ deleted user accounts?',
                { count: records.length }
              )}
        </p>
        <div
          className="border rounded p-2 mb-3 bg-light"
          style={{ maxHeight: '160px', overflowY: 'auto' }}
        >
          <ul className="mb-0 ps-3 small text-break">
            {records.map(r => (
              <li key={r._id}>
                {r.deletedUserEmail || r.user?.email || r._id}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-muted small">
          {t(
            'admin_batch_restore_help',
            'Restoring these accounts will un-archive their user records, restore associated email addresses, and unarchive their previously owned projects.'
          )}
        </p>
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide} disabled={isLoading}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant="primary"
          onClick={handleRestore}
          disabled={isLoading}
        >
          {isLoading
            ? t('admin_restoring', 'Restoring...')
            : records.length === 1
              ? t('admin_batch_restore_button_one', 'Restore 1 Account')
              : t(
                  'admin_batch_restore_button_other',
                  'Restore __count__ Accounts',
                  { count: records.length }
                )}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
