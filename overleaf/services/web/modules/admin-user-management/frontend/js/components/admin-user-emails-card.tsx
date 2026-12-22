import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import OLButton from '@/shared/components/ol/ol-button'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import { postJSON } from '@/infrastructure/fetch-json'

export interface EmailEntry {
  email: string
  confirmedAt?: string | Date
  default?: boolean
}

export interface AdminUserEmailsCardProps {
  userId: string
  primaryEmail: string
  emails?: EmailEntry[]
  onUserUpdated: (user: any) => void
  onError: (err: string) => void
  onSuccess: (msg: string) => void
  // a deleted account keeps its emails as they were, except that a secondary
  // one can be removed
  deleted?: boolean
}

export default function AdminUserEmailsCard({
  userId,
  primaryEmail,
  emails = [],
  onUserUpdated,
  onError,
  onSuccess,
  deleted = false,
}: AdminUserEmailsCardProps) {
  const { t } = useTranslation()
  const [newEmail, setNewEmail] = useState('')
  const [isAdding, setIsAdding] = useState(false)
  const [actionInProgress, setActionInProgress] = useState<string | null>(null)

  const primaryItem = emails.find(
    e => e.email === primaryEmail || Boolean(e.default)
  )
  const isPrimaryConfirmed = Boolean(primaryItem?.confirmedAt)

  const secondaryEmails = emails.filter(
    e => e.email !== primaryEmail && !e.default
  )

  async function handleAddEmail(e: React.FormEvent) {
    e.preventDefault()
    const trimmedEmail = newEmail.trim()
    if (!trimmedEmail) return

    setIsAdding(true)
    try {
      const res = await postJSON<{
        success: boolean
        user: any
        error?: string
      }>(`/admin/users/api/users/${userId}/emails/add`, {
        body: { email: trimmedEmail },
      })
      if (res.error) {
        onError(res.error)
      } else {
        setNewEmail('')
        onUserUpdated(res.user)
        onSuccess(
          t(
            'admin_added_secondary_email_success',
            'Added secondary email __email__ successfully.',
            { email: trimmedEmail }
          )
        )
      }
    } catch (err: any) {
      onError(
        err?.message ||
          t('admin_add_secondary_email_failed', 'Failed to add secondary email')
      )
    } finally {
      setIsAdding(false)
    }
  }

  async function handleSetPrimary(email: string) {
    setActionInProgress(`primary-${email}`)
    try {
      const res = await postJSON<{
        success: boolean
        user: any
        error?: string
      }>(`/admin/users/api/users/${userId}/emails/set-primary`, {
        body: { email },
      })
      if (res.error) {
        onError(res.error)
      } else {
        onUserUpdated(res.user)
        onSuccess(
          t(
            'admin_set_primary_email_success',
            'Set __email__ as primary email successfully.',
            { email }
          )
        )
      }
    } catch (err: any) {
      onError(
        err?.message ||
          t('admin_set_primary_email_failed', 'Failed to set primary email')
      )
    } finally {
      setActionInProgress(null)
    }
  }

  async function handleRemove(email: string) {
    setActionInProgress(`remove-${email}`)
    try {
      const res = await postJSON<{
        success: boolean
        user: any
        error?: string
      }>(`/admin/users/api/users/${userId}/emails/remove`, {
        body: { email },
      })
      if (res.error) {
        onError(res.error)
      } else {
        onUserUpdated(res.user)
        onSuccess(
          t(
            'admin_remove_email_success',
            'Removed email __email__ successfully.',
            { email }
          )
        )
      }
    } catch (err: any) {
      onError(
        err?.message ||
          t('admin_remove_email_failed', 'Failed to remove email')
      )
    } finally {
      setActionInProgress(null)
    }
  }

  return (
    <div className="admin-user-emails-section">
      <span className="form-label d-block mb-2 fw-bold">
        {t('admin_registered_email_addresses', 'Registered Email Addresses')}
      </span>
      <ul className="list-group list-group-flush border rounded mb-3">
        <li className="list-group-item d-flex justify-content-between align-items-center flex-wrap gap-2">
          <div className="d-flex align-items-center gap-2 flex-wrap">
            <strong>{primaryEmail}</strong>
            <OLBadge bg="primary">{t('primary', 'Primary')}</OLBadge>
            {isPrimaryConfirmed ? (
              <OLBadge bg="success">
                {t('admin_email_confirmed', 'Confirmed')}
              </OLBadge>
            ) : (
              <OLBadge bg="warning">{t('unconfirmed', 'Unconfirmed')}</OLBadge>
            )}
          </div>
        </li>
        {secondaryEmails.map(e => (
          <li
            key={e.email}
            className="list-group-item d-flex justify-content-between align-items-center flex-wrap gap-2"
          >
            <div className="d-flex align-items-center gap-2 flex-wrap">
              <span>{e.email}</span>
              {e.confirmedAt ? (
                <OLBadge bg="success">
                  {t('admin_email_confirmed', 'Confirmed')}
                </OLBadge>
              ) : (
                <OLBadge bg="warning">
                  {t('unconfirmed', 'Unconfirmed')}
                </OLBadge>
              )}
            </div>
            <div className="d-flex align-items-center gap-2">
              {deleted ? null : (
                <OLButton
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => handleSetPrimary(e.email)}
                  disabled={isAdding || actionInProgress !== null}
                  isLoading={actionInProgress === `primary-${e.email}`}
                  loadingLabel={t('admin_setting', 'Setting...')}
                >
                  {t('admin_make_primary', 'Make Primary')}
                </OLButton>
              )}
              <OLButton
                type="button"
                size="sm"
                variant="danger"
                onClick={() => handleRemove(e.email)}
                disabled={isAdding || actionInProgress !== null}
                isLoading={actionInProgress === `remove-${e.email}`}
                loadingLabel={t('admin_removing', 'Removing...')}
              >
                {t('remove', 'Remove')}
              </OLButton>
            </div>
          </li>
        ))}
      </ul>
      {deleted ? null : (
        <OLForm onSubmit={handleAddEmail} className="d-flex gap-2">
          <OLFormControl
            type="email"
            placeholder={t(
              'admin_add_secondary_email_placeholder',
              'Add secondary email address...'
            )}
            value={newEmail}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              setNewEmail(e.target.value)
            }
            disabled={isAdding || actionInProgress !== null}
          />
          <OLButton
            type="submit"
            variant="primary"
            isLoading={isAdding}
            loadingLabel={t('admin_adding', 'Adding...')}
            disabled={!newEmail.trim() || isAdding || actionInProgress !== null}
            className="text-nowrap"
          >
            {t('admin_add_email', 'Add Email')}
          </OLButton>
        </OLForm>
      )}
    </div>
  )
}
