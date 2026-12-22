import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import OLCard from '@/shared/components/ol/ol-card'
import OLButton from '@/shared/components/ol/ol-button'
import OLBadge from '@/shared/components/ol/ol-badge'
import {
  OLModal,
  OLModalHeader,
  OLModalTitle,
  OLModalBody,
  OLModalFooter,
} from '@/shared/components/ol/ol-modal'
import { postJSON } from '@/infrastructure/fetch-json'
import { adminErrorMessage } from './admin-user-error-message'

export interface AdminUserAccountStatusCardProps {
  userId: string
  userEmail: string
  suspended: boolean
  isSelf: boolean
  onSuspendedChange: (suspended: boolean) => void
  onError: (err: string) => void
  onSuccess: (msg: string) => void
}

export default function AdminUserAccountStatusCard({
  userId,
  userEmail,
  suspended,
  isSelf,
  onSuspendedChange,
  onError,
  onSuccess,
}: AdminUserAccountStatusCardProps) {
  const { t } = useTranslation()
  const [showModal, setShowModal] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  const nextSuspended = !suspended

  async function handleConfirm() {
    setIsSaving(true)
    try {
      const res = await postJSON<{ success: boolean; suspended: boolean }>(
        `/admin/users/api/users/${userId}/suspend`,
        { body: { suspended: nextSuspended } }
      )
      onSuspendedChange(res.suspended)
      onSuccess(
        res.suspended
          ? t('admin_account_suspended_success', 'Account suspended.')
          : t('admin_account_enabled_success', 'Account enabled.')
      )
      setShowModal(false)
    } catch (err: any) {
      onError(
        adminErrorMessage(
          t,
          err,
          t('admin_account_status_failed', 'Failed to update account status')
        )
      )
      setShowModal(false)
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <>
      <OLCard className="mb-4">
        <div className="card-header bg-transparent py-3 px-3">
          <h2 className="h4 mb-0">
            {t('admin_account_status', 'Account Status')}
          </h2>
        </div>
        <div className="card-body">
          <div className="d-flex align-items-center gap-2 mb-2">
            {suspended ? (
              <OLBadge bg="danger">
                {t('admin_status_suspended', 'Suspended')}
              </OLBadge>
            ) : (
              <OLBadge bg="success">
                {t('admin_status_active', 'Active')}
              </OLBadge>
            )}
          </div>
          <p className="small text-muted mb-3">
            {suspended
              ? t(
                  'admin_account_suspended_help',
                  'This account is suspended and cannot sign in.'
                )
              : t(
                  'admin_account_active_help',
                  'Suspending an account blocks it from signing in.'
                )}
          </p>
          {isSelf ? (
            <p className="small text-muted mb-3">
              {t(
                'admin_cannot_suspend_self',
                'You cannot suspend your own account.'
              )}
            </p>
          ) : null}
          <OLButton
            variant={suspended ? 'secondary' : 'danger'}
            className="w-100"
            disabled={isSelf}
            onClick={() => setShowModal(true)}
          >
            {suspended
              ? t('admin_enable_account', 'Enable Account')
              : t('admin_suspend_account', 'Suspend Account')}
          </OLButton>
        </div>
      </OLCard>

      <OLModal show={showModal} onHide={() => setShowModal(false)}>
        <OLModalHeader>
          <OLModalTitle>
            {nextSuspended
              ? t('admin_suspend_account', 'Suspend Account')
              : t('admin_enable_account', 'Enable Account')}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <p className="mb-0">
            {nextSuspended
              ? t(
                  'admin_suspend_user_confirm',
                  'Are you sure you want to suspend the account for __email__?',
                  { email: userEmail }
                )
              : t(
                  'admin_enable_user_confirm',
                  'Are you sure you want to enable the account for __email__?',
                  { email: userEmail }
                )}
          </p>
        </OLModalBody>
        <OLModalFooter>
          <OLButton
            variant="secondary"
            onClick={() => setShowModal(false)}
            disabled={isSaving}
          >
            {t('cancel', 'Cancel')}
          </OLButton>
          <OLButton
            variant={nextSuspended ? 'danger' : 'primary'}
            onClick={handleConfirm}
            isLoading={isSaving}
            loadingLabel={
              nextSuspended
                ? t('admin_suspending', 'Suspending...')
                : t('admin_enabling', 'Enabling...')
            }
          >
            {nextSuspended
              ? t('admin_suspend_account', 'Suspend Account')
              : t('admin_enable_account', 'Enable Account')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
    </>
  )
}
