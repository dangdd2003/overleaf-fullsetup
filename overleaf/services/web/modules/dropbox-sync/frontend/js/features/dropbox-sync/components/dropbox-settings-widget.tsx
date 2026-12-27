import CloudSyncSettingsRow from '@modules/file-sync/frontend/js/components/cloud-sync-settings-row'
import { dropboxProviderUi } from './dropbox-sync-panel'

export function DropboxSettingsWidget() {
  return <CloudSyncSettingsRow provider={dropboxProviderUi} />
}

export default DropboxSettingsWidget
