import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import Notification from '@/shared/components/notification'
import { useLocation } from '@/shared/hooks/use-location'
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

  // Nothing to link or unlink when an admin turned the integration off
  if (turnedOff && !linked) return null

  const header = (
    <>
      <div>
        <provider.Logo size={40} />
      </div>
      <div className="description-container">
        <div className="title-row">
          <h4>{provider.label}</h4>
        </div>
        <p className="small">
          {t(
            'git_sync_description',
            'With __provider__ Sync you can link your __appName__ projects to __provider__ repositories, create new commits from __appName__, and merge commits from __provider__.',
            { provider: provider.label }
          )}
        </p>
        {linked && status?.username ? (
          <LinkingStatus status="success" description={`@${status.username}`} />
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

  if (!linked) {
    return (
      <div className="settings-widget-container" aria-busy={loading}>
        {header}
        <div>
          {provider.linkUrl ? (
            <OLButton
              variant="secondary"
              href={loading ? undefined : provider.linkUrl}
              disabled={loading}
            >
              {t('git_sync_link_to_provider', 'Link to your __provider__ account', {
                provider: provider.label,
              })}
            </OLButton>
          ) : (
            <GiteaLinkForm provider={provider} disabled={loading} />
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="settings-widget-container" aria-busy={loading}>
      {header}
      <div className="gap-2">
        {status?.reconnectRequired && provider.linkUrl && !turnedOff ? (
          <OLButton
            variant="secondary"
            href={provider.linkUrl}
            disabled={loading}
            className="me-2"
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
    </div>
  )
}

// Server address and access token for providers without OAuth (Gitea).
// The token is write-only: it is cleared after saving and never read back.
function GiteaLinkForm({
  provider,
  disabled,
}: {
  provider: GitProviderUi
  disabled: boolean
}) {
  const { t } = useTranslation()
  const location = useLocation()
  const [serverUrl, setServerUrl] = useState('')
  const [accessToken, setAccessToken] = useState('')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const id = `${provider.id}-link`

  return (
    <form
      className="git-sync-link-form"
      style={{ display: 'grid', gap: '8px' }}
      onSubmit={async e => {
        e.preventDefault()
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
      }}
    >
      <div className="form-group">
        <label htmlFor={`${id}-server`}>
          {t('git_sync_server_address', 'Server address')}
        </label>
        <input
          id={`${id}-server`}
          type="url"
          className="form-control"
          placeholder="https://"
          required
          disabled={disabled}
          value={serverUrl}
          onChange={e => setServerUrl(e.target.value)}
          aria-describedby={`${id}-https-hint`}
        />
        <small id={`${id}-https-hint`} className="form-text">
          {t('git_sync_https_required', 'The server address must start with https://.')}
        </small>
      </div>
      <div className="form-group">
        <label htmlFor={`${id}-token`}>
          {t('git_sync_access_token', 'Access token')}
        </label>
        <input
          id={`${id}-token`}
          type="password"
          className="form-control"
          autoComplete="off"
          required
          disabled={disabled}
          value={accessToken}
          onChange={e => setAccessToken(e.target.value)}
        />
      </div>
      <div>
        <OLButton
          type="submit"
          variant="secondary"
          disabled={disabled || working || !serverUrl || !accessToken}
        >
          {t('git_sync_save_connection', 'Save connection')}
        </OLButton>
      </div>
      {error ? <Notification type="error" content={error} /> : null}
    </form>
  )
}
