import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormText from '@/shared/components/ol/ol-form-text'
import Notification from '@/shared/components/notification'
import { useLocation } from '@/shared/hooks/use-location'
import { useHeldSize } from '@/features/settings/hooks/use-held-size'
import LinkingStatus from '@/features/settings/components/linking/status'
import type { GitAccountStatus, GitProviderUi } from '../types/git-sync-types'
import {
  describeGitSyncError,
  gitSyncRequest,
  isReconnectError,
} from '../utils/git-sync-request'

type Props = { provider: GitProviderUi }

export default function GitSettingsWidget({ provider }: Props) {
  if (!provider.enabled()) return null
  return <GitSettingsWidgetInner provider={provider} />
}

function GitSettingsWidgetInner({ provider }: Props) {
  const { t } = useTranslation()
  const location = useLocation()
  // null until the first status response, so locked controls render disabled from the first frame.
  const [status, setStatus] = useState<GitAccountStatus | null>(null)
  const [showUnlinkModal, setShowUnlinkModal] = useState(false)
  const [showServerModal, setShowServerModal] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(() => {
    const result = new URLSearchParams(window.location.search).get(provider.id)
    if (result === 'not_configured') {
      return t(
        'account_linking_not_configured',
        'Linking __provider__ is not set up on this site. Please contact the administrator.',
        { provider: provider.label }
      )
    }
    // Set by the OAuth callback when linking failed or was cancelled
    return result === 'error'
      ? t('git_sync_link_failed', '__provider__ could not be linked. Try again.', {
          provider: provider.label,
        })
      : null
  })

  useEffect(() => {
    gitSyncRequest<GitAccountStatus>(`/auth/${provider.id}/status`)
      .then(setStatus)
      .catch(() => setStatus({ linked: false }))
  }, [provider.id])

  const handleUnlink = useCallback(async () => {
    setWorking(true)
    setError(null)
    try {
      await gitSyncRequest(`/auth/${provider.id}/unlink`, { method: 'POST' })
      location.reload()
    } catch (err) {
      setError(describeGitSyncError(err, t, provider))
    } finally {
      setWorking(false)
    }
  }, [location, provider, t])

  const loading = status === null
  const linked = Boolean(status?.linked)
  const turnedOff = Boolean(status?.turnedOff)

  const descriptionRef = useHeldSize(`${provider.id}.description`, loading)
  const actionRef = useHeldSize(`${provider.id}.action`, loading)

  // Without an OAuth app the account is linked with a server and a token
  const oauthUrl = status?.oauthUnavailable ? undefined : provider.linkUrl

  const titleId = `${provider.id}-sync`
  const linkId = `${provider.id}-link`

  // Nothing to link or unlink when an admin turned the integration off
  if (turnedOff && !linked) return null

  const header = (
    <>
      <div>
        <provider.Logo size={40} />
      </div>
      <div className="description-container" ref={descriptionRef}>
        <div className="title-row">
          <h4 id={titleId}>{provider.label}</h4>
        </div>
        <p className="small">
          {t(
            'git_sync_description',
            'With __provider__ Sync you can link your __appName__ projects to __provider__ repositories, create new commits from __appName__, and merge commits from __provider__.',
            { provider: provider.label }
          )}
          {!linked && oauthUrl && provider.ownServer ? (
            <>
              {' '}
              <button
                type="button"
                className="btn-link p-0 border-0 bg-transparent"
                onClick={() => setShowServerModal(true)}
                disabled={loading}
              >
                {t('git_sync_own_server', 'Use your own __provider__ server', {
                  provider: provider.label,
                })}
              </button>
            </>
          ) : null}
        </p>
        {linked && (status?.username || !status?.reconnectRequired) ? (
          <LinkingStatus
            status="success"
            description={
              status?.username ? `@${status.username}` : t('connected', 'Connected')
            }
          />
        ) : null}
        {linked && status?.serverUrl ? (
          <p className="small text-muted">{status.serverUrl}</p>
        ) : null}
        {status?.reconnectRequired ? (
          <Notification
            type="warning"
            content={t('git_sync_reconnect_required', 'Your __provider__ link needs to be renewed.', {
              provider: provider.label,
            })}
          />
        ) : null}
        {error ? <Notification type="error" content={error} /> : null}
      </div>
    </>
  )

  const serverModal = (
    <ServerLinkModal
      provider={provider}
      // The saved server, or the cloud address when there is no sign-in
      initialUrl={
        status?.serverUrl ??
        (status?.oauthUnavailable ? provider.cloudUrl : undefined)
      }
      show={showServerModal}
      onHide={() => setShowServerModal(false)}
    />
  )

  if (!linked) {
    return (
      <div className="settings-widget-container" aria-busy={loading}>
        {header}
        <div ref={actionRef}>
          <OLButton
            id={linkId}
            variant="secondary"
            href={loading ? undefined : oauthUrl}
            onClick={oauthUrl ? undefined : () => setShowServerModal(true)}
            disabled={loading}
            aria-labelledby={`${linkId} ${titleId}`}
          >
            {t('link', 'Link')}
          </OLButton>
        </div>
        {serverModal}
      </div>
    )
  }

  return (
    <div className="settings-widget-container" aria-busy={loading}>
      {header}
      <div className="gap-2" ref={actionRef}>
        {status?.reconnectRequired && !turnedOff ? (
          <OLButton
            variant="secondary"
            href={status.serverUrl ? undefined : oauthUrl}
            onClick={
              oauthUrl && !status.serverUrl
                ? undefined
                : () => setShowServerModal(true)
            }
            disabled={loading}
          >
            {t('git_sync_reconnect', 'Reconnect __provider__', { provider: provider.label })}
          </OLButton>
        ) : null}
        <OLButton variant="danger-ghost" onClick={() => setShowUnlinkModal(true)}>
          {t('unlink', 'Unlink')}
        </OLButton>
      </div>
      <OLModal
        show={showUnlinkModal}
        onHide={() => setShowUnlinkModal(false)}
        aria-labelledby={`${provider.id}-unlink-account-title`}
      >
        <OLModalHeader>
          <OLModalTitle id={`${provider.id}-unlink-account-title`}>
            {t('git_sync_unlink_account', 'Unlink __provider__ account', {
              provider: provider.label,
            })}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <p>
            {t(
              'git_sync_unlink_account_warning',
              'Syncing will pause until you link your __provider__ account again. Your project connections are kept and syncing resumes after you link again. Are you sure you want to unlink?',
              { provider: provider.label }
            )}
          </p>
        </OLModalBody>
        <OLModalFooter>
          <OLButton variant="secondary" onClick={() => setShowUnlinkModal(false)}>
            {t('cancel', 'Cancel')}
          </OLButton>
          <OLButton variant="danger-ghost" onClick={handleUnlink} disabled={working}>
            {t('unlink', 'Unlink')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
      {serverModal}
    </div>
  )
}

// Server address and access token, to link a server of the user's choice.
// The token is write-only: it is cleared after saving and never read back.
function ServerLinkModal({
  provider,
  initialUrl = '',
  show,
  onHide,
}: {
  provider: GitProviderUi
  initialUrl?: string
  show: boolean
  onHide: () => void
}) {
  const { t } = useTranslation()
  const location = useLocation()
  // null until the user edits, as the prefill can arrive after mounting
  const [editedUrl, setServerUrl] = useState<string | null>(null)
  const serverUrl = editedUrl ?? initialUrl
  const [accessToken, setAccessToken] = useState('')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const id = `${provider.id}-server-link`

  const handleHide = () => {
    if (working) return
    setAccessToken('')
    setError(null)
    onHide()
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setWorking(true)
    setError(null)
    try {
      await gitSyncRequest(`/auth/${provider.id}/link`, {
        method: 'POST',
        body: { serverUrl, accessToken },
      })
      setAccessToken('')
      location.reload()
    } catch (err) {
      setAccessToken('')
      setError(
        isReconnectError(err)
          ? t('git_sync_link_failed', '__provider__ could not be linked. Try again.', {
              provider: provider.label,
            })
          : describeGitSyncError(err, t, provider)
      )
    } finally {
      setWorking(false)
    }
  }

  return (
    <OLModal show={show} onHide={handleHide} aria-labelledby={`${id}-title`}>
      <form onSubmit={handleSubmit}>
        <OLModalHeader>
          <OLModalTitle id={`${id}-title`}>
            {t('git_sync_link_to_provider', 'Link to your __provider__ account', {
              provider: provider.label,
            })}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          {error ? (
            <div className="notification-list">
              <Notification type="error" content={error} />
            </div>
          ) : null}
          <OLFormGroup controlId={`${id}-address`}>
            <OLFormLabel>
              {t('git_sync_server_address', 'Server address')}
            </OLFormLabel>
            <OLFormControl
              type="url"
              placeholder="https://"
              required
              value={serverUrl}
              onChange={e => setServerUrl(e.target.value)}
              aria-describedby={`${id}-address-hint`}
            />
            <OLFormText id={`${id}-address-hint`}>
              {t(
                'git_sync_server_address_hint',
                'Use __example__ or the address of your own server. It must be a public https:// address on port 443.',
                { example: provider.cloudUrl }
              )}
            </OLFormText>
          </OLFormGroup>
          <OLFormGroup controlId={`${id}-token`}>
            <OLFormLabel>{t('git_sync_access_token', 'Access token')}</OLFormLabel>
            <OLFormControl
              type="password"
              autoComplete="off"
              required
              value={accessToken}
              onChange={e => setAccessToken(e.target.value)}
              aria-describedby={`${id}-token-hint`}
            />
            <OLFormText id={`${id}-token-hint`}>
              {t('git_sync_token_scopes', 'The token needs these permissions: __scopes__', {
                scopes: provider.tokenScopes?.join(', '),
              })}
            </OLFormText>
          </OLFormGroup>
        </OLModalBody>
        <OLModalFooter>
          <OLButton variant="secondary" onClick={handleHide} disabled={working}>
            {t('cancel', 'Cancel')}
          </OLButton>
          <OLButton
            type="submit"
            variant="primary"
            disabled={working || !serverUrl || !accessToken}
          >
            {t('git_sync_save_connection', 'Save connection')}
          </OLButton>
        </OLModalFooter>
      </form>
    </OLModal>
  )
}
