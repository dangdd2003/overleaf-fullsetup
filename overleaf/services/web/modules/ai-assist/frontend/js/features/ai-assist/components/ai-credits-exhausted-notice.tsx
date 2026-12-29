import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import RequestCreditsButton from '@/features/subscription/components/shared/request-credits-button'
import useCreditBalance from '@/features/subscription/hooks/use-credit-balance'
import ResendConfirmationCodeModal from '@/features/settings/components/emails/resend-confirmation-code-modal'
import getMeta from '@/utils/meta'

/** The user's AI credits are used up: ask the site admin for more. */
export default function AiCreditsExhaustedNotice() {
  const { t } = useTranslation()
  const { balance, loading } = useCreditBalance()
  const [emailConfirmed, setEmailConfirmed] = useState(false)
  const [sendingCode, setSendingCode] = useState(false)
  // The refusal this notice was about no longer applies
  if (emailConfirmed) return null
  // The balance says which refusal this is
  if (loading) return null
  if (balance?.emailConfirmationRequired) {
    return (
      <Notification
        type="info"
        title={t('ai_assist_confirm_email_title')}
        content={t('ai_assist_confirm_email_body')}
        isDismissible={false}
        customIcon={null}
        isActionBelowContent
        action={
          <ResendConfirmationCodeModal
            email={getMeta('ol-user').email}
            groupLoading={sendingCode}
            setGroupLoading={setSendingCode}
            onSuccess={() => setEmailConfirmed(true)}
            triggerVariant="secondary"
          />
        }
        className="ai-paywall-notification"
      />
    )
  }
  return (
    <Notification
      type="info"
      title={t('ai_assist_credits_exhausted_title')}
      content={t('ai_assist_credits_exhausted_body')}
      isDismissible={false}
      customIcon={null}
      isActionBelowContent
      action={<RequestCreditsButton />}
      className="ai-paywall-notification"
    />
  )
}
