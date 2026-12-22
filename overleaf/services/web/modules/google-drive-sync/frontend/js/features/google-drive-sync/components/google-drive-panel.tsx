import { useTranslation } from 'react-i18next'
import { useRailContext } from '@/features/ide-react/context/rail-context'
import GoogleDriveLogo from '@/shared/svgs/google-drive-logo'
import getMeta from '@/utils/meta'
import IntegrationCard from '@/features/integrations-panel/integration-card'

export default function GoogleDrivePanel() {
  const googleDriveSyncEnabled = getMeta('ol-googleDriveSyncEnabled')
  const { t } = useTranslation()
  const { setActiveModal } = useRailContext()

  if (!googleDriveSyncEnabled) {
    return null
  }

  return (
    <IntegrationCard
      title={t('google_drive', 'Google Drive')}
      description={t(
        'google_drive_sync_this_project',
        'Synchronize with Google Drive'
      )}
      icon={<GoogleDriveLogo size={24} />}
      showPaywallBadge={false}
      onClick={() => setActiveModal('google-drive')}
    />
  )
}
