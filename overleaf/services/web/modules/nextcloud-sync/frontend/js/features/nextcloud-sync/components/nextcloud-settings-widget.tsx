import CloudSyncSettingsRow from '@modules/file-sync/frontend/js/components/cloud-sync-settings-row'
import { nextcloudProviderUi } from './nextcloud-sync-panel'

export function NextcloudSettingsWidget() {
  return <CloudSyncSettingsRow provider={nextcloudProviderUi} />
}

export default NextcloudSettingsWidget
