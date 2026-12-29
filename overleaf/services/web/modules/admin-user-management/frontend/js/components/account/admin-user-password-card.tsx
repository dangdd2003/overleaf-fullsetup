import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { TFunction } from 'i18next'
import OLCard from '@/shared/components/ol/ol-card'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import { postJSON } from '@/infrastructure/fetch-json'
import { copyTextToClipboard } from '../../utils/clipboard'
import { adminErrorMessage } from './admin-user-error-message'
import { uiLocale } from '../../utils/ui-dates'

export interface AdminUserPasswordCardProps {
  userId: string
  userEmail: string
  hasPassword: boolean
  loginCount: number
  suspended: boolean
  isSelf: boolean
  onError: (err: string) => void
  onSuccess: (msg: string) => void
}

interface EmailedLink {
  kind: 'activation' | 'reset'
  emailSent: boolean
  link: string
  expiresAt: string
}

function passwordErrorMessage(t: TFunction, err: any) {
  switch (err?.data?.error) {
    case 'password_too_short':
      return t('admin_password_error_too_short', 'Password is too short.')
    case 'password_too_long':
      return t('admin_password_error_too_long', 'Password is too long.')
    case 'invalid_password':
      return t('admin_password_error_invalid', 'This password is not valid.')
    case 'password_contains_email':
      return t(
        'admin_password_error_contains_email',
        'The password cannot contain the email address.'
      )
    case 'password_too_common':
      return t(
        'admin_password_error_too_common',
        'This password is too common. Choose a different one.'
      )
    case 'sso_only_account':
      return t(
        'admin_password_error_sso_only',
        'This account uses SSO and does not have a password.'
      )
  }
  return t('admin_password_set_failed', 'Failed to set password')
}

export default function AdminUserPasswordCard({
  userId,
  userEmail,
  hasPassword,
  loginCount,
  suspended,
  isSelf,
  onError,
  onSuccess,
}: AdminUserPasswordCardProps) {
  const { t } = useTranslation()
  const [newPassword, setNewPassword] = useState('')
  const [isSettingPassword, setIsSettingPassword] = useState(false)
  const [emailedLink, setEmailedLink] = useState<EmailedLink | null>(null)
  const [isSendingEmail, setIsSendingEmail] = useState<
    'activation' | 'reset' | null
  >(null)
  const [copiedEmailedLink, setCopiedEmailedLink] = useState(false)

  // Password reset link state (copy-link flow, 7 days)
  const [resetLink, setResetLink] = useState<string | null>(null)
  const [resetLinkExpiresAt, setResetLinkExpiresAt] = useState<string | null>(
    null
  )
  const [isGeneratingReset, setIsGeneratingReset] = useState(false)
  const [copiedLink, setCopiedLink] = useState(false)

  const canSendActivation =
    loginCount === 0 && !suspended && hasPassword && !isSelf
  const canSendReset =
    loginCount > 0 && !suspended && hasPassword && !isSelf

  async function handleSetPassword(e: React.FormEvent) {
    e.preventDefault()
    setIsSettingPassword(true)
    try {
      await postJSON(`/admin/users/api/users/${userId}/password`, {
        body: { password: newPassword },
      })
      setNewPassword('')
      onSuccess(t('admin_password_set_success', 'Password set successfully.'))
    } catch (err: any) {
      onError(passwordErrorMessage(t, err))
    } finally {
      setIsSettingPassword(false)
    }
  }

  async function handleSendEmail(kind: 'activation' | 'reset') {
    const path =
      kind === 'activation' ? 'send-activation' : 'send-password-reset'
    setIsSendingEmail(kind)
    setEmailedLink(null)
    setCopiedEmailedLink(false)
    try {
      const res = await postJSON<{
        success: boolean
        emailSent: boolean
        link: string
        expiresAt: string
      }>(`/admin/users/api/users/${userId}/${path}`, { body: {} })
      setEmailedLink({
        kind,
        emailSent: res.emailSent,
        link: res.link,
        expiresAt: res.expiresAt,
      })
      if (res.emailSent) {
        onSuccess(
          kind === 'activation'
            ? t(
                'admin_activation_email_sent_to',
                'Activation email sent to __email__.',
                { email: userEmail }
              )
            : t(
                'admin_password_reset_email_sent',
                'Password reset email sent to __email__.',
                { email: userEmail }
              )
        )
      }
    } catch (err: any) {
      onError(
        err?.message ||
          (kind === 'activation'
            ? t(
                'admin_activation_email_failed',
                'Failed to send activation email'
              )
            : t(
                'admin_password_reset_email_failed',
                'Failed to send password reset email'
              ))
      )
    } finally {
      setIsSendingEmail(null)
    }
  }

  async function handleGenerateResetLink() {
    setIsGeneratingReset(true)
    setResetLink(null)
    setCopiedLink(false)
    try {
      const res = await postJSON<{
        resetUrl: string
        expiresAt: string
        error?: string
      }>(`/admin/users/api/users/${userId}/password-reset-link`, {
        body: {},
      })
      if (res.error) {
        onError(res.error)
      } else {
        setResetLink(res.resetUrl)
        setResetLinkExpiresAt(res.expiresAt)
        onSuccess(
          t(
            'admin_password_reset_link_generated',
            'Password reset link generated successfully.'
          )
        )
      }
    } catch (err: any) {
      onError(
        adminErrorMessage(
          t,
          err,
          t(
            'admin_generate_reset_link_failed',
            'Failed to generate reset link'
          )
        )
      )
    } finally {
      setIsGeneratingReset(false)
    }
  }

  function handleCopyLink(link: string, setCopied: (v: boolean) => void) {
    copyTextToClipboard(link)
    setCopied(true)
    setTimeout(() => setCopied(false), 3000)
  }

  return (
    <OLCard className="mb-4">
      <div className="card-header bg-transparent py-3 px-3">
        <h2 className="h4 mb-0">
          {t('admin_password_management', 'Password Management')}
        </h2>
      </div>
      <div className="card-body">
        <OLForm onSubmit={handleSetPassword}>
          <OLFormGroup>
            <OLFormLabel htmlFor="admin-new-password">
              {t('new_password', 'New password')}
            </OLFormLabel>
            <OLFormControl
              id="admin-new-password"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setNewPassword(e.target.value)
              }
            />
          </OLFormGroup>
          <div className="d-flex justify-content-end mb-3">
            <OLButton
              type="submit"
              variant="primary"
              isLoading={isSettingPassword}
              loadingLabel={t('admin_saving', 'Saving...')}
              disabled={!newPassword || !hasPassword}
            >
              {t('set_password', 'Set Password')}
            </OLButton>
          </div>
        </OLForm>

        <hr className="my-3" />

        {isSelf ? (
          <p className="text-muted small mb-3">
            {t(
              'admin_cannot_reset_own_password',
              'You cannot reset your own password this way.'
            )}
          </p>
        ) : null}

        <p className="text-muted small mb-2">
          {t(
            'admin_send_activation_help',
            'Emails the user a 7-day activation link.'
          )}
        </p>
        <OLButton
          variant="secondary"
          className="w-100 mb-3"
          disabled={!canSendActivation || isSendingEmail !== null}
          isLoading={isSendingEmail === 'activation'}
          loadingLabel={t('admin_sending', 'Sending...')}
          onClick={() => handleSendEmail('activation')}
        >
          {t('admin_send_activation_email', 'Send activation email')}
        </OLButton>

        <p className="text-muted small mb-2">
          {t(
            'admin_send_password_reset_help',
            'Email the user a link to reset their password. The link expires in 1 hour.'
          )}
        </p>
        <OLButton
          variant="secondary"
          className="w-100 mb-3"
          disabled={!canSendReset || isSendingEmail !== null}
          isLoading={isSendingEmail === 'reset'}
          loadingLabel={t('admin_sending', 'Sending...')}
          onClick={() => handleSendEmail('reset')}
        >
          {t('admin_send_password_reset_email', 'Send Password Reset Email')}
        </OLButton>

        {emailedLink ? (
          <div className="mt-3">
            <small className="text-muted d-block mb-1">
              {emailedLink.emailSent
                ? t(
                    'admin_email_sent_status',
                    'The email was sent to the user.'
                  )
                : t(
                    'admin_email_not_sent',
                    'The email could not be sent. Copy the link and send it to the user yourself.'
                  )}
            </small>
            <span className="form-label small fw-bold text-muted d-block mb-1">
              {t('admin_password_setup_url_label', 'Password Setup URL:')}
            </span>
            <div className="git-bridge-copy my-2 d-flex align-items-center justify-content-between">
              <code
                style={{
                  minWidth: 0,
                  flex: '1 1 auto',
                  wordBreak: 'break-all',
                }}
              >
                {emailedLink.link}
              </code>
              <OLButton
                variant="secondary"
                size="sm"
                style={{ minWidth: '78px', flexShrink: 0 }}
                onClick={() =>
                  handleCopyLink(emailedLink.link, setCopiedEmailedLink)
                }
                aria-label={
                  copiedEmailedLink ? t('copied', 'Copied') : t('copy', 'Copy')
                }
              >
                {copiedEmailedLink ? t('copied', 'Copied') : t('copy', 'Copy')}
              </OLButton>
            </div>
            <small className="text-muted d-block mt-1">
              {t('admin_expires_label', 'Expires:')}{' '}
              {new Date(emailedLink.expiresAt).toLocaleString(uiLocale())}
            </small>
          </div>
        ) : null}

        <hr className="my-3" />

        <p className="text-muted small mb-3">
          {t(
            'admin_password_management_help',
            'Generate a single-use, 7-day password setup link to send directly to this user.'
          )}
        </p>

        <OLButton
          variant="secondary"
          onClick={handleGenerateResetLink}
          disabled={!canSendReset}
          isLoading={isGeneratingReset}
          loadingLabel={t('admin_generating', 'Generating...')}
          className="w-100 mb-3"
        >
          {t(
            'admin_generate_password_reset_link',
            'Generate Password Reset Link'
          )}
        </OLButton>

        {resetLink ? (
          <div className="mt-3">
            <span className="form-label small fw-bold text-muted d-block mb-1">
              {t('admin_password_setup_url_label', 'Password Setup URL:')}
            </span>
            <div className="git-bridge-copy my-2 d-flex align-items-center justify-content-between">
              <code
                id="admin-user-password-reset-url"
                aria-label={t(
                  'admin_password_reset_url_aria',
                  'Password Reset URL'
                )}
                style={{
                  minWidth: 0,
                  flex: '1 1 auto',
                  wordBreak: 'break-all',
                }}
              >
                {resetLink}
              </code>
              <OLButton
                variant="secondary"
                size="sm"
                style={{ minWidth: '78px', flexShrink: 0 }}
                onClick={() => handleCopyLink(resetLink, setCopiedLink)}
                aria-label={
                  copiedLink ? t('copied', 'Copied') : t('copy', 'Copy')
                }
              >
                {copiedLink ? t('copied', 'Copied') : t('copy', 'Copy')}
              </OLButton>
            </div>
            {resetLinkExpiresAt ? (
              <small className="text-muted d-block mt-1">
                {t('admin_expires_label', 'Expires:')}{' '}
                {new Date(resetLinkExpiresAt).toLocaleDateString(uiLocale())}
              </small>
            ) : null}
          </div>
        ) : null}
      </div>
    </OLCard>
  )
}
