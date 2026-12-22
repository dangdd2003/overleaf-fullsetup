import { ElementType } from 'react'
import importOverleafModules from '../../../macros/import-overleaf-module.macro'
import { useTranslation } from 'react-i18next'
import RailPanelHeader from '@/features/ide-react/components/rail/rail-panel-header'
import { useRailContext } from '@/features/ide-react/context/rail-context'
import GitLogoOrange from '@/shared/svgs/git-logo-orange'
import getMeta from '@/utils/meta'
import IntegrationCard from '@/features/integrations-panel/integration-card'

const integrationPanelComponents = importOverleafModules(
  'integrationPanelComponents'
) as { import: { default: ElementType }; path: string }[]

export default function IntegrationsPanel() {
  const { t } = useTranslation()
  const { setActiveModal } = useRailContext()
  const gitBridgeEnabled = getMeta('ol-gitBridgeEnabled')

  return (
    <div className="integrations-panel">
      <RailPanelHeader title={t('integrations', 'Integrations')} />
      {integrationPanelComponents.map(
        ({ import: { default: Component }, path }) => (
          <Component key={path} />
        )
      )}
      {gitBridgeEnabled && (
        <IntegrationCard
          title={t('git', 'Git')}
          description={t('git_clone_this_project', 'Git clone this project.')}
          icon={<GitLogoOrange size={24} />}
          showPaywallBadge={false}
          onClick={() => setActiveModal('git-bridge')}
        />
      )}
    </div>
  )
}
