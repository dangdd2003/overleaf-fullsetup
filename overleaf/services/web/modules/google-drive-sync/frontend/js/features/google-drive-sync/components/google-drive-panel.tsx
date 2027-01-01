import getMeta from '@/utils/meta'
import GoogleDriveLogo from '@/shared/svgs/google-drive-logo'
import CloudSyncIntegration, {
  type CloudSyncProviderUi,
} from '@modules/file-sync/frontend/js/components/cloud-sync-integration'

export const googleDriveProviderUi: CloudSyncProviderUi = {
  id: 'google-drive',
  label: 'Google Drive',
  enabled: () => Boolean(getMeta('ol-googleDriveSyncEnabled')),
  switchKey: 'googleDrive',
  Logo: GoogleDriveLogo,
  messages: t => ({
    tryAgainAt: time =>
      t('git_sync_rate_limited_until', '__provider__ rate limit reached. Try again at __time__.', {
        provider: 'Google Drive',
        time,
      }),
  }),
}

export default function GoogleDrivePanel() {
  return <CloudSyncIntegration provider={googleDriveProviderUi} />
}
