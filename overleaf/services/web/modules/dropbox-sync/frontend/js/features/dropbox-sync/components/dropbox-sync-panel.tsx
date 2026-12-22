import getMeta from '@/utils/meta'
import DropboxLogo from '@/shared/svgs/dropbox-logo'
import CloudSyncIntegration, {
  type CloudSyncProviderUi,
} from '@modules/file-sync/frontend/js/components/cloud-sync-integration'

const dropboxProviderUi: CloudSyncProviderUi = {
  id: 'dropbox',
  label: 'Dropbox',
  enabled: () => Boolean(getMeta('ol-dropboxSyncEnabled')),
  Logo: DropboxLogo,
  messages: t => ({
    tryAgainAt: time =>
      t(
        'dropbox_sync_try_again_at',
        'Dropbox limit reached. Try again at __time__',
        {
          time,
        }
      ),
    syncing: t('dropbox_sync_syncing', 'Syncing...'),
    lastSynced: time =>
      t('dropbox_sync_last_synced', 'Last synced at __time__', { time }),
    notSyncedYet: t('dropbox_sync_not_synced_yet', 'Not synced yet'),
    reconnectRequired: t(
      'dropbox_sync_reconnect_required',
      'Your Dropbox connection has expired. Reconnect to resume syncing.'
    ),
    conflictsSaved: paths =>
      t(
        'dropbox_sync_conflicts_saved',
        'Some files changed on both sides and were not merged. Conflicting files: __paths__',
        { paths }
      ),
    syncNow: t('dropbox_sync_now', 'Sync now'),
    unlink: t('dropbox_sync_unlink', 'Unlink Dropbox'),
  }),
}

export default function DropboxSyncPanel() {
  return <CloudSyncIntegration provider={dropboxProviderUi} />
}
