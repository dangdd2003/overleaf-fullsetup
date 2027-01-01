import getMeta from '@/utils/meta'
import CloudSyncIntegration, {
  type CloudSyncProviderUi,
} from '@modules/file-sync/frontend/js/components/cloud-sync-integration'
import NextcloudLogo from './nextcloud-logo'

export const nextcloudProviderUi: CloudSyncProviderUi = {
  id: 'nextcloud',
  label: 'Nextcloud',
  enabled: () => Boolean(getMeta('ol-nextcloudSyncEnabled')),
  switchKey: 'nextcloudSync',
  Logo: NextcloudLogo,
  asksServerUrl: true,
  messages: t => ({
    tryAgainAt: time =>
      t(
        'nextcloud_sync_try_again_at',
        'Nextcloud limit reached. Try again at __time__',
        {
          time,
        }
      ),
  }),
}

export default function NextcloudSyncPanel() {
  return <CloudSyncIntegration provider={nextcloudProviderUi} />
}
