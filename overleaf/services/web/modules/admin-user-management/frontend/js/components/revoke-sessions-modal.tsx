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
import { postJSON } from '@/infrastructure/fetch-json'

export interface RevokeSessionsModalProps {
  show: boolean
  onHide: () => void
  userId: string
  userEmail: string
  isSelf: boolean
  onSuccess: (revokedCount: number) => void
}

export default function RevokeSessionsModal({
  show,
  onHide,
  userId,
  userEmail,
  isSelf,
  onSuccess,
}: RevokeSessionsModalProps) {
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useActionNotice()

  async function handleRevoke() {
    setIsLoading(true)
    setError(null)
    try {
      const response = await postJSON<{
        success: boolean
        revokedCount: number
        error?: string
      }>(`/admin/users/api/users/${userId}/sessions/revoke`, { body: {} })

      if (response.error) {
        setError(response.error)
      } else {
        onSuccess(response.revokedCount ?? 0)
        onHide()
      }
    } catch (err: any) {
      setError(
        err?.message ||
          t('admin_revoke_sessions_failed', 'Failed to revoke user sessions')
      )
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <OLModal show={show} onHide={onHide}>
      <OLModalHeader closeButton>
        <OLModalTitle>
          {t('admin_revoke_active_sessions', 'Revoke Active Sessions')}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {error ? (
          <Notification type="error" content={error} className="mb-3" />
        ) : null}
        <p>
          {t(
            'admin_revoke_sessions_confirm',
            'Are you sure you want to revoke all active sessions for __email__?',
            { email: userEmail }
          )}
        </p>
        {isSelf ? (
          <div className="alert alert-info">
            <strong>{t('admin_note_label', 'Note:')}</strong>{' '}
            {t(
              'admin_revoke_self_sessions_note',
              'This will terminate active sessions across all other browsers and devices. Your current session will remain active.'
            )}
          </div>
        ) : (
          <div className="alert alert-warning">
            <strong>{t('admin_warning_label', 'Warning:')}</strong>{' '}
            {t(
              'admin_revoke_other_sessions_warning',
              'This will immediately log the user out and terminate all active browser sessions across all devices.'
            )}
          </div>
        )}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide} disabled={isLoading}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant="danger"
          onClick={handleRevoke}
          isLoading={isLoading}
          loadingLabel={t('admin_revoking', 'Revoking...')}
        >
          {t('admin_revoke_all_sessions', 'Revoke All Sessions')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
