import { useTranslation } from 'react-i18next'
import MendeleyLogo from '@/shared/svgs/mendeley-logo'
import getMeta from '@/utils/meta'
import ProviderLinkingWidget from '../providers/provider-linking-widget'

// linking-section.tsx uses the export's name as the widget's key
export function MendeleyLinkingWidget() {
  const { t } = useTranslation()
  const { appName } = getMeta('ol-ExposedSettings')

  return (
    <ProviderLinkingWidget
      provider="mendeley"
      logo={<MendeleyLogo />}
      title={t('mendeley')}
      description={t('mendeley_sync_description', { appName })}
      helpPath="https://www.mendeley.com/"
    />
  )
}
