import classNames from 'classnames'
import { useTranslation } from 'react-i18next'
import getMeta from '@/utils/meta'
import MaterialIcon from '@/shared/components/material-icon'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import {
  OLDropdown,
  OLDropdownHeader,
  OLDropdownItem,
  OLDropdownMenu,
  OLDropdownToggle,
} from '@/shared/components/ol/ol-dropdown-menu'
import type { ReferencesProvider, SyncOverview } from '../../../types'
import { PROVIDER_LOGOS, PROVIDER_NAMES, PROVIDERS } from './providers'

type SyncStatus =
  | 'connected'
  | 'syncing'
  | 'issue'
  | 'disconnected'
  | 'unselected'

const STATUS_ICONS: Record<SyncStatus, string> = {
  connected: 'check',
  syncing: 'sync',
  issue: 'warning',
  disconnected: 'cloud_off',
  unselected: 'cloud_off',
}

// A provider with nothing ticked is not syncing, so it is not offered a sync
const isOn = (status: SyncStatus) =>
  status !== 'disconnected' && status !== 'unselected'

/** The reference managers this site offers sync for, if any. */
export function useSyncProviders() {
  const { references } = getMeta('ol-ExposedSettings')
  if (!references?.librarySync) return []
  return PROVIDERS.filter(provider => references.providers[provider])
}

function statusOf(
  provider: ReferencesProvider,
  sync: SyncOverview | null
): SyncStatus {
  const references = getMeta('ol-ExposedSettings').references
  const libraries = sync?.providers[provider]?.libraries ?? []
  if (!references?.librarySync || !references.linked[provider]) {
    return 'disconnected'
  }
  // Before the sync is read, or when reading it failed, nothing is known yet
  if (libraries.length === 0) return sync ? 'unselected' : 'disconnected'
  if (sync?.running) return 'syncing'
  if (libraries.some(({ error }) => error)) return 'issue'
  return 'connected'
}

function StatusBadge({
  status,
  icon = STATUS_ICONS[status],
  className,
  children,
}: {
  status: SyncStatus
  icon?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <OLBadge
      bg="light"
      className={classNames(
        'library-sync-status-badge',
        `library-sync-status-badge-${status}`,
        className
      )}
      prepend={<MaterialIcon type={icon} />}
    >
      {children}
    </OLBadge>
  )
}

/** One badge for each reference manager, next to the heading. */
export function SyncStatusBadges({
  sync,
  mobile = false,
}: {
  sync: SyncOverview | null
  mobile?: boolean
}) {
  const { t } = useTranslation()
  const labels: Record<SyncStatus, string> = {
    connected: t('connected'),
    syncing: t('syncing'),
    issue: t('issue_detected'),
    disconnected: t('disconnected'),
    unselected: t(
      'library_sync_no_collection_selected',
      'No collection selected'
    ),
  }
  return (
    <>
      {useSyncProviders().map(provider => {
        const status = statusOf(provider, sync)
        return (
          <OLTooltip
            key={provider}
            id={`library-sync-status-${mobile ? 'mobile-' : ''}${provider}`}
            description={labels[status]}
            overlayProps={{ placement: 'bottom', delay: 100 }}
          >
            <span
              className="d-inline-flex library-sync-status-badge-anchor"
              tabIndex={0}
            >
              <StatusBadge status={status}>
                {PROVIDER_NAMES[provider]}
                <span className="visually-hidden" role="status">
                  {' '}
                  {labels[status]}
                </span>
              </StatusBadge>
            </span>
          </OLTooltip>
        )
      })}
    </>
  )
}

/** Syncs now. Only shown when something is set to sync. */
export function SyncButton({
  sync,
  onSync,
}: {
  sync: SyncOverview | null
  onSync: () => void
}) {
  const { t } = useTranslation()
  const syncing = useSyncProviders().filter(
    provider => isOn(statusOf(provider, sync))
  )
  if (syncing.length === 0) return null
  const running = Boolean(sync?.running)
  const label = running
    ? t('syncing')
    : syncing.length === 1
      ? t(`${syncing[0]}_sync`)
      : t('sync')
  return (
    <OLTooltip
      id="library-sync-button"
      description={label}
      overlayProps={{ placement: 'bottom' }}
    >
      <button
        type="button"
        aria-label={label}
        className="library-sync-button"
        onClick={onSync}
        disabled={running}
      >
        <MaterialIcon
          type="refresh"
          className={classNames({ 'library-sync-spin': running })}
        />
      </button>
    </OLTooltip>
  )
}

/** The gear menu. */
export function SyncSettingsMenu({
  sync,
  onOpenSettings,
}: {
  sync: SyncOverview | null
  onOpenSettings: () => void
}) {
  const { t } = useTranslation()
  const providers = useSyncProviders()
  if (providers.length === 0) return null
  return (
    <OLDropdown align="end" className="library-settings-dropdown">
      <OLDropdownToggle bsPrefix="library-settings-toggle">
        <MaterialIcon
          type="settings"
          accessibilityLabel={t('library_settings')}
        />
      </OLDropdownToggle>
      <OLDropdownMenu className="library-settings-menu">
        <OLDropdownHeader>{t('sync_settings')}</OLDropdownHeader>
        {providers.map(provider => {
          const status = statusOf(provider, sync)
          const Logo = PROVIDER_LOGOS[provider]
          return (
            <li role="none" key={provider}>
              <OLDropdownItem
                as="button"
                leadingIcon={<Logo size={20} />}
                onClick={onOpenSettings}
                disabled={status === 'syncing'}
              >
                {status === 'syncing' ? t('syncing') : t(`${provider}_sync`)}{' '}
                {isOn(status) && (
                  <StatusBadge
                    status="connected"
                    icon="check"
                    className="library-sync-option-badge"
                  >
                    {t('on')}
                  </StatusBadge>
                )}
              </OLDropdownItem>
            </li>
          )
        })}
      </OLDropdownMenu>
    </OLDropdown>
  )
}
