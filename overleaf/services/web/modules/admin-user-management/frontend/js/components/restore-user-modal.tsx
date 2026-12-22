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
import { adminErrorMessage } from './account/admin-user-error-message'

interface RestoreUserModalProps {
  show: boolean
  user: {
    _id: string
    email?: string
    user?: {
      _id?: string
      email?: string
      first_name?: string
      last_name?: string
    }
  } | null
  onHide: () => void
  onSuccess: (restoredProjectCount: number) => void
}

export default function RestoreUserModal({
  show,
  user,
  onHide,
  onSuccess,
}: RestoreUserModalProps) {
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useActionNotice()

  if (!user) return null

  const targetUserId = user.user?._id || user._id
  const targetEmail =
    user.user?.email || user.email || t('admin_this_user', 'this user')

  async function handleRestore() {
    setIsLoading(true)
    setError(null)
    setActionError(null)
    try {
      const response = await postJSON<{
        success: boolean
        restoredProjectCount: number
        failedProjectIds?: string[]
        error?: string
      }>(`/admin/users/api/users/${targetUserId}/restore`, { body: {} })

      if (response.error) {
        setActionError(response.error)
      } else if (response.failedProjectIds?.length) {
        setError(
          t(
            'admin_restore_partial_error',
            'Account restored; these projects still need recovery: __projects__. Retry Restore Account to resume.',
            { projects: response.failedProjectIds.join(', ') }
          )
        )
      } else {
        onSuccess(response.restoredProjectCount || 0)
        onHide()
      }
    } catch (err: any) {
      setActionError(
        adminErrorMessage(
          t,
          err,
          t('admin_restore_account_failed', 'Failed to restore account')
        )
      )
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <OLModal show={show} onHide={onHide}>
      <OLModalHeader closeButton>
        <OLModalTitle>
          {t('admin_restore_account_and_projects', 'Restore Account & Projects')}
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
          {t(
            'admin_restore_user_confirm',
            'Are you sure you want to restore the account for __email__?',
            { email: targetEmail }
          )}
        </p>
        <p className="text-muted small">
          {t(
            'admin_restore_user_help',
            'This will reactivate their account and restore all projects associated with their original account deletion.'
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
          isLoading={isLoading}
          loadingLabel={t('admin_restoring', 'Restoring...')}
        >
          {t('admin_restore_account', 'Restore Account')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
