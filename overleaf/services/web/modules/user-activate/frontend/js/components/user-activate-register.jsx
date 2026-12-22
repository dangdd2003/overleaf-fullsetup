import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import PropTypes from 'prop-types'
import RegisterForm from './register-form'
import OLRow from '@/shared/components/ol/ol-row'
import OLCol from '@/shared/components/ol/ol-col'
import OLCard from '@/shared/components/ol/ol-card'
import Notification from '@/shared/components/notification'
import { AdminTable } from '@/shared/components/admin-panel'

function UserActivateRegister() {
  const { t } = useTranslation()
  const [emails, setEmails] = useState([])
  const [failedEmails, setFailedEmails] = useState([])
  const [registerError, setRegisterError] = useState(false)
  const [registrationSuccess, setRegistrationSuccess] = useState(false)

  return (
    <OLRow>
      <OLCol>
        <OLCard>
          <div className="page-header">
            <h1>{t('admin_register_new_users', 'Register new users')}</h1>
          </div>
          <RegisterForm
            setRegistrationSuccess={setRegistrationSuccess}
            setEmails={setEmails}
            setRegisterError={setRegisterError}
            setFailedEmails={setFailedEmails}
          />
          {registerError ? (
            <UserActivateError failedEmails={failedEmails} />
          ) : null}
          {registrationSuccess ? (
            <>
              <SuccessfulRegistrationMessage />
              <hr />
              <DisplayEmailsList emails={emails} />
            </>
          ) : null}
        </OLCard>
      </OLCol>
    </OLRow>
  )
}

function UserActivateError({ failedEmails }) {
  const { t } = useTranslation()
  return (
    <div className="row-spaced">
      <Notification
        type="error"
        content={t(
          'admin_register_failed_emails',
          'Sorry, an error occurred. Failed to register these emails:'
        )}
        className="mb-3"
      />
      <ul>
        {failedEmails.map(email => (
          <li key={email} className="admin-panel-cell-break">
            {email}
          </li>
        ))}
      </ul>
    </div>
  )
}

function SuccessfulRegistrationMessage() {
  const { t } = useTranslation()
  return (
    <div className="row-spaced text-success">
      <p>
        {t(
          'admin_register_welcome_sent',
          "We've sent out welcome emails to the registered users."
        )}
      </p>
      <p>
        {t(
          'admin_register_manual_urls',
          'You can also manually send them URLs below to allow them to reset their password and log in for the first time.'
        )}
      </p>
      <p>
        {t(
          'admin_register_token_expiry',
          'Password reset tokens will expire after one week and the user will need registering again.'
        )}
      </p>
    </div>
  )
}

function DisplayEmailsList({ emails }) {
  const { t } = useTranslation()
  const urlLabel = t('admin_password_reset_url_aria')
  return (
    <AdminTable label={t('admin_register_new_users', 'Register new users')}>
      <thead>
        <tr>
          <th scope="col">{t('email')}</th>
          <th scope="col" className="d-none d-md-table-cell">
            {urlLabel}
          </th>
        </tr>
      </thead>
      <tbody>
        {emails.map(user => (
          <tr key={user.email}>
            <td className="admin-panel-cell-break">
              {user.email}
              <div className="d-md-none">
                <strong>{urlLabel}: </strong>
                {user.setNewPasswordUrl}
              </div>
            </td>
            <td className="d-none d-md-table-cell admin-panel-cell-break">
              {user.setNewPasswordUrl}
            </td>
          </tr>
        ))}
      </tbody>
    </AdminTable>
  )
}

DisplayEmailsList.propTypes = {
  emails: PropTypes.array,
}
UserActivateError.propTypes = {
  failedEmails: PropTypes.array,
}

export default UserActivateRegister
