import { useTranslation } from 'react-i18next'
import AiConsentNotice from '../ai-consent-notice'
import AiCreditsExhaustedNotice from '../ai-credits-exhausted-notice'
import { RequestFailureActions } from '../retry-status'

/**
 * A message shown in place of a TeXGPT result. The inline AI popup (empty-line
 * prompt, sentence completion) shows the same ones.
 */
export type TexGptNotice =
  | { name: 'consent' }
  | { name: 'noProvider' }
  | {
      name: 'error'
      message: string
      hint?: string
      isAdvanced?: boolean
      canTryWithFast?: boolean
    }
  | { name: 'cannot'; reason: string }
  | { name: 'empty' }
  | { name: 'creditsExhausted' }

export function InlineNotice({
  notice,
  onConsent,
  onTryWithFast,
  onRetryAdvanced,
  onRetry,
}: {
  notice: TexGptNotice
  onConsent?: () => void
  onTryWithFast?: () => void
  onRetryAdvanced?: () => void
  onRetry?: () => void
}) {
  const { t } = useTranslation()
  switch (notice.name) {
    case 'consent':
      return <AiConsentNotice variant="warning" onConsent={onConsent} />
    case 'noProvider':
      return (
        <div className="ai-texgpt-notice">
          <p>
            {t(
              'ai_assist_texgpt_no_provider',
              'AI is currently unavailable. Please contact your administrator.'
            )}
          </p>
        </div>
      )
    case 'cannot':
      return (
        <p className="ai-texgpt-notice">
          {notice.reason ||
            t('ai_assist_texgpt_cannot', 'TeXGPT cannot help with this request.')}
        </p>
      )
    case 'empty':
      return (
        <p className="ai-texgpt-notice">
          {t('ai_assist_writing_tools_empty', 'The model returned no text.')}
        </p>
      )
    case 'creditsExhausted':
      return <AiCreditsExhaustedNotice />
    case 'error':
      return (
        <div className="ai-texgpt-notice is-error" role="alert">
          <p>{notice.message}</p>
          {notice.hint && <p>{notice.hint}</p>}
          {(onTryWithFast || onRetryAdvanced || onRetry) && (
            <RequestFailureActions
              isAdvanced={Boolean(notice.isAdvanced)}
              canTryWithFast={Boolean(notice.canTryWithFast)}
              onTryWithFast={onTryWithFast}
              onRetryAdvanced={onRetryAdvanced}
              onRetry={onRetry}
            />
          )}
        </div>
      )
  }
}
