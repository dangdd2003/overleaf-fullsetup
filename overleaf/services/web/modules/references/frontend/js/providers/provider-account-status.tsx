import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import OLButton from '@/shared/components/ol/ol-button'
import { dispatchOpenRailModal } from '@/features/ide-react/context/rail-context'
import { useUserSettingsContext } from '@/shared/context/user-settings-context'
import getMeta from '@/utils/meta'
import CloudSyncStatus from '@modules/file-sync/frontend/js/components/cloud-sync-status'
import { formatSyncTime } from '@modules/file-sync/frontend/js/cloud-sync-messages'
import type { ProviderStatus, ReferencesProvider } from '../../../types'
import { providerErrorMessage } from './library-load-error'
import { getReferencesAccess, searchedProviders } from './references-access'
import type { ProviderAccount } from './use-provider-status'

function statusMessage(
  t: TFunction,
  provider: ReferencesProvider,
  title: string,
  state: ProviderStatus['state']
) {
  switch (state) {
    case 'ok':
      return t('connected')
    case 'no_library_access':
      return t('reference_manager_no_library_access', { provider: title })
    case 'provider_error':
      return t('library_sync_provider_error', { provider: title })
    default:
      return providerErrorMessage(t, provider, { data: { error: state } })
  }
}

/** What the window of a linked account shows: its state, then what it is used for. */
export default function ProviderAccountStatus({
  provider,
  title,
  account,
  onLeave,
}: {
  provider: ReferencesProvider
  title: string
  account: ProviderAccount
  onLeave: () => void
}) {
  const { t } = useTranslation()
  const { userSettings } = useUserSettingsContext()
  const { status, loading, refresh } = account
  const access = getReferencesAccess()
  const checking = loading || !status

  return (
    <>
      <div className="integration-modal-status" aria-live="polite">
        <CloudSyncStatus
          state={checking ? 'checking' : status.state === 'ok' ? 'ok' : 'error'}
          text={
            checking
              ? t('loading_status')
              : statusMessage(t, provider, title, status.state)
          }
        />
        <OLButton
          variant="link"
          size="sm"
          className="ms-auto flex-shrink-0"
          disabled={checking}
          onClick={refresh}
        >
          {t('refresh')}
        </OLButton>
      </div>
      <dl className="integration-modal-details">
        {status?.username && (
          <Detail label={t('linked_account')}>
            <span translate="no">{status.username}</span>
          </Detail>
        )}
        {status?.itemCount !== undefined && (
          <Detail label={t('references_in_provider', { provider: title })}>
            {status.itemCount.toLocaleString(
              getMeta('ol-i18n')?.currentLangCode ?? 'en'
            )}
          </Detail>
        )}
        {access?.liveReferenceSearch && (
          <Detail
            label={t('live_reference_search')}
            action={
              <OLButton
                variant="link"
                size="sm"
                onClick={() => {
                  onLeave()
                  dispatchOpenRailModal('reference-search')
                }}
              >
                {t('settings')}
              </OLButton>
            }
          >
            {searchedProviders(userSettings).includes(provider)
              ? t('on')
              : t('off')}
          </Detail>
        )}
        {access?.librarySync && (
          <LibrarySyncDetail provider={provider} account={account} />
        )}
      </dl>
      <p className="integration-modal-description small mb-0">
        {t(
          'cite_a_reference_from_your_reference_manager_to_automatically_add_it_to_your_bib_file'
        )}
      </p>
    </>
  )
}

function LibrarySyncDetail({
  provider,
  account: { sync, status, syncNow },
}: {
  provider: ReferencesProvider
  account: ProviderAccount
}) {
  const { t } = useTranslation()
  if (!sync) return null
  const libraries = sync.providers[provider]?.libraries ?? []
  const on = libraries.length > 0
  const error = libraries.find(library => library.error)?.error
  const last = libraries
    .map(({ lastSyncedAt }) => lastSyncedAt)
    .filter(date => date !== null)
    .sort()
    .at(-1)

  let text
  if (!on) text = t('library_sync_no_collection_selected')
  else if (sync.running) text = t('syncing')
  else if (error === 'library_full') text = t('library_sync_select_fewer')
  else if (error) text = t('sync_failed')
  else if (last) text = `${t('last_synced')}: ${formatSyncTime(last)}`

  return (
    <Detail
      label={provider === 'zotero' ? t('zotero_sync') : t('mendeley_sync')}
      action={
        on && error !== 'library_full' ? (
          <OLButton
            variant="link"
            size="sm"
            disabled={sync.running || status?.state !== 'ok'}
            onClick={syncNow}
          >
            {t('sync_now')}
          </OLButton>
        ) : (
          <OLButton
            variant="link"
            size="sm"
            href="/library"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('sync_settings')}
          </OLButton>
        )
      }
    >
      {text}
    </Detail>
  )
}

function Detail({
  label,
  action,
  children,
}: {
  label: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="integration-modal-detail">
      <dt>{label}</dt>
      <dd>
        <span>{children}</span>
        {action}
      </dd>
    </div>
  )
}
