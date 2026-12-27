import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import IntegrationCard from '@/features/integrations-panel/integration-card'
import IntegrationModal, {
  AccountSettingsButton,
} from '@/features/integrations-panel/integration-modal'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import getMeta from '@/utils/meta'
import { getReferencesAccess, isProviderLinkable } from './references-access'
import ProviderAccountStatus from './provider-account-status'
import { needsRelink, useProviderStatus } from './use-provider-status'
import type { ReferencesProvider } from '../../../types'

type ProviderIntegrationCardProps = {
  provider: ReferencesProvider
  title: string
  icon: ReactNode
}

// Linking is managed in Account Settings. The row opens a modal that shows
// how the linked account is doing and lets the user link it again or unlink it.
export default function ProviderIntegrationCard({
  provider,
  title,
  icon,
}: ProviderIntegrationCardProps) {
  if (!isProviderLinkable(getReferencesAccess(), provider)) {
    return null
  }
  return (
    <ProviderIntegrationCardInner
      provider={provider}
      title={title}
      icon={icon}
    />
  )
}

function ProviderIntegrationCardInner({
  provider,
  title,
  icon,
}: ProviderIntegrationCardProps) {
  const { t } = useTranslation()
  const [show, setShow] = useState(false)
  const account = useProviderStatus(provider, show)
  const { linked } = account
  const [confirmUnlink, setConfirmUnlink] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  const close = useCallback(() => {
    setShow(false)
    setConfirmUnlink(false)
    setError(false)
  }, [])

  const unlink = useCallback(async () => {
    setBusy(true)
    setError(false)
    try {
      const res = await fetch(`/auth/${provider}/unlink`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-Csrf-Token': getMeta('ol-csrfToken') ?? '',
        },
      })
      if (!res.ok) throw new Error(`Unlink failed: ${res.status}`)
      account.setUnlinked()
      setConfirmUnlink(false)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }, [account, provider])

  let body
  let actions
  let secondaryAction
  let footer

  if (confirmUnlink) {
    body = (
      <>
        {error && (
          <Notification
            type="error"
            content={t('generic_something_went_wrong')}
          />
        )}
        <div className="integration-modal-section">
          <div className="integration-modal-section-title">
            {t('unlink_reference')}
          </div>
          <p className="integration-modal-description">
            {t('unlink_warning_reference')}
          </p>
        </div>
      </>
    )
    footer = (
      <>
        <OLButton variant="secondary" onClick={() => setConfirmUnlink(false)}>
          {t('cancel')}
        </OLButton>
        <OLButton variant="danger" disabled={busy} onClick={unlink}>
          {t('unlink')}
        </OLButton>
      </>
    )
  } else if (linked) {
    body = (
      <>
        {error && (
          <Notification
            type="error"
            content={t('generic_something_went_wrong')}
          />
        )}
        <ProviderAccountStatus
          provider={provider}
          title={title}
          account={account}
          onLeave={close}
        />
      </>
    )
    if (needsRelink(account.status)) {
      // In a new tab, like Account settings, to keep the editor open
      actions = (
        <OLButton
          variant="primary"
          href={`/auth/${provider}/oauth`}
          target="_blank"
          rel="noopener noreferrer"
          trailingIcon="open_in_new"
        >
          {t('relink_your_account')}
        </OLButton>
      )
    }
    secondaryAction = (
      <OLButton variant="danger-ghost" onClick={() => setConfirmUnlink(true)}>
        {t('unlink')}
      </OLButton>
    )
  } else {
    body = (
      <p className="integration-modal-description">
        {t(
          'integration_link_account_in_settings',
          'Link your __provider__ account in Account settings to use it with this project.',
          { provider: title }
        )}
      </p>
    )
    actions = <AccountSettingsButton section="references" />
  }

  return (
    <>
      <IntegrationCard
        title={title}
        description={t('cite_directly_or_import_references')}
        icon={icon}
        showPaywallBadge={false}
        onClick={() => setShow(true)}
      />
      <IntegrationModal
        id={`${provider}-references`}
        show={show}
        onHide={close}
        icon={icon}
        title={title}
        actions={actions}
        secondaryAction={secondaryAction}
        footer={footer}
      >
        {body}
      </IntegrationModal>
    </>
  )
}
