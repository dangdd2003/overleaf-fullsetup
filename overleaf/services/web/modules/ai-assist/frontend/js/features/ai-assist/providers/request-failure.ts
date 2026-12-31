import i18next from 'i18next'

const TIMEOUT_CODES = new Set([
  'providerTimeout',
  'providerStalled',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
])

/**
 * Why a run failed, in the user's language. The error's own message can hold
 * the provider's reply or an address, so it is never part of the sentence.
 */
export function describeRequestFailure(error: {
  code?: string
  status?: number
}): string {
  const { code = '', status = 0 } = error
  // Refused by this server, whatever the status: not the provider's doing
  if (code === 'providerBusy') return i18next.t('too_many_requests')
  if (code === 'noProvider') {
    return i18next.t(
      'ai_assist_error_no_provider',
      'AI is currently unavailable. Please contact your administrator.'
    )
  }
  if (code === 'stopFailed') {
    return i18next.t(
      'ai_assist_error_stop_failed',
      'Couldn’t stop the AI. It may still be making changes.'
    )
  }
  if (code === 'requestRefused') {
    return i18next.t(
      'ai_assist_request_failed',
      'Couldn’t finish this request.'
    )
  }
  if (code === 'providerAuth' || status === 401 || status === 403) {
    return i18next.t(
      'ai_assist_error_provider_auth',
      'The AI provider could not authenticate. Please contact your administrator.'
    )
  }
  if (status === 429) {
    return i18next.t(
      'ai_assist_error_provider_rate_limited',
      'The AI provider has reached its request limit. Please try again later.'
    )
  }
  if (code === 'providerStream') {
    return i18next.t(
      'ai_assist_error_answer_cut_off',
      'The answer was cut off before it was finished. Please try again.'
    )
  }
  if (code === 'outputTruncated') {
    return i18next.t(
      'ai_assist_error_answer_too_long',
      'The answer reached the length limit and was cut off. Ask for a shorter answer.'
    )
  }
  if (code === 'emptyReply') {
    return i18next.t(
      'ai_assist_writing_tools_empty',
      'The model returned no text.'
    )
  }
  if (TIMEOUT_CODES.has(code) || status === 408) {
    return i18next.t(
      'ai_assist_error_provider_timeout',
      'The AI provider did not respond in time. Please try again.'
    )
  }
  // A connection to the provider that failed keeps its system code (ECONNREFUSED)
  if (status >= 500 || /^(E[A-Z]+|UND_ERR_[A-Z_]+)$/.test(code)) {
    return i18next.t(
      'ai_assist_error_provider_unavailable',
      'The AI provider is having a problem right now. Please try again later.'
    )
  }
  if (code === 'network') {
    return i18next.t(
      'ai_assist_error_interrupted',
      'The connection to the server was interrupted.'
    )
  }
  return i18next.t('ai_assist_request_failed', 'Couldn’t finish this request.')
}
