import { useTranslation } from 'react-i18next'
import { LinkedFileIcon } from '@/features/file-view/components/file-view-icons'
import type { BinaryFile } from '@/features/file-view/types/binary-file'
import {
  formatHistoryDayHeading,
  formatHistoryTime,
} from '@/features/history/utils/format-history-date'
import OLButton from '@/shared/components/ol/ol-button'
import Notification from '@/shared/components/notification'
import getMeta from '@/utils/meta'
import type { ReferencesProvider } from '../../../types'

type ReferenceLinkedFileData = {
  provider: ReferencesProvider
  importer_id?: string
}

function referenceProvider(file: BinaryFile): ReferencesProvider | undefined {
  const data = file.linkedFileData as ReferenceLinkedFileData | undefined
  return data?.provider === 'zotero' || data?.provider === 'mendeley'
    ? data.provider
    : undefined
}

function isImporter(file: BinaryFile) {
  const data = file.linkedFileData as ReferenceLinkedFileData | undefined
  return Boolean(data?.importer_id) && data?.importer_id === getMeta('ol-user_id')
}

export function TPRFileViewInfo({ file }: { file: BinaryFile }) {
  const { t } = useTranslation()
  const provider = referenceProvider(file)
  if (!provider) {
    return null
  }

  const values = {
    formattedDate: formatHistoryTime(file.created),
    relativeDate: formatHistoryDayHeading(file.created),
  }
  return (
    <p>
      <LinkedFileIcon />
      &nbsp;
      {provider === 'zotero'
        ? t('imported_from_zotero_at_date', values)
        : t('imported_from_mendeley_at_date', values)}
    </p>
  )
}

export function TPRFileViewRefreshButton({
  file,
  refreshFile,
  refreshing,
}: {
  file: BinaryFile
  refreshFile: (isTPR: boolean | null) => void
  refreshing: boolean
}) {
  const { t } = useTranslation()

  if (!referenceProvider(file)) {
    return (
      <OLButton
        variant="primary"
        onClick={() => refreshFile(null)}
        disabled={refreshing}
        isLoading={refreshing}
        loadingLabel={t('refreshing')}
      >
        {t('refresh')}
      </OLButton>
    )
  }

  return (
    <OLButton
      variant="primary"
      onClick={() => refreshFile(true)}
      disabled={refreshing || !isImporter(file)}
      isLoading={refreshing}
      loadingLabel={t('refreshing')}
    >
      {t('refresh')}
    </OLButton>
  )
}

export function TPRFileViewNotOriginalImporter({ file }: { file: BinaryFile }) {
  const { t } = useTranslation()
  if (!referenceProvider(file) || isImporter(file)) {
    return null
  }
  return <p className="small">{t('reference_file_refresh_importer_only')}</p>
}

export function TPRFileViewRefreshError({
  file,
  refreshError,
}: {
  file: BinaryFile
  refreshError: string
}) {
  const { t } = useTranslation()
  const provider = referenceProvider(file)

  let message: string | undefined
  if (provider && refreshError === 'relink') {
    message =
      provider === 'zotero'
        ? t('zotero_reference_loading_error_expired')
        : t('mendeley_reference_loading_error_expired')
  } else if (provider && refreshError === 'rate_limited') {
    message = t('provider_rate_limited')
  }

  if (!message) {
    return (
      <div className="file-view-error">
        <div className="notification-list">
          <Notification
            type="error"
            content={
              <span>
                {t('access_denied')}: {refreshError}
              </span>
            }
          />
        </div>
      </div>
    )
  }

  return (
    <div className="file-view-error">
      <div className="notification-list">
        <Notification type="error" content={message} />
      </div>
    </div>
  )
}
