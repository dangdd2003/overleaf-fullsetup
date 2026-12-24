import i18next from 'i18next'

/**
 * Words a failed connection test in the user's language. What the provider
 * itself answered stays as it is, after the translated sentence.
 */
export function describeTestFailure(
  error: { code?: string; message?: string } | null | undefined,
  fallback: string
): string {
  const reason = error?.message?.trim()
  switch (error?.code) {
    case 'network':
      return i18next.t(
        'ai_assist_provider_test_unreachable',
        'Could not reach the provider. Check the base URL.'
      )
    case 'providerTimeout':
    case 'providerStalled':
      return i18next.t(
        'ai_assist_error_provider_timeout',
        'The AI provider did not respond in time. Please try again.'
      )
    case 'providerEmptyResponse':
      return i18next.t(
        'ai_assist_provider_test_empty',
        'The model answered without any text.'
      )
    case 'providerKeyMismatch':
      return i18next.t(
        'ai_assist_admin_error_api_key_changed',
        'Enter a new API key when changing provider or base URL.'
      )
    case 'invalidProviderUrl':
      return i18next.t(
        'ai_assist_admin_error_base_url_invalid',
        'Enter a valid http:// or https:// URL.'
      )
    case 'providerAuth': {
      const rejected = i18next.t(
        'ai_assist_provider_test_auth',
        'The provider rejected the API key.'
      )
      return reason ? `${rejected} (${reason})` : rejected
    }
    default:
      return reason ? `${fallback} (${reason})` : fallback
  }
}
