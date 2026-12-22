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
import Notification from '@/shared/components/notification'
import MaterialIcon from '@/shared/components/material-icon'
import { postJSON } from '@/infrastructure/fetch-json'

export interface BatchRevokeSessionsModalProps {
  show: boolean
  users: Array<{ _id: string; email: string }>
  onHide: () => void
  onSuccess: (revokedCount: number) => void
}

export default function BatchRevokeSessionsModal({
  show,
  users,
  onHide,
  onSuccess,
}: BatchRevokeSessionsModalProps) {
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useActionNotice()

  async function handleRevoke() {
    setIsLoading(true)
    setError(null)
    try {
      const userIds = users.map(u => u._id)
      const res = await postJSON<{
        success: boolean
        totalRevoked: number
        failed?: Array<{ userId: string; reason: string }>
        error?: string
      }>('/admin/users/api/users/batch-revoke-sessions', {
        body: { userIds },
      })

      if (res.error) {
        setError(res.error)
      } else {
        onSuccess(res.totalRevoked ?? 0)
        onHide()
      }
    } catch (err: any) {
      setError(
        err?.message ||
          t('admin_batch_revoke_failed', 'Failed to revoke sessions')
      )
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <OLModal show={show} onHide={onHide}>
      <OLModalHeader closeButton>
        <OLModalTitle className="d-flex align-items-center gap-2">
          <MaterialIcon type="logout" />
          {users.length === 1
            ? t(
                'admin_batch_revoke_title_one',
                'Revoke Active Sessions (1 User)'
              )
            : t(
                'admin_batch_revoke_title_other',
                'Revoke Active Sessions (__count__ Users)',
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
                'admin_batch_revoke_confirm_one',
                'Are you sure you want to terminate all active browser sessions for the following 1 user?'
              )
            : t(
                'admin_batch_revoke_confirm_other',
                'Are you sure you want to terminate all active browser sessions for the following __count__ users?',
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
            'admin_batch_revoke_help',
            'These users will be immediately logged out of all connected browsers, active tabs, and mobile devices. They will need to sign in again with their credentials.'
          )}
        </p>
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide} disabled={isLoading}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton variant="danger" onClick={handleRevoke} disabled={isLoading}>
          {isLoading
            ? t('admin_revoking', 'Revoking...')
            : users.length === 1
              ? t(
                  'admin_batch_revoke_button_one',
                  'Revoke Sessions for 1 User'
                )
              : t(
                  'admin_batch_revoke_button_other',
                  'Revoke Sessions for __count__ Users',
                  { count: users.length }
                )}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
