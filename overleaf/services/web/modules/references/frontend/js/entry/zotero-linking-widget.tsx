import { useTranslation } from 'react-i18next'
import ZoteroLogo from '@/shared/svgs/zotero-logo'
import getMeta from '@/utils/meta'
import ProviderLinkingWidget from '../providers/provider-linking-widget'

// linking-section.tsx uses the export's name as the widget's key
export function ZoteroLinkingWidget() {
  const { t } = useTranslation()
  const { appName } = getMeta('ol-ExposedSettings')

  return (
    <ProviderLinkingWidget
      provider="zotero"
      logo={<ZoteroLogo />}
      title={t('zotero')}
      description={t('zotero_sync_description', { appName })}
      helpPath="https://www.zotero.org/"
    />
  )
}
