import type { TFunction } from 'i18next'
import getMeta from '@/utils/meta'

export type SyncWarning = { code: string; path: string }

// Local date and time, in the page language
export function formatSyncTime(date: string): string {
  return new Date(date).toLocaleString(
    getMeta('ol-i18n')?.currentLangCode ?? 'en',
    { dateStyle: 'medium', timeStyle: 'short' }
  )
}

// The folder as the user sees it in the provider. Dropbox keeps projects in
// Apps/<app name>/, which only the folder URL carries.
export function folderDisplayPath(
  providerId: string,
  folder: string,
  folderUrl: string | null | undefined
): string {
  if (providerId !== 'dropbox' || !folderUrl) return folder
  const decoded = decodeURIComponent(new URL(folderUrl).pathname)
  return decoded.startsWith('/home/') && decoded.endsWith(folder)
    ? decoded.slice('/home/'.length)
    : folder
}

function warningReason(code: string, t: TFunction): string {
  switch (code) {
    case 'invalid_name':
      return t('skipped_reason_invalid_name')
    case 'too_large':
      return t('file_too_large')
    case 'not_syncable':
      return t('skipped_reason_not_syncable')
    case 'name_collision':
      return t('cloud_sync_reason_name_collision')
    case 'moved_on_both_sides':
    case 'move_target_exists':
      return t('cloud_sync_reason_moved')
    default:
      return t('cloud_sync_reason_retry')
  }
}

export function describeSyncWarning(
  { code, path }: SyncWarning,
  t: TFunction
): string {
  return `${path} (${warningReason(code, t)})`
}

// Readable text for a sync error code. The codes never reach the screen as they are.
export function describeSyncErrorCode(
  code: string | undefined,
  t: TFunction,
  provider: string
): string {
  switch (code) {
    case 'busy':
      return t('git_sync_busy')
    case 'folder_missing':
      return t(
        'cloud_sync_folder_missing',
        'The __provider__ folder of this project was deleted or moved. Create it again to keep syncing.',
        { provider }
      )
    case 'folder_taken':
      return t(
        'cloud_sync_error_folder_taken',
        'A folder with this project’s name already exists in your __provider__ account.',
        { provider }
      )
    case 'rate_limited':
      return t(
        'cloud_sync_rate_limited',
        '__provider__ limits requests for now. Try again in a few minutes.',
        { provider }
      )
    case 'paused':
      return t(
        'cloud_sync_paused',
        "Waiting for __provider__'s request limit. Sync continues by itself.",
        { provider }
      )
    case 'disabled_by_admin':
      return t('feature_currently_unavailable')
    case 'reconnect_required':
      return t(
        'cloud_sync_reconnect_required',
        'Access to __provider__ expired or was removed. Reconnect to keep syncing.',
        { provider }
      )
    default:
      return t('sync_failed')
  }
}
