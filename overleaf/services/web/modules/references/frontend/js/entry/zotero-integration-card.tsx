import { useTranslation } from 'react-i18next'
import ZoteroLogo from '@/shared/svgs/zotero-logo'
import ProviderIntegrationCard from '../providers/provider-integration-card'

export default function ZoteroIntegrationCard() {
  const { t } = useTranslation()
  return (
    <ProviderIntegrationCard
      provider="zotero"
      title={t('zotero')}
      icon={<ZoteroLogo size={24} />}
    />
  )
}
