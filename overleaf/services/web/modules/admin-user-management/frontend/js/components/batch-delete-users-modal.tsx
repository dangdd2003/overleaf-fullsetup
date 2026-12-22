import { useTranslation } from 'react-i18next'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'
import { useState } from 'react'
import {
  OLModal,
  OLModalHeader,
  OLModalTitle,
  OLModalBody,
  OLModalFooter,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import Notification from '@/shared/components/notification'
import MaterialIcon from '@/shared/components/material-icon'
import { postJSON } from '@/infrastructure/fetch-json'
import OwnerPicker, { type SearchedUser } from './list/owner-picker'

export interface BatchDeleteUsersModalProps {
  show: boolean
  users: Array<{ _id: string; email: string }>
  retentionDays?: number
  onHide: () => void
  onSuccess: (deletedCount: number) => void
}

export default function BatchDeleteUsersModal({
  show,
  users,
  retentionDays = 90,
  onHide,
  onSuccess,
}: BatchDeleteUsersModalProps) {
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useActionNotice()
  const [sendEmail, setSendEmail] = useState(false)
  const [owner, setOwner] = useState<SearchedUser | null>(null)

  async function handleDelete() {
    setIsLoading(true)
    setError(null)
    try {
      const userIds = users.map(u => u._id)
      const res = await postJSON<{
        success: boolean
        deletedCount: number
        failed?: Array<{ userId: string; reason: string }>
        error?: string
      }>('/admin/users/api/users/batch-delete', {
        body: {
          userIds,
          sendEmail,
          ...(owner ? { toUserId: owner._id } : {}),
        },
      })

      if (res.error) {
        setError(res.error)
      } else {
        onSuccess(res.deletedCount ?? 0)
        onHide()
      }
    } catch (err: any) {
      setError(
        err?.message ||
          t('admin_batch_delete_failed', 'Failed to delete selected accounts')
      )
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <OLModal show={show} onHide={onHide}>
      <OLModalHeader className="bg-danger text-white" closeVariant="white">
        <OLModalTitle className="text-white d-flex align-items-center gap-2">
          <MaterialIcon type="warning" />
          {users.length === 1
            ? t('admin_batch_delete_title_one', 'Delete 1 User Account')
            : t(
                'admin_batch_delete_title_other',
                'Delete __count__ User Accounts',
                { count: users.length }
              )}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {error ? (
          <Notification type="error" content={error} className="mb-3" />
        ) : null}
        <p>
          {users.length === 1
            ? t(
                'admin_batch_delete_confirm_one',
                'Are you sure you want to delete the following 1 user account?'
              )
            : t(
                'admin_batch_delete_confirm_other',
                'Are you sure you want to delete the following __count__ user accounts?',
                { count: users.length }
              )}
        </p>
        <div
          className="border rounded p-2 mb-3 bg-light"
          style={{ maxHeight: '160px', overflowY: 'auto' }}
        >
          <ul className="mb-0 ps-3 small text-break">
            {users.map(u => (
              <li key={u._id}>{u.email}</li>
            ))}
          </ul>
        </div>
        <p className="text-muted small">
          {t(
            'admin_batch_delete_retention_help',
            'These accounts will be soft-deleted and retained for __days__ days, during which they can be restored. Any owned projects will also be archived.',
            { days: retentionDays }
          )}
        </p>
        <div className="mb-3">
          <OLFormCheckbox
            id="batch-delete-send-email"
            type="checkbox"
            label={t(
              'admin_batch_delete_send_email',
              'Email the users about the deletion'
            )}
            checked={sendEmail}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              setSendEmail(e.target.checked)
            }
          />
        </div>
        <div className="mb-2">
          <OLFormLabel>
            {t(
              'admin_batch_delete_transfer_label',
              'Transfer their projects to (optional)'
            )}
          </OLFormLabel>
          <OwnerPicker
            excludeUserIds={users.map(u => u._id)}
            selected={owner}
            onSelect={setOwner}
          />
          <small className="text-muted d-block mt-1">
            {t(
              'admin_batch_delete_transfer_help',
              'If a user is selected, the projects owned by these accounts are transferred to them instead of being archived.'
            )}
          </small>
        </div>
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide} disabled={isLoading}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton variant="danger" onClick={handleDelete} disabled={isLoading}>
          {isLoading
            ? t('admin_deleting', 'Deleting...')
            : users.length === 1
              ? t('admin_batch_delete_button_one', 'Delete 1 Account')
              : t(
                  'admin_batch_delete_button_other',
                  'Delete __count__ Accounts',
                  { count: users.length }
                )}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
