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

export interface BatchPurgeUsersModalProps {
  show: boolean
  records: Array<{
    _id: string
    user?: { _id?: string; email?: string }
    deletedUserEmail?: string
  }>
  onHide: () => void
  onSuccess: (purgedCount: number) => void
}

export default function BatchPurgeUsersModal({
  show,
  records,
  onHide,
  onSuccess,
}: BatchPurgeUsersModalProps) {
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useActionNotice()

  async function handlePurge() {
    setIsLoading(true)
    setError(null)
    try {
      const recordIds = records.map(r => r._id)
      const res = await postJSON<{
        success: boolean
        purgedCount: number
        failed?: Array<{ recordId: string; reason: string }>
        error?: string
      }>('/admin/users/api/deleted-users/batch-purge', {
        body: { recordIds },
      })

      if (res.error) {
        setError(res.error)
      } else {
        onSuccess(res.purgedCount ?? 0)
        onHide()
      }
    } catch (err: any) {
      setError(
        err?.message ||
          t(
            'admin_batch_purge_failed',
            'Failed to permanently purge selected accounts'
          )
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
          {records.length === 1
            ? t('admin_batch_purge_title_one', 'Permanently Purge 1 Account')
            : t(
                'admin_batch_purge_title_other',
                'Permanently Purge __count__ Accounts',
                { count: records.length }
              )}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {error ? (
          <Notification type="error" content={error} className="mb-3" />
        ) : null}
        <div className="alert alert-danger py-2">
          <strong>
            {t(
              'admin_batch_purge_warning_title',
              'Warning: This action is irreversible!'
            )}
          </strong>{' '}
          {t(
            'admin_batch_purge_warning_body',
            'All associated metadata and backup archives will be permanently wiped from the database.'
          )}
        </div>
        <p>
          {records.length === 1
            ? t(
                'admin_batch_purge_confirm_one',
                'Are you sure you want to purge the following 1 deleted user record?'
              )
            : t(
                'admin_batch_purge_confirm_other',
                'Are you sure you want to purge the following __count__ deleted user records?',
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
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide} disabled={isLoading}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton variant="danger" onClick={handlePurge} disabled={isLoading}>
          {isLoading
            ? t('admin_purging', 'Purging...')
            : records.length === 1
              ? t('admin_batch_purge_button_one', 'Purge 1 Account Permanently')
              : t(
                  'admin_batch_purge_button_other',
                  'Purge __count__ Accounts Permanently',
                  { count: records.length }
                )}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
