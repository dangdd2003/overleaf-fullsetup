import { useTranslation } from 'react-i18next'
import MendeleyLogo from '@/shared/svgs/mendeley-logo'
import ProviderIntegrationCard from '../providers/provider-integration-card'

export default function MendeleyIntegrationCard() {
  const { t } = useTranslation()
  return (
    <ProviderIntegrationCard
      provider="mendeley"
      title={t('mendeley')}
      icon={<MendeleyLogo size={24} />}
    />
  )
}
