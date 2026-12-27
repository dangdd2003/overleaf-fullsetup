import { useTranslation } from 'react-i18next'
import { ConfirmEmailForm } from './confirm-email-form'

export default function RegisterConfirmEmailForm() {
  const { t } = useTranslation()

  return (
    <ConfirmEmailForm
      successMessage={
        <h1 className="ciam-email-confirmed-title">
          {t('thanks_for_confirming_your_email_address')}
        </h1>
      }
      successButtonText={t('continue')}
      confirmationEndpoint="/register/confirm-code"
      resendEndpoint="/register/resend-code"
      flow="registration"
      interstitial={false}
      isCiam
    />
  )
}
