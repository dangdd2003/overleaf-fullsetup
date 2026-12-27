import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import SharedStorageUsageBar from '@/shared/components/storage-usage-bar'
import type { TemplateStorage } from '../../api/types'
import { formatBytes } from '../../utils/format'

/** How much of the limit the uploaded templates take. No limit, no bar. */
export function StorageUsageBar({ storage }: { storage: TemplateStorage }) {
  const { t } = useTranslation()
  if (storage.limitBytes === null) return null
  const label = t('library_usage', {
    used: formatBytes(storage.usedBytes),
    limit: formatBytes(storage.limitBytes),
  })
  return (
    <SharedStorageUsageBar
      usedBytes={storage.usedBytes}
      limitBytes={storage.limitBytes}
      label={label}
      ariaLabel={t('template_management_storage')}
    />
  )
}

export function StorageFullNotification({ storage }: { storage: TemplateStorage }) {
  const { t } = useTranslation()
  if (storage.limitBytes === null) return null
  return (
    <Notification
      type="info"
      title={t('template_management_storage_full')}
      content={t('template_management_storage_full_info', {
        limit: formatBytes(storage.limitBytes),
      })}
      className="mt-3"
    />
  )
}
