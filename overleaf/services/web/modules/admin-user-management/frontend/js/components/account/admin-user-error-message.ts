import { TFunction } from 'i18next'
import { FetchError } from '@/infrastructure/fetch-json'

// Maps backend error codes (returned as `error` in the response body) to
// translated messages. Falls back to the request error message, then to the
// supplied default.
export function adminErrorMessage(t: TFunction, err: any, fallback: string) {
  switch (typeof err === 'string' ? err : err?.data?.error) {
    case 'admin_change_in_progress':
      return t('admin_change_in_progress', 'Another change to this account is in progress. Please try again.')
    case 'user_not_found':
      return t('admin_user_not_found', 'User account not found.')
    case 'invalid_target_user':
      return t('admin_project_invalid_target_user', 'Cannot transfer ownership to a suspended or holding account.')
    case 'sso_locked':
      return t(
        'admin_sso_locked_error',
        'This setting is managed by SSO and cannot be changed here.'
      )
    case 'cannot_change_own_account':
      return t(
        'admin_cannot_change_own_account',
        'You cannot change your own account this way.'
      )
    case 'cannot_reset_own_password':
      return t(
        'admin_cannot_reset_own_password',
        'You cannot reset your own password this way.'
      )
    case 'cannot_modify_last_admin':
      return t(
        'admin_cannot_modify_last_admin',
        'At least one active site administrator is required.'
      )
    case 'email_already_registered':
      return t('email_already_registered')
    case 'invalid_email':
      return t('admin_provide_valid_email')
    case 'email_already_in_use_by_active_user':
      return t(
        'admin_restore_email_in_use_error',
        'This account cannot be restored while one of its email addresses is used by another active account. Remove that email address from the deleted account, then restore it again.'
      )
  }
  // a FetchError message is the raw HTTP status text, e.g. "Not Found"
  if (err instanceof FetchError) return fallback
  return err?.message || fallback
}
