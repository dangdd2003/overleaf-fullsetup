import { useTranslation } from 'react-i18next'
import { useRailContext } from '@/features/ide-react/context/rail-context'
import GitLogoOrange from '@/shared/svgs/git-logo-orange'
import getMeta from '@/utils/meta'
import IntegrationCard from '@/features/integrations-panel/integration-card'

export default function GitIntegrationCard() {
  const { t } = useTranslation()
  const { setActiveModal } = useRailContext()

  if (!getMeta('ol-gitBridgeEnabled')) return null

  return (
    <IntegrationCard
      title={t('git', 'Git')}
      description={t('git_clone_this_project', 'Git clone this project.')}
      icon={<GitLogoOrange size={24} />}
      showPaywallBadge={false}
      onClick={() => setActiveModal('git-bridge')}
    />
  )
}
