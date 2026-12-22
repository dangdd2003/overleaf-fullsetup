import getMeta from '@/utils/meta'
import CloudSyncIntegration, {
  type CloudSyncProviderUi,
} from '@modules/file-sync/frontend/js/components/cloud-sync-integration'
import NextcloudLogo from './nextcloud-logo'

const nextcloudProviderUi: CloudSyncProviderUi = {
  id: 'nextcloud',
  label: 'Nextcloud',
  enabled: () => Boolean(getMeta('ol-nextcloudSyncEnabled')),
  Logo: NextcloudLogo,
  messages: t => ({
    tryAgainAt: time =>
      t(
        'nextcloud_sync_try_again_at',
        'Nextcloud limit reached. Try again at __time__',
        {
          time,
        }
      ),
    syncing: t('nextcloud_sync_syncing', 'Syncing...'),
    lastSynced: time =>
      t('nextcloud_sync_last_synced', 'Last synced at __time__', { time }),
    notSyncedYet: t('nextcloud_sync_not_synced_yet', 'Not synced yet'),
    reconnectRequired: t(
      'nextcloud_sync_reconnect_required',
      'Your Nextcloud connection has expired. Reconnect to resume syncing.'
    ),
    conflictsSaved: paths =>
      t(
        'nextcloud_sync_conflicts_saved',
        'Some files changed on both sides and were not merged. Conflicting files: __paths__',
        { paths }
      ),
    syncNow: t('nextcloud_sync_now', 'Sync now'),
    unlink: t('nextcloud_sync_unlink', 'Unlink Nextcloud'),
  }),
}

export default function NextcloudSyncPanel() {
  return <CloudSyncIntegration provider={nextcloudProviderUi} />
}
