import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { IntegrationLinkingWidget } from '@/features/settings/components/linking/integration-widget'
import LinkingStatus from '@/features/settings/components/linking/status'
import { getReferencesAccess, isProviderLinkable } from './references-access'
import type { ReferencesProvider } from '../../../types'

type ProviderLinkingWidgetProps = {
  provider: ReferencesProvider
  logo: ReactNode
  title: string
  description: string
  helpPath: string
}

export default function ProviderLinkingWidget({
  provider,
  logo,
  title,
  description,
  helpPath,
}: ProviderLinkingWidgetProps) {
  const { t } = useTranslation()
  const access = getReferencesAccess()

  if (!access || !isProviderLinkable(access, provider)) {
    return null
  }

  return (
    <IntegrationLinkingWidget
      id={`${provider}-linking`}
      logo={logo}
      title={title}
      description={description}
      helpPath={helpPath}
      hasFeature
      linked={access.linked[provider]}
      statusIndicator={
        access.linked[provider] ? (
          <LinkingStatus status="success" description={t('connected')} />
        ) : null
      }
      linkPath={`/auth/${provider}/oauth`}
      unlinkPath={`/auth/${provider}/unlink`}
      unlinkConfirmationTitle={t('unlink_reference')}
      unlinkConfirmationText={t('unlink_warning_reference')}
    />
  )
}
