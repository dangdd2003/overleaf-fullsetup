import CloudSyncSettingsRow from '@modules/file-sync/frontend/js/components/cloud-sync-settings-row'
import { googleDriveProviderUi } from './google-drive-panel'

export default function GoogleDriveSettingsWidget() {
  return <CloudSyncSettingsRow provider={googleDriveProviderUi} />
}
