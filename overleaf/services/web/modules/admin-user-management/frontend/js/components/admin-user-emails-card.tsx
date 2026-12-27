import { Trans, useTranslation } from 'react-i18next'
import { useState } from 'react'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import {
  ActionIcon,
  RowActions,
  AdminBadge,
  AdminTable,
} from '@/shared/components/admin-panel'
import AddAnotherEmailBtn from '@/features/settings/components/emails/add-email/add-another-email-btn'
import AddNewEmailBtn from '@/features/settings/components/emails/add-email/add-new-email-btn'
import { postJSON } from '@/infrastructure/fetch-json'
import { adminErrorMessage } from './account/admin-user-error-message'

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
  const [isFormVisible, setIsFormVisible] = useState(false)
  const [newPrimary, setNewPrimary] = useState<string | null>(null)
  const [inProgress, setInProgress] = useState<string | null>(null)

  // primary first, as on the settings page
  const rows = [
    emails.find(e => e.email === primaryEmail) ?? { email: primaryEmail },
    ...emails.filter(e => e.email !== primaryEmail),
  ]

  async function run(
    action: 'add' | 'set-primary' | 'remove',
    email: string,
    successMessage: string,
    failureMessage: string
  ) {
    setInProgress(action)
    try {
      const res = await postJSON<{ user: any }>(
        `/admin/users/api/users/${userId}/emails/${action}`,
        { body: { email } }
      )
      onUserUpdated(res.user)
      onSuccess(successMessage)
      return true
    } catch (err: any) {
      onError(adminErrorMessage(t, err, failureMessage))
      return false
    } finally {
      setInProgress(null)
    }
  }

  function closeForm() {
    setIsFormVisible(false)
    setNewEmail('')
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    const email = newEmail.trim()
    if (!email || inProgress) return
    const added = await run(
      'add',
      email,
      t(
        'admin_added_secondary_email_success',
        'Added secondary email __email__ successfully.',
        { email }
      ),
      t('admin_add_secondary_email_failed', 'Failed to add secondary email')
    )
    if (added) closeForm()
  }

  async function handleSetPrimary(email: string) {
    await run(
      'set-primary',
      email,
      t(
        'admin_set_primary_email_success',
        'Set __email__ as primary email successfully.',
        { email }
      ),
      t('admin_set_primary_email_failed', 'Failed to set primary email')
    )
    setNewPrimary(null)
  }

  function handleRemove(email: string) {
    return run(
      'remove',
      email,
      t(
        'admin_remove_email_success',
        'Removed email __email__ successfully.',
        { email }
      ),
      t('admin_remove_email_failed', 'Failed to remove email')
    )
  }

  return (
    <>
      <h3 className="h5">
        {t('admin_registered_email_addresses', 'Registered Email Addresses')}
      </h3>
      <AdminTable
        label={t(
          'admin_registered_email_addresses',
          'Registered Email Addresses'
        )}
      >
        <thead>
          <tr>
            <th scope="col">{t('email')}</th>
            <th scope="col">{t('status')}</th>
            <th scope="col" className="admin-panel-cell-actions">
              <span className="visually-hidden">{t('actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ email, confirmedAt }) => {
            const isPrimary = email === primaryEmail
            return (
              <tr key={email}>
                <td className="admin-panel-cell-user">
                  {email}{' '}
                  {isPrimary ? (
                    <AdminBadge variant="info">{t('primary')}</AdminBadge>
                  ) : null}
                </td>
                <td>
                  <AdminBadge variant={confirmedAt ? 'positive' : 'warning'}>
                    {confirmedAt
                      ? t('admin_email_confirmed', 'Confirmed')
                      : t('unconfirmed')}
                  </AdminBadge>
                </td>
                <td className="admin-panel-cell-actions">
                  {isPrimary ? null : (
                    <RowActions>
                      {deleted ? null : (
                        <OLButton
                          size="sm"
                          variant="secondary"
                          disabled={inProgress !== null}
                          onClick={() => setNewPrimary(email)}
                        >
                          {t('make_primary')}
                        </OLButton>
                      )}
                      <ActionIcon
                        id={`admin-remove-email-${email}`}
                        icon="delete"
                        label={t('remove')}
                        danger
                        disabled={inProgress !== null}
                        onClick={() => handleRemove(email)}
                      />
                    </RowActions>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </AdminTable>

      {deleted ? null : isFormVisible ? (
        <OLForm onSubmit={handleAdd} className="mt-3">
          <OLFormGroup controlId="admin-new-email">
            <OLFormLabel>{t('email')}</OLFormLabel>
            <OLFormControl
              type="email"
              value={newEmail}
              autoFocus // eslint-disable-line jsx-a11y/no-autofocus
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setNewEmail(e.target.value)
              }
            />
          </OLFormGroup>
          <div className="d-flex justify-content-end gap-2">
            <OLButton
              variant="secondary"
              disabled={inProgress !== null}
              onClick={closeForm}
            >
              {t('cancel')}
            </OLButton>
            <AddNewEmailBtn
              type="submit"
              email={newEmail.trim()}
              disabled={inProgress !== null}
              isLoading={inProgress === 'add'}
            />
          </div>
        </OLForm>
      ) : (
        <div className="mt-3">
          <AddAnotherEmailBtn onClick={() => setIsFormVisible(true)} />
        </div>
      )}

      <OLModal show={newPrimary !== null} onHide={() => setNewPrimary(null)}>
        <OLModalHeader>
          <OLModalTitle>{t('confirm_primary_email_change')}</OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <Trans
            i18nKey="admin_set_primary_email_confirm"
            values={{ email: newPrimary }}
            components={[<strong key="email" />]}
            shouldUnescape
            tOptions={{ interpolation: { escapeValue: true } }}
          />
        </OLModalBody>
        <OLModalFooter>
          <OLButton
            variant="secondary"
            disabled={inProgress !== null}
            onClick={() => setNewPrimary(null)}
          >
            {t('cancel')}
          </OLButton>
          <OLButton
            variant="primary"
            isLoading={inProgress === 'set-primary'}
            loadingLabel={t('processing')}
            onClick={() => newPrimary && handleSetPrimary(newPrimary)}
          >
            {t('change_primary_email')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
    </>
  )
}
