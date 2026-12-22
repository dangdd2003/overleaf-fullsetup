import { ElementType } from 'react'
import { useTranslation } from 'react-i18next'
import importOverleafModules from '../../../../macros/import-overleaf-module.macro'
import { useSSOContext, SSOSubscription } from '../context/sso-context'
import { SSOLinkingWidget } from './linking/sso-widget'
import { GitTokensWidget } from './linking/git-tokens-widget'
import { GoogleDriveLinkingWidget } from './linking/google-drive-widget'
import getMeta from '../../../utils/meta'
import { useBroadcastUser } from '@/shared/hooks/user-channel/use-broadcast-user'
import Notification from '@/shared/components/notification'

const availableIntegrationLinkingWidgets = importOverleafModules(
  'integrationLinkingWidgets'
) as any[]
const availableReferenceLinkingWidgets = importOverleafModules(
  'referenceLinkingWidgets'
) as any[]
const availableLangFeedbackLinkingWidgets = importOverleafModules(
  'langFeedbackLinkingWidgets'
) as any[]

function LinkingSection() {
  useBroadcastUser()
  const { t } = useTranslation()
  const { subscriptions } = useSSOContext()
  const ssoErrorMessage = getMeta('ol-ssoErrorMessage')
  const cannotUseAi = getMeta('ol-cannot-use-ai')
  const projectSyncSuccessMessage = getMeta('ol-projectSyncSuccessMessage')
  const projectSyncErrorMessage = getMeta('ol-projectSyncErrorMessage')
  const referenceLinkingSuccessMessage = getMeta(
    'ol-referenceLinkingSuccessMessage'
  )
  const referenceLinkingErrorMessage = getMeta(
    'ol-referenceLinkingErrorMessage'
  )

  // hide linking widgets in CI
  const integrationLinkingWidgets = getMeta('ol-hideLinkingWidgets')
    ? []
    : availableIntegrationLinkingWidgets
  const referenceLinkingWidgets = getMeta('ol-hideLinkingWidgets')
    ? []
    : availableReferenceLinkingWidgets
  const langFeedbackLinkingWidgets = getMeta('ol-hideLinkingWidgets')
    ? []
    : availableLangFeedbackLinkingWidgets

  const oauth2ServerComponents = importOverleafModules('oauth2Server') as {
    import: { default: ElementType }
    path: string
  }[]

  const gitBridgeEnabled = Boolean(getMeta('ol-gitBridgeEnabled'))
  const googleDriveSyncEnabled = Boolean(getMeta('ol-googleDriveSyncEnabled'))
  const mcpEnabled = Boolean(getMeta('ol-mcpEnabled'))
  const githubSyncEnabled = Boolean(getMeta('ol-githubSyncEnabled'))
  const aiAssistEnabled = Boolean(getMeta('ol-aiAssistEnabled'))

  const renderSyncSection =
    getMeta('ol-isSaas') ||
    gitBridgeEnabled ||
    googleDriveSyncEnabled ||
    mcpEnabled ||
    getMeta('ol-gitlabSyncEnabled') ||
    getMeta('ol-giteaSyncEnabled') ||
    getMeta('ol-dropboxSyncEnabled') ||
    getMeta('ol-nextcloudSyncEnabled') ||
    githubSyncEnabled

  const allIntegrationLinkingWidgets = integrationLinkingWidgets.concat(
    oauth2ServerComponents
  )

  const showGitTokensWidget = gitBridgeEnabled || mcpEnabled

  const haslangFeedbackLinkingWidgets =
    langFeedbackLinkingWidgets.length &&
    !cannotUseAi &&
    (aiAssistEnabled || getMeta('ol-isSaas'))
  const hasIntegrationLinkingSection =
    renderSyncSection &&
    (allIntegrationLinkingWidgets.length > 0 ||
      googleDriveSyncEnabled ||
      showGitTokensWidget)
  const referencesAccess = getMeta('ol-ExposedSettings').references
  const hasReferencesLinkingSection =
    referenceLinkingWidgets.length > 0 &&
    Boolean(
      referencesAccess?.providers.zotero || referencesAccess?.providers.mendeley
    )

  // Filter out SSO providers that are not allowed to be linked by
  // managed users. Allow unlinking them if they are already linked.
  const hideGoogleSSO = getMeta('ol-cannot-link-google-sso')
  const hideOtherThirdPartySSO = getMeta('ol-cannot-link-other-third-party-sso')

  for (const providerId in subscriptions) {
    const isLinked = subscriptions[providerId].linked
    if (providerId === 'google') {
      if (hideGoogleSSO && !isLinked) {
        delete subscriptions[providerId]
      }
    } else {
      if (hideOtherThirdPartySSO && !isLinked) {
        delete subscriptions[providerId]
      }
    }
  }

  const hasSSOLinkingSection = Object.keys(subscriptions).length > 0

  if (
    !haslangFeedbackLinkingWidgets &&
    !hasIntegrationLinkingSection &&
    !hasReferencesLinkingSection &&
    !hasSSOLinkingSection
  ) {
    return null
  }

  return (
    <>
      {haslangFeedbackLinkingWidgets ? (
        <>
          <h3 id="language-feedback">{t('ai_features')}</h3>
          {langFeedbackLinkingWidgets.map(
            ({ import: { default: widget }, path }, widgetIndex) => (
              <ModuleLinkingWidget
                key={path}
                ModuleComponent={widget}
                isLast={widgetIndex === langFeedbackLinkingWidgets.length - 1}
              />
            )
          )}
        </>
      ) : null}
      {hasIntegrationLinkingSection ? (
        <>
          <h3 id="project-sync">{t('project_synchronisation')}</h3>
          {projectSyncSuccessMessage ? (
            <div className="notification-list">
              <Notification
                type="success"
                content={projectSyncSuccessMessage}
              />
            </div>
          ) : null}
          {projectSyncErrorMessage ? (
            <Notification type="error" content={projectSyncErrorMessage} />
          ) : null}
          <div className="settings-widgets-container">
            {googleDriveSyncEnabled && (
              <>
                <GoogleDriveLinkingWidget />
                {(showGitTokensWidget ||
                  allIntegrationLinkingWidgets.length > 0) && <hr />}
              </>
            )}
            {showGitTokensWidget && (
              <>
                <GitTokensWidget />
                {allIntegrationLinkingWidgets.length > 0 && <hr />}
              </>
            )}
            {allIntegrationLinkingWidgets.map(
              ({ import: importObject }, widgetIndex) => (
                <ModuleLinkingWidget
                  key={Object.keys(importObject)[0]}
                  ModuleComponent={Object.values(importObject)[0]}
                  isLast={
                    widgetIndex === allIntegrationLinkingWidgets.length - 1
                  }
                />
              )
            )}
          </div>
        </>
      ) : null}
      {hasReferencesLinkingSection ? (
        <>
          <h3 id="references">{t('reference_managers')}</h3>
          {referenceLinkingSuccessMessage ? (
            <div className="notification-list">
              <Notification
                type="success"
                content={referenceLinkingSuccessMessage}
              />
            </div>
          ) : null}
          {referenceLinkingErrorMessage ? (
            <div className="notification-list">
              <Notification
                type="error"
                content={referenceLinkingErrorMessage}
              />
            </div>
          ) : null}
          <div className="settings-widgets-container">
            {referenceLinkingWidgets.map(
              ({ import: importObject }, widgetIndex) => (
                <ModuleLinkingWidget
                  key={Object.keys(importObject)[0]}
                  ModuleComponent={Object.values(importObject)[0]}
                  isLast={widgetIndex === referenceLinkingWidgets.length - 1}
                />
              )
            )}
          </div>
        </>
      ) : null}
      {hasSSOLinkingSection ? (
        <>
          <h3 id="linked-accounts">{t('linked_accounts')}</h3>
          {ssoErrorMessage ? (
            <div className="notification-list">
              <Notification
                type="error"
                content={`${t('sso_link_error')}: ${ssoErrorMessage}`}
              />
            </div>
          ) : null}
          <div className="settings-widgets-container">
            {Object.values(subscriptions).map(
              (subscription, subscriptionIndex) => (
                <SSOLinkingWidgetContainer
                  key={subscription.providerId}
                  subscription={subscription}
                  isLast={
                    subscriptionIndex === Object.keys(subscriptions).length - 1
                  }
                />
              )
            )}
          </div>
        </>
      ) : null}
      {haslangFeedbackLinkingWidgets ||
      hasIntegrationLinkingSection ||
      hasReferencesLinkingSection ||
      hasSSOLinkingSection ? (
        <hr />
      ) : null}
    </>
  )
}

type LinkingWidgetProps = {
  ModuleComponent: any
  isLast: boolean
}

function ModuleLinkingWidget({ ModuleComponent, isLast }: LinkingWidgetProps) {
  return (
    <>
      <ModuleComponent />
      {isLast ? null : <hr />}
    </>
  )
}

type SSOLinkingWidgetContainerProps = {
  subscription: SSOSubscription
  isLast: boolean
}

function SSOLinkingWidgetContainer({
  subscription,
  isLast,
}: SSOLinkingWidgetContainerProps) {
  const { t } = useTranslation()
  const { unlink } = useSSOContext()

  let description = ''
  switch (subscription.providerId) {
    case 'collabratec':
      description = t('linked_collabratec_description')
      break
    case 'google':
      description = `${t('login_with_service', {
        service: subscription.provider.name,
      })}.`
      break
    case 'orcid':
      description = t('oauth_orcid_description')
      break
  }

  return (
    <>
      <SSOLinkingWidget
        providerId={subscription.providerId}
        title={subscription.provider.name}
        description={description}
        helpPath={subscription.provider.descriptionOptions?.link}
        linked={subscription.linked}
        linkPath={subscription.provider.linkPath}
        onUnlink={() => unlink(subscription.providerId)}
      />
      {isLast ? null : <hr />}
    </>
  )
}

export default LinkingSection
