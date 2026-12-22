import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import type { TFunction } from 'i18next'
import type { ReferencesProvider } from '../../../types'
import { LIVE_MIN_QUERY_LENGTH, isLongEnough } from '../citations/search'
import { PROVIDER_NAMES } from '../library/providers'

export function providerErrorCode(error: unknown): string | undefined {
  return errorData(error)?.error
}

const errorData = (error: unknown) =>
  (error as { data?: { error?: string; reason?: string } } | null)?.data

/** Why a reference manager gave nothing, in the user's language. */
export function providerErrorMessage(
  t: TFunction,
  provider: ReferencesProvider,
  error: unknown
) {
  switch (errorData(error)?.reason) {
    case 'not_linked':
      return t('admin_integrations_not_linked')
    case 'forbidden':
      return provider === 'zotero'
        ? t('zotero_reference_loading_error_forbidden')
        : t('mendeley_reference_loading_error_forbidden')
  }
  switch (providerErrorCode(error)) {
    case 'rate_limited':
      return t('provider_rate_limited')
    case 'timeout':
      return t('library_sync_provider_error', {
        provider: PROVIDER_NAMES[provider],
      })
    case 'relink':
      return provider === 'zotero'
        ? t('zotero_reference_loading_error_expired')
        : t('mendeley_reference_loading_error_expired')
    default:
      return provider === 'zotero'
        ? t('zotero_reference_loading_error')
        : t('mendeley_reference_loading_error')
  }
}

/** Why a reference manager that did answer, or was not asked, has no rows. */
export function noRowsMessage(t: TFunction, query: string, found: number) {
  if (!isLongEnough(query)) {
    return t('type_at_least_n_characters', { n: LIVE_MIN_QUERY_LENGTH })
  }
  return found > 0 ? t('already_in_the_list') : t('no_matches')
}

export default function LibraryLoadError({
  provider,
  error,
}: {
  provider: ReferencesProvider
  error: unknown
}) {
  const { t } = useTranslation()
  return (
    <div className="notification-list">
      <Notification
        type="error"
        content={providerErrorMessage(t, provider, error)}
      />
    </div>
  )
}
