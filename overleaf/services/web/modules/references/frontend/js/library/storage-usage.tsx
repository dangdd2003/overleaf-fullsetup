import classNames from 'classnames'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import type { SyncOverview } from '../../../types'
import type { LibraryList } from './api'
import { megabytes } from './errors'

const KB = 1024
const MB = KB * 1024

const size = (bytes: number) =>
  bytes > 0 && bytes < MB ? `${Math.ceil(bytes / KB)} KB` : megabytes(bytes)

/** How much of the Library size is used, next to the heading. */
export function StorageUsageBar({ list }: { list: LibraryList | null }) {
  const { t } = useTranslation()
  if (!list?.limitBytes) return null
  const percent = Math.min(
    100,
    Math.round((list.usedBytes / list.limitBytes) * 100)
  )
  const label = t('library_usage', {
    used: size(list.usedBytes),
    limit: megabytes(list.limitBytes),
  })
  return (
    <div className="library-storage-usage">
      <div
        className="progress library-storage-usage-bar"
        role="progressbar"
        aria-label={t('library_storage')}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={label}
      >
        <div
          className={classNames('progress-bar', {
            'library-storage-usage-high': percent >= 80 && percent < 100,
            'library-storage-usage-full': percent >= 100,
          })}
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className="library-storage-usage-label" aria-hidden="true">
        {label}
      </span>
    </div>
  )
}

/** A sync stopped, or a reference was refused, because it would not fit. */
export function LibraryFullNotification({
  list,
  sync,
  refused,
}: {
  list: LibraryList | null
  sync: SyncOverview | null
  // A reference the user added did not fit
  refused: boolean
}) {
  const { t } = useTranslation()
  const syncStopped =
    !sync?.running &&
    Object.values(sync?.providers ?? {}).some(provider =>
      provider?.libraries.some(({ error }) => error === 'library_full')
    )
  if (!list?.limitBytes) return null
  const full = list.usedBytes >= list.limitBytes
  if (!syncStopped && !refused && !full) return null
  const limit = megabytes(list.limitBytes)
  return (
    <div className="library-notification">
      <Notification
        type="info"
        title={t('library_max_storage_reached')}
        content={
          syncStopped
            ? t('library_sync_stopped_max', { limit })
            : t('library_size_limit_reached', { limit })
        }
      />
    </div>
  )
}
