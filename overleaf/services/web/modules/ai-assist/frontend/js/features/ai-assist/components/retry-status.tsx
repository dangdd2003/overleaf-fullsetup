import { FC } from 'react'
import { useTranslation } from 'react-i18next'
import classNames from 'classnames'
import OLButton from '@/shared/components/ol/ol-button'
import type { RetryingState } from '../agent/agent-state'
import type { ProviderRetry } from '../providers/types'
import { useRetryCountdown } from '../hooks/use-retry-countdown'
import { describeRequestFailure } from '../providers/request-failure'

type Translate = ReturnType<typeof useTranslation>['t']

/** A relay retry as the UI holds it: its countdown runs from now. */
export function retryingState(
  retry: ProviderRetry | null,
  now: number = Date.now()
): RetryingState | null {
  if (!retry) return null
  return {
    attempt: retry.attempt,
    maxRetries: retry.maxRetries,
    deadline: now + retry.retryInMs,
    message: retry.message,
    ...(retry.status !== undefined ? { status: retry.status } : {}),
  }
}

function countdownLabel(t: Translate, seconds: number) {
  if (seconds > 0) {
    return t('ai_assist_retrying_in', {
      seconds: String(seconds),
      defaultValue: `Retrying in ${seconds}s…`,
    })
  }
  return t('ai_assist_retrying_now', {
    defaultValue: 'Retrying now…',
  })
}

/**
 * "Retrying in 8s…", and "Retrying now…" once the countdown reaches 0, after
 * what went wrong when the provider answered with a status that says it.
 * `seconds` is what useRetryCountdown returned.
 */
export function retryLabel(
  t: Translate,
  retry: RetryingState,
  seconds: number
): string {
  const { status = 0 } = retry
  const countdown = countdownLabel(t, seconds)
  return status === 408 || status === 429 || status >= 500
    ? `${describeRequestFailure({ status })} ${countdown}`
    : countdown
}

/**
 * Inline badge shown next to a response when an Advanced-preferring feature
 * fell back to Fast (or ran on Fast for this request).
 */
export const UsingFastBadge: FC<{ className?: string }> = ({ className }) => {
  const { t } = useTranslation()
  return (
    <span
      className={classNames(
        'ai-assist-model-badge',
        'ai-assist-using-fast-badge',
        className
      )}
    >
      {t('ai_assist_using_fast', 'Using Fast')}
    </span>
  )
}

/**
 * Inline failure actions placed where the answer would have appeared:
 * - Advanced failed & Fast available/supported: Try with Fast + Retry Advanced
 * - Fast failed (or Fast unavailable/unsupported): Retry only
 */
export const RequestFailureActions: FC<{
  isAdvanced: boolean
  canTryWithFast: boolean
  onTryWithFast?: () => void
  onRetryAdvanced?: () => void
  onRetry?: () => void
  className?: string
}> = ({
  isAdvanced,
  canTryWithFast,
  onTryWithFast,
  onRetryAdvanced,
  onRetry,
  className,
}) => {
  const { t } = useTranslation()
  if (isAdvanced && canTryWithFast && onTryWithFast) {
    return (
      <div className={classNames('ai-assist-error-actions', className)}>
        <OLButton
          type="button"
          variant="primary"
          size="sm"
          onClick={onTryWithFast}
        >
          {t('ai_assist_try_with_fast', 'Try with Fast')}
        </OLButton>
        {(onRetryAdvanced || onRetry) && (
          <OLButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={onRetryAdvanced ?? onRetry}
          >
            {t('ai_assist_retry_advanced', 'Retry Advanced')}
          </OLButton>
        )}
      </div>
    )
  }

  const handleRetry = isAdvanced ? (onRetryAdvanced ?? onRetry) : onRetry
  if (!handleRetry) return null
  return (
    <div className={classNames('ai-assist-error-actions', className)}>
      <OLButton
        type="button"
        variant="secondary"
        size="sm"
        onClick={handleRetry}
      >
        {isAdvanced
          ? t('ai_assist_retry_advanced', 'Retry Advanced')
          : t('ai_assist_retry', 'Retry')}
      </OLButton>
    </div>
  )
}

/**
 * The retry notice for an editor feature's loading line, with an inline Cancel button.
 */
export const RetryNotice: FC<{
  retry: RetryingState
  onCancel?: () => void
}> = ({ retry, onCancel }) => {
  const { t } = useTranslation()
  const seconds = useRetryCountdown(retry.deadline) ?? 0
  return (
    <span className="ai-assist-retry-notice" role="status" aria-live="polite">
      <span className="ai-assist-retry-label">
        {retryLabel(t, retry, seconds)}
      </span>
      {onCancel && (
        <button
          type="button"
          className="ai-assist-retry-cancel"
          onClick={onCancel}
        >
          {t('cancel', 'Cancel')}
        </button>
      )}
    </span>
  )
}
