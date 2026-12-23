import type { useTranslation } from 'react-i18next'

type T = ReturnType<typeof useTranslation>['t']

export function entryTypeLabel(type: string, t: T) {
  switch (type) {
    case 'usage_reservation':
      return t('admin_ai_entry_usage_reservation', 'Usage (reserved)')
    case 'usage_settlement':
      return t('admin_ai_entry_usage_settlement', 'Usage')
    case 'credit_request':
      return t('ai_assist_admin_entry_credit_request', 'Credit request')
    case 'admin_grant':
      return t('admin_ai_entry_admin_grant', 'Admin grant')
    case 'admin_deduct':
      return t('admin_ai_entry_admin_deduct', 'Admin deduction')
    case 'admin_reset':
      return t('admin_ai_entry_admin_reset', 'Admin reset')
    default:
      return type
  }
}

export function bucketLabel(bucket: string, t: T) {
  switch (bucket) {
    case 'monthly':
    case 'cycle':
      return t('admin_ai_bucket_monthly', 'Monthly allowance')
    case 'topup':
      return t('ai_assist_admin_topup_wallet', 'Top-up wallet')
    case 'mixed':
      return t('admin_ai_bucket_mixed', 'Monthly allowance + top-up')
    default:
      return bucket
  }
}
