import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import RequestCreditsButton from '@/features/subscription/components/shared/request-credits-button'

/** The user's AI credits are used up: ask the site admin for more. */
export default function AiCreditsExhaustedNotice() {
  const { t } = useTranslation()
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
