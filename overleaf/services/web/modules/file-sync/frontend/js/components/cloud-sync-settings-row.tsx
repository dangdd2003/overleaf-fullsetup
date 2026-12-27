import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import { useHeldSize } from '@/features/settings/hooks/use-held-size'
import getMeta from '@/utils/meta'
import {
  GoogleDriveImportPanel,
  useGoogleDriveImport,
  type ImportJob,
} from '@/features/settings/components/linking/google-drive-import-panel'
import { describeSyncErrorCode } from '@modules/file-sync/frontend/js/cloud-sync-messages'
import { ConfirmActionModal } from '@modules/template-gallery/frontend/js/components/shared/confirm-action-modal'
import CloudSyncStatus, {
  type CloudSyncState,
} from './cloud-sync-status'
import {
  toAccountStatus,
  type AccountStatus,
  type CloudSyncProviderUi,
} from '../cloud-sync-provider'

const STATUS_POLL_MS = 5000
const NEXTCLOUD_POLL_MS = 3000
const SYNC_STATE_BUSY_POLL_MS = 5000
const SYNC_STATE_IDLE_POLL_MS = 30000

// Live state of the projects of a linked account, from our own route
type SyncState = {
  state: 'syncing' | 'error' | 'idle'
  failed: number
  lastSyncedAt?: string | null
  // A newly linked account syncs nothing until the user agrees to it
  awaitingStart?: boolean
}

// Polls every 5 s while a sync runs and every 30 s otherwise, only while the
// page is visible. A failed request leaves the row on its plain account line.
function useSyncState(providerId: string, enabled: boolean) {
  const [syncState, setSyncState] = useState<SyncState | null>(null)
  const [failed, setFailed] = useState(false)
  const busy = syncState?.state === 'syncing'

  const load = useCallback(() => {
    if (document.visibilityState === 'hidden') return
    fetch(`/auth/${providerId}/sync-state`, { credentials: 'same-origin' })
      .then(res => {
        if (!res.ok) throw new Error('sync state failed')
        return res.json()
      })
      .then((data: SyncState) => {
        setSyncState(data)
        setFailed(false)
      })
      .catch(() => setFailed(true))
  }, [providerId])

  useEffect(() => {
    if (!enabled) return
    load()
    const timer = window.setInterval(
      load,
      busy ? SYNC_STATE_BUSY_POLL_MS : SYNC_STATE_IDLE_POLL_MS
    )
    const onVisible = () => {
      if (document.visibilityState === 'visible') load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled, busy, load])

  return { syncState: failed ? null : syncState, reloadSyncState: load }
}

// Loads the account status from our own route. Polls only while a background
// job of this account is running, or while the server address is being linked.
function useCloudAccount(provider: CloudSyncProviderUi, polling: boolean) {
  const [status, setStatus] = useState<AccountStatus | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const base = `/auth/${provider.id}`

  const refresh = useCallback(() => {
    setLoading(true)
    setFailed(false)
    return fetch(`${base}/status`, { credentials: 'same-origin' })
      .then(res => {
        if (!res.ok) throw new Error('status failed')
        return res.json()
      })
      .then(raw => setStatus(toAccountStatus(raw)))
      .catch(() => setFailed(true))
      .finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!polling) return
    const timer = window.setInterval(() => void refresh(), STATUS_POLL_MS)
    return () => window.clearInterval(timer)
  }, [polling, refresh])

  return { status, failed, loading, refresh }
}

export default function CloudSyncSettingsRow({
  provider,
}: {
  provider: CloudSyncProviderUi
}) {
  if (!provider.enabled()) return null
  return <CloudSyncSettingsRowInner provider={provider} />
}

function CloudSyncSettingsRowInner({
  provider,
}: {
  provider: CloudSyncProviderUi
}) {
  const { t } = useTranslation()
  const csrfToken = getMeta('ol-csrfToken')
  const base = `/auth/${provider.id}`
  const [working, setWorking] = useState(false)
  const [showUnlink, setShowUnlink] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [showServerModal, setShowServerModal] = useState(false)
  const [serverUrl, setServerUrl] = useState('')
  const [serverError, setServerError] = useState<string | null>(null)
  const [waitingForLogin, setWaitingForLogin] = useState(false)
  const [showImport, setShowImport] = useState(false)
  // Asked at once after linking, and from the row's link after that
  const [showStart, setShowStart] = useState(
    () =>
      new URLSearchParams(window.location.search).get(provider.id) ===
      'connected'
  )
  const imports = useGoogleDriveImport(provider.id, true, () => {})

  const polling = waitingForLogin || imports.active
  const { status, failed, loading, refresh } = useCloudAccount(provider, polling)
  const { syncState, reloadSyncState } = useSyncState(
    provider.id,
    Boolean(status?.linked)
  )

  // The Nextcloud login page finishes in another tab, so polling its route links the account
  useEffect(() => {
    if (!waitingForLogin) return
    let inFlight = false
    const timer = window.setInterval(async () => {
      if (inFlight) return
      inFlight = true
      try {
        const res = await fetch(`${base}/poll`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'X-Csrf-Token': csrfToken ?? '' },
        })
        const data = res.ok ? await res.json() : null
        if (data?.linked) {
          setWaitingForLogin(false)
          setShowStart(true)
          void refresh()
        }
      } finally {
        inFlight = false
      }
    }, NEXTCLOUD_POLL_MS)
    return () => window.clearInterval(timer)
  }, [waitingForLogin, base, csrfToken, refresh])

  const linkWithServer = async () => {
    setActionError(null)
    setServerError(null)
    setWorking(true)
    try {
      const res = await fetch(`${base}/link`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Csrf-Token': csrfToken ?? '',
        },
        body: JSON.stringify({ serverUrl }),
      })
      if (!res.ok) {
        const { code } = await res.json().catch(() => ({}))
        setServerError(describeServerError(code, t))
        return
      }
      const { loginUrl } = await res.json()
      const url = new URL(loginUrl)
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new Error('invalid login url')
      }
      window.open(url.href, '_blank', 'noopener,noreferrer')
      setShowServerModal(false)
      setWaitingForLogin(true)
    } catch {
      setServerError(t('nextcloud_sync_link_failed', 'Nextcloud could not be linked. Try again.'))
    } finally {
      setWorking(false)
    }
  }

  const unlink = async () => {
    setWorking(true)
    setActionError(null)
    try {
      const res = await fetch(`${base}/unlink`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-Csrf-Token': csrfToken ?? '' },
      })
      if (!res.ok) throw new Error('unlink failed')
      setShowUnlink(false)
      setShowImport(false)
      await refresh()
    } catch {
      setActionError(t('cloud_sync_unlink_failed', 'Failed to unlink __provider__ account', { provider: provider.label }))
      setShowUnlink(false)
    } finally {
      setWorking(false)
    }
  }

  const startSync = async () => {
    setWorking(true)
    setActionError(null)
    try {
      const res = await fetch(`${base}/start-sync`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-Csrf-Token': csrfToken ?? '' },
      })
      if (!res.ok) {
        const { code } = await res.json().catch(() => ({}))
        setActionError(describeSyncErrorCode(code, t, provider.label))
        return
      }
      reloadSyncState()
    } catch {
      setActionError(t('generic_something_went_wrong'))
    } finally {
      setShowStart(false)
      setWorking(false)
    }
  }

  const checking = loading && !status
  const descriptionRef = useHeldSize(`${provider.id}.description`, checking)
  const actionRef = useHeldSize(`${provider.id}.action`, checking)

  if (status?.turnedOff) return null

  const linked = Boolean(status?.linked)
  const reconnect = linked && Boolean(status?.reconnectRequired)
  const awaitingStart =
    linked && !reconnect && Boolean(syncState?.awaitingStart)
  const canLink = !linked || reconnect

  // One status line: syncing, the result of the last run, or the reason it failed
  let state: CloudSyncState = 'ok'
  let statusText: string | null = null
  if (failed) {
    state = 'error'
    statusText = t('generic_something_went_wrong')
  } else if (actionError) {
    state = 'error'
    statusText = actionError
  } else if (waitingForLogin) {
    state = 'syncing'
    statusText = t('nextcloud_sync_waiting', 'Waiting for Nextcloud authorization...')
  } else if (reconnect) {
    state = 'error'
    statusText = describeSyncErrorCode('reconnect_required', t, provider.label)
  } else if (linked) {
    if (syncState?.state === 'syncing') {
      state = 'syncing'
      statusText = t('cloud_sync_state_syncing', 'Syncing your projects…')
    } else if (syncState && syncState.failed > 0) {
      state = 'error'
      statusText = t(
        'cloud_sync_state_failed',
        'Projects that could not sync: __failed__. Open them to see why.',
        { failed: syncState.failed }
      )
    } else if (awaitingStart) {
      state = 'idle'
      statusText = t(
        'cloud_sync_awaiting_start',
        'Linked. Automatic sync of your projects has not been started.'
      )
    } else if (syncState) {
      statusText = t('cloud_sync_state_up_to_date', 'All projects are up to date')
    } else {
      // The sync state route did not answer: show the account only
      state = 'idle'
      statusText = t('cloud_sync_linked_as', 'Linked as __account__', {
        account: status?.username || t('linked_account', 'Linked account'),
      })
    }
  }

  const closeServerModal = () => {
    if (working) return
    setShowServerModal(false)
    setServerError(null)
  }

  return (
    <>
    <div
      className="settings-widget-container"
      data-testid={`${provider.id}-settings-row`}
      aria-busy={checking}
    >
      <div>
        <provider.Logo size={40} />
      </div>
      <div className="description-container" ref={descriptionRef}>
        <div className="title-row">
          <h4 id={`${provider.id}-sync`}>{provider.label}</h4>
        </div>
        <p className="small">
          {t(
            'cloud_sync_description',
            'All projects you own are synced both ways with your __provider__ account automatically.',
            { provider: provider.label }
          )}
        </p>
        <div aria-live="polite">
          {checking ? (
            <span className="visually-hidden">{t('loading_status', 'Loading sync status...')}</span>
          ) : null}
          {statusText ? <CloudSyncStatus state={state} text={statusText} /> : null}
        </div>
        {linked && !reconnect ? (
          <div className="d-flex flex-wrap column-gap-3 row-gap-1 small mt-1">
            {/* Without a sync state the status line already names the account */}
            {syncState && status?.username ? (
              <span className="text-muted text-break" translate="no">
                {status.username}
              </span>
            ) : null}
            {awaitingStart ? (
              <button
                type="button"
                className="btn-link p-0 border-0 bg-transparent"
                onClick={() => setShowStart(true)}
                disabled={working}
              >
                {t('cloud_sync_start', 'Start syncing')}
              </button>
            ) : null}
            <button
              type="button"
              className="btn-link p-0 border-0 bg-transparent"
              onClick={() => setShowImport(show => !show)}
              disabled={working}
              aria-expanded={showImport}
              aria-controls={`${provider.id}-import`}
            >
              {t('cloud_sync_import', 'Import from __provider__', { provider: provider.label })}
            </button>
          </div>
        ) : null}
        {reconnect ? (
          <div className="d-flex flex-wrap gap-3 small mt-1">
            <button
              type="button"
              className="btn-link p-0 border-0 bg-transparent"
              onClick={() => setShowUnlink(true)}
              disabled={working}
            >
              {t('unlink', 'Unlink')}
            </button>
          </div>
        ) : null}
      </div>
      <div ref={actionRef}>
        <Action
          provider={provider}
          loading={checking}
          failed={failed}
          linked={linked}
          reconnect={reconnect}
          canLink={canLink}
          working={working || waitingForLogin}
          onRetry={() => void refresh()}
          onLinkServer={() => setShowServerModal(true)}
          onUnlink={() => setShowUnlink(true)}
        />
      </div>
      {linked && showImport ? (
        <div id={`${provider.id}-import`} className="google-drive-bulk-sync-wrapper">
          <GoogleDriveImportPanel
            providerId={provider.id}
            providerLabel={provider.label}
            job={imports.job}
            onJobChange={imports.applyJob}
            onClose={() => setShowImport(false)}
          />
        </div>
      ) : null}
      <OLModal
        show={showServerModal}
        onHide={closeServerModal}
        aria-labelledby={`${provider.id}-server-title`}
      >
        <form
          noValidate
          onSubmit={event => {
            event.preventDefault()
            if (serverUrl && !working) void linkWithServer()
          }}
        >
          <OLModalHeader>
            <OLModalTitle id={`${provider.id}-server-title`}>
              {t('git_sync_link_to_provider', 'Link to your __provider__ account', {
                provider: provider.label,
              })}
            </OLModalTitle>
          </OLModalHeader>
          <OLModalBody>
            {serverError ? (
              <div className="notification-list">
                <Notification type="error" content={serverError} />
              </div>
            ) : null}
            <OLFormGroup controlId={`${provider.id}-server-url`}>
              <OLFormLabel>{t('nextcloud_sync_server_url', 'Nextcloud server URL')}</OLFormLabel>
              <OLFormControl
                type="url"
                placeholder="https://"
                value={serverUrl}
                onChange={event => setServerUrl(event.target.value)}
              />
            </OLFormGroup>
          </OLModalBody>
          <OLModalFooter>
            <OLButton variant="secondary" onClick={closeServerModal} disabled={working}>
              {t('cancel', 'Cancel')}
            </OLButton>
            <OLButton type="submit" variant="primary" disabled={working || !serverUrl}>
              {reconnect ? t('cloud_sync_reconnect', 'Reconnect') : t('link', 'Link')}
            </OLButton>
          </OLModalFooter>
        </form>
      </OLModal>
      <ConfirmActionModal
        show={showStart && awaitingStart}
        title={t('cloud_sync_start_title', 'Sync all your projects?')}
        body={
          <>
            <p>
              {t(
                'cloud_sync_start_body',
                'All projects you own will be copied to your __provider__ account and kept in sync both ways. New projects are added automatically.',
                { provider: provider.label }
              )}
            </p>
            <p className="mb-0">
              {t(
                'cloud_sync_start_one_by_one',
                'To sync only some of them, cancel and start the sync in each project.'
              )}
            </p>
          </>
        }
        confirmLabel={t('cloud_sync_start', 'Start syncing')}
        variant="primary"
        busy={working}
        onConfirm={() => void startSync()}
        onHide={() => {
          if (!working) setShowStart(false)
        }}
      />
      <OLModal
        show={showUnlink}
        onHide={() => {
          if (!working) setShowUnlink(false)
        }}
        animation
        aria-labelledby={`unlink-${provider.id}-modal-title`}
      >
        <OLModalHeader closeButton>
          <OLModalTitle id={`unlink-${provider.id}-modal-title`} as="h2">
            {t('cloud_sync_unlink_title', 'Unlink __provider__ account', { provider: provider.label })}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <p>
            {t(
              'cloud_sync_unlink_warning',
              'Your projects are disconnected from __provider__ and no longer kept in sync. Their files stay as they are on both sides. Are you sure you want to unlink?',
              { provider: provider.label }
            )}
          </p>
        </OLModalBody>
        <OLModalFooter>
          <OLButton variant="secondary" onClick={() => setShowUnlink(false)} disabled={working}>
            {t('cancel', 'Cancel')}
          </OLButton>
          <OLButton
            variant="danger-ghost"
            onClick={() => void unlink()}
            disabled={working}
            isLoading={working}
            loadingLabel={t('unlinking', 'Unlinking...')}
          >
            {t('unlink', 'Unlink')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
    </div>
    </>
  )
}

// The server address is checked by the server before the login page opens
function describeServerError(code: string | undefined, t: TFunction): string {
  switch (code) {
    case 'invalid_url':
    case 'blocked_address':
      return t('nextcloud_sync_invalid_server', 'This address cannot be used. Enter a public HTTPS address on port 443 or 8443.')
    case 'redirect_refused':
      return t('nextcloud_sync_server_redirects', 'This address redirects to another one. Enter the final address of your Nextcloud server.')
    case 'dns_error':
    case 'connection_failed':
    case 'tls_error':
    case 'timeout':
    case 'provider_unavailable':
      return t('nextcloud_sync_server_unreachable', 'No Nextcloud server was found at this address. Check it and try again.')
    default:
      return t('nextcloud_sync_link_failed', 'Nextcloud could not be linked. Try again.')
  }
}

// The one button on the right of every state
function Action({
  provider,
  loading,
  failed,
  linked,
  reconnect,
  canLink,
  working,
  onRetry,
  onLinkServer,
  onUnlink,
}: {
  provider: CloudSyncProviderUi
  loading: boolean
  failed: boolean
  linked: boolean
  reconnect: boolean
  canLink: boolean
  working: boolean
  onRetry: () => void
  onLinkServer: () => void
  onUnlink: () => void
}): ReactNode {
  const { t } = useTranslation()
  if (failed) {
    return (
      <OLButton variant="secondary" onClick={onRetry}>
        {t('cloud_sync_try_again', 'Try again')}
      </OLButton>
    )
  }
  if (loading) return null
  if (reconnect) {
    return provider.asksServerUrl ? (
      <OLButton variant="secondary" disabled={working} onClick={onLinkServer}>
        {t('cloud_sync_reconnect', 'Reconnect')}
      </OLButton>
    ) : (
      <OLButton variant="secondary" href={`/auth/${provider.id}/oauth`}>
        {t('cloud_sync_reconnect', 'Reconnect')}
      </OLButton>
    )
  }
  if (!linked) {
    if (!canLink) return null
    return provider.asksServerUrl ? (
      <OLButton variant="secondary" disabled={working} onClick={onLinkServer}>
        {t('link', 'Link')}
      </OLButton>
    ) : (
      <OLButton variant="secondary" href={`/auth/${provider.id}/oauth`}>
        {t('link', 'Link')}
      </OLButton>
    )
  }
  return (
    <OLButton variant="danger-ghost" onClick={onUnlink} disabled={working}>
      {t('unlink', 'Unlink')}
    </OLButton>
  )
}
