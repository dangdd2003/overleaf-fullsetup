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

function warningReason(code: string, t: TFunction): string {
  switch (code) {
    case 'invalid_name':
      return t('skipped_reason_invalid_name')
    case 'too_large':
      return t('file_too_large')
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
  return `${path}: ${warningReason(code, t)}`
}
