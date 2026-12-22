import { DomainInfo } from './input'
import { Trans, useTranslation } from 'react-i18next'

type SSOLinkingInfoProps = {
  domainInfo: DomainInfo
}

function SsoLinkingInfoGroup({ domainInfo }: SSOLinkingInfoProps) {
  const { t } = useTranslation()

  if (!domainInfo.group.ssoConfig) {
    return
  }

  const institutionName =
    domainInfo.group.teamName || domainInfo.university.name

  return (
    <>
      <p>
        <Trans
          i18nKey="to_add_email_accounts_need_to_be_linked_2"
          components={[<strong />]} // eslint-disable-line react/jsx-key
          values={{ institutionName }}
          shouldUnescape
          tOptions={{ interpolation: { escapeValue: true } }}
        />
      </p>

      <p>{t('feature_currently_unavailable')}</p>
    </>
  )
}

export default SsoLinkingInfoGroup
