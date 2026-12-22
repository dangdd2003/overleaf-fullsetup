import type { TFunction } from 'i18next'
import { FetchError } from '@/infrastructure/fetch-json'

export const megabytes = (bytes: number) =>
  `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`

export const isLibraryFull = (error: unknown) =>
  error instanceof FetchError &&
  error.data?.error === 'library_size_limit_reached'

/** What to tell the user when a Library request failed. */
export function libraryErrorMessage(
  error: unknown,
  t: TFunction,
  limitBytes?: number | null
): string {
  const code = error instanceof FetchError ? error.data?.error : undefined
  switch (code) {
    case 'library_size_limit_reached':
      return t('library_size_limit_reached', {
        limit: megabytes(limitBytes ?? 0),
      })
    case 'invalid_key':
      return t('library_invalid_key')
    case 'rate_limited':
      return t('provider_rate_limited')
    default:
      return t('generic_something_went_wrong')
  }
}
