import getMeta from '@/utils/meta'
import DropboxLogo from '@/shared/svgs/dropbox-logo'
import CloudSyncIntegration, {
  type CloudSyncProviderUi,
} from '@modules/file-sync/frontend/js/components/cloud-sync-integration'

export const dropboxProviderUi: CloudSyncProviderUi = {
  id: 'dropbox',
  label: 'Dropbox',
  enabled: () => Boolean(getMeta('ol-dropboxSyncEnabled')),
  switchKey: 'dropboxSync',
  Logo: DropboxLogo,
  messages: t => ({
    tryAgainAt: time =>
      t('dropbox_sync_try_again_at', 'Dropbox limit reached. Try again at __time__', {
        time,
      }),
  }),
}

export default function DropboxSyncPanel() {
  return <CloudSyncIntegration provider={dropboxProviderUi} />
}
