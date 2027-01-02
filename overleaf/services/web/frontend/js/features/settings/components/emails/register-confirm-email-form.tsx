import { useTranslation } from 'react-i18next'
import { ConfirmEmailForm } from './confirm-email-form'
import { Interstitial } from '@/shared/components/interstitial'

export default function RegisterConfirmEmailForm() {
  const { t } = useTranslation()

  return (
    <Interstitial className="confirm-email" showLogo={false}>
      <ConfirmEmailForm
        successMessage={
          <h1 className="h3 interstitial-header">
            {t('thanks_for_confirming_your_email_address')}
          </h1>
        }
        successButtonText={t('continue')}
        confirmationEndpoint="/register/confirm-code"
        resendEndpoint="/register/resend-code"
        flow="registration"
        interstitial
      />
    </Interstitial>
  )
}
