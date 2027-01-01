import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'
import Notification from '@/shared/components/notification'
import getMeta from '@/utils/meta'
import MaterialIcon from '@/shared/components/material-icon'
import { Trans } from 'react-i18next'
import OLButton from '@/shared/components/ol/ol-button'
import { useEditorContext } from '@/shared/context/editor-context'
import IntegrationCard from '@/features/integrations-panel/integration-card'
import IntegrationModal, {
  AccountSettingsButton,
} from '@/features/integrations-panel/integration-modal'
import { getSyncAccess } from '@/features/integrations-panel/sync-access'
import {
  describeSyncErrorCode,
  describeSyncWarning,
  folderDisplayPath,
  formatSyncTime,
  type SyncWarning,
} from '@modules/file-sync/frontend/js/cloud-sync-messages'
import type { CloudSyncProviderUi } from '../cloud-sync-provider'
import CloudSyncStatus, { type CloudSyncState } from './cloud-sync-status'

export type { CloudSyncProviderUi } from '../cloud-sync-provider'

type SyncError = { code?: string; retryAt?: string }

// Project status route. Collaborators read the first group, the owner gets the rest.
type ProjectSyncStatus = {
  linked: boolean
  // The owner stopped the sync of this project; the account stays linked
  stopped?: boolean
  isOwner?: boolean
  syncState?: 'idle' | 'syncing' | 'error'
  lastSyncedAt?: string | null
  lastError?: SyncError | null
  warnings?: SyncWarning[]
  conflicts?: { path: string; copyPath: string }[]
  folder?: string | null
  folderUrl?: string | null
  canSync?: boolean
  canUnlink?: boolean
  reconnectRequired?: boolean
  turnedOff?: boolean
}

// Enforced at render time, like the GitHub panel: slot registrations resolve at build time
export default function CloudSyncIntegration({
  provider,
}: {
  provider: CloudSyncProviderUi
}) {
  if (!provider.enabled() || getSyncAccess(provider.switchKey).turnedOff) {
    return null
  }
  return <CloudSyncIntegrationInner provider={provider} />
}

function CloudSyncIntegrationInner({
  provider,
}: {
  provider: CloudSyncProviderUi
}) {
  const { t } = useTranslation()
  const text = provider.messages(t)
  const projectId = getMeta('ol-project_id')
  const csrfToken = getMeta('ol-csrfToken')
  const { isProjectOwner } = useEditorContext()
  const base = `/project/${projectId}/${provider.id}`

  const [show, setShow] = useState(false)
  const [status, setStatus] = useState<ProjectSyncStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [statusFailed, setStatusFailed] = useState(false)
  const [action, setAction] = useState<'sync' | 'unlink' | 'dismiss' | null>(
    null
  )
  const [syncResult, setSyncResult] = useState<string | null>(null)
  const [confirmUnlink, setConfirmUnlink] = useState(false)
  const [actionError, setActionError] = useActionNotice()

  const refresh = useCallback(() => {
    if (!projectId) return
    setLoading(true)
    setStatusFailed(false)
    fetch(`${base}/status`, { credentials: 'same-origin' })
      .then(res => {
        if (!res.ok) throw new Error('Status request failed')
        return res.json()
      })
      .then(setStatus)
      .catch(() => setStatusFailed(true))
      .finally(() => setLoading(false))
  }, [base, projectId])

  useEffect(() => {
    refresh()
  }, [refresh])

  // Our own status route only, and only while the window is open and a sync runs
  const syncing = status?.syncState === 'syncing' || action === 'sync'
  useEffect(() => {
    if (!show || !syncing) return
    const timer = window.setInterval(refresh, 3000)
    return () => window.clearInterval(timer)
  }, [show, syncing, refresh])

  // Linking happens in another tab: pick up the new state when the user returns
  useEffect(() => {
    if (!show || status?.linked) return
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [show, status?.linked, refresh])

  const describeSyncError = ({ code, retryAt }: SyncError) => {
    if (code === 'rate_limited' && retryAt) {
      return text.tryAgainAt(formatSyncTime(retryAt))
    }
    return describeSyncErrorCode(code, t, provider.label)
  }

  const post = (path: string) =>
    fetch(`${base}/${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Csrf-Token': csrfToken ?? '' },
    })

  const syncNow = async () => {
    if (!projectId) return
    setAction('sync')
    setActionError(null)
    setSyncResult(null)
    try {
      const res = await post('sync')
      if (res.ok) {
        setSyncResult(t('cloud_sync_started', 'Sync started. Changes will appear shortly.'))
      } else {
        setActionError(describeSyncError(await res.json().catch(() => ({}))))
      }
    } catch {
      setActionError(t('sync_failed'))
    } finally {
      setAction(null)
      refresh()
    }
  }

  // Returns true when the project was unlinked
  const unlink = async (): Promise<boolean> => {
    if (!projectId) return false
    setAction('unlink')
    setActionError(null)
    setSyncResult(null)
    let ok = false
    try {
      const res = await post('unlink')
      if (res.ok) {
        ok = true
      } else {
        const data = await res.json().catch(() => ({}))
        setActionError(
          data?.code === 'busy'
            ? t('git_sync_busy')
            : t('generic_something_went_wrong')
        )
      }
    } catch {
      setActionError(t('generic_something_went_wrong'))
    } finally {
      setAction(null)
      refresh()
    }
    return ok
  }

  const dismissConflicts = async () => {
    if (!projectId) return
    setAction('dismiss')
    setActionError(null)
    try {
      const res = await post('conflicts/dismiss')
      if (!res.ok) setActionError(t('dismiss_conflicts_failed'))
    } catch {
      setActionError(t('dismiss_conflicts_failed'))
    } finally {
      setAction(null)
      refresh()
    }
  }

  const open = () => {
    setShow(true)
    refresh()
  }

  const close = () => {
    setShow(false)
    setConfirmUnlink(false)
    setActionError(null)
    setSyncResult(null)
  }

  // Turned off after the page loaded
  if (status?.turnedOff) return null

  const busy = action !== null
  const isOwner = Boolean(isProjectOwner ?? status?.isOwner)
  const linked = Boolean(status?.linked)
  const reconnect = Boolean(linked && status?.reconnectRequired)
  const canSync = Boolean(status?.canSync) && isOwner
  const conflicts = status?.conflicts ?? []
  const warnings = status?.warnings ?? []

  // The one status line: checking, syncing, up to date, or the reason it failed
  let lineState: CloudSyncState = 'ok'
  let lineText = ''
  if (statusFailed) {
    lineState = 'error'
    lineText = t('generic_something_went_wrong')
  } else if (!status) {
    lineState = 'checking'
    lineText = t('loading_status', 'Loading sync status...')
  } else if (syncing) {
    lineState = 'syncing'
    lineText = t('syncing', 'Syncing...')
  } else if (status.lastError) {
    lineState = 'error'
    lineText = describeSyncError(status.lastError)
  } else if (status.lastSyncedAt) {
    lineText = `${t('up_to_date', 'Up to date')} (${t('last_synced', 'Last synced')}: ${formatSyncTime(status.lastSyncedAt)})`
  } else if (linked) {
    lineState = 'idle'
    lineText = t(
      'integration_never_synced',
      "This project hasn't been synced with __provider__ yet.",
      { provider: provider.label }
    )
  }

  const errorNotice = actionError ? (
    <div className="my-3">
      <Notification type="error" content={actionError} />
    </div>
  ) : null

  let body
  let actions

  if (confirmUnlink && isOwner && linked) {
    body = (
      <>
        <p className="integration-modal-description">
          {t(
            'integration_unlink_project_warning',
            'This project will stop syncing with __provider__. Your files stay as they are.',
            { provider: provider.label }
          )}
        </p>
        {errorNotice}
        <div className="d-flex flex-wrap gap-2">
          <OLButton variant="secondary" onClick={() => setConfirmUnlink(false)}>
            {t('cancel', 'Cancel')}
          </OLButton>
          <OLButton
            variant="danger"
            disabled={busy}
            onClick={async () => {
              if (await unlink()) setConfirmUnlink(false)
            }}
          >
            {t('sync_management_stop', 'Stop syncing')}
          </OLButton>
        </div>
      </>
    )
  } else if (!status && !statusFailed) {
    body = (
      <div aria-live="polite" className="integration-modal-status">
        <CloudSyncStatus state={lineState} text={lineText} />
      </div>
    )
  } else if (!linked) {
    // Not syncing: say so. The owner starts it again here, or links the account first.
    const accountLinked = !status?.reconnectRequired
    actions = isOwner ? (
      accountLinked && canSync ? (
        <OLButton
          variant="primary"
          disabled={busy}
          isLoading={action === 'sync'}
          onClick={() => void syncNow()}
        >
          {t('cloud_sync_start', 'Start syncing')}
        </OLButton>
      ) : (
        <AccountSettingsButton section="project-sync" />
      )
    ) : null
    body = (
      <>
        <p className="integration-modal-description">
          {isOwner && !accountLinked
            ? t(
                'integration_link_account_in_settings',
                'Link your __provider__ account in Account settings to use it with this project.',
                { provider: provider.label }
              )
            : isOwner && status?.stopped
            ? t(
                'cloud_sync_stopped',
                'You stopped syncing this project with __provider__.',
                { provider: provider.label }
              )
            : isOwner
            ? t(
                'cloud_sync_not_synced',
                "This project isn't synced with __provider__.",
                { provider: provider.label }
              )
            : t(
                'cloud_sync_not_linked_collaborator',
                'This project is not synced with __provider__. The project owner can set it up.',
                { provider: provider.label }
              )}
        </p>
        {actions ? <div className="my-3">{actions}</div> : null}
        {syncResult ? (
          <div className="my-3">
            <Notification type="success" content={syncResult} />
          </div>
        ) : null}
        {errorNotice}
      </>
    )
  } else {
    // The footer button only where it is the main action; a synced project uses the link below
    actions = reconnect ? (
      <AccountSettingsButton section="project-sync" />
    ) : canSync && status?.lastError?.code === 'folder_missing' ? (
      <OLButton
        variant="primary"
        className="google-drive-sync-btn"
        disabled={busy || syncing}
        isLoading={action === 'sync'}
        loadingLabel={t('syncing', 'Syncing...')}
        onClick={() => void syncNow()}
      >
        {t('cloud_sync_recreate_folder', 'Create folder again')}
      </OLButton>
    ) : canSync && !status?.lastSyncedAt ? (
      <OLButton
        variant="primary"
        className="google-drive-sync-btn"
        disabled={busy || syncing}
        isLoading={action === 'sync'}
        loadingLabel={t('syncing', 'Syncing...')}
        onClick={() => void syncNow()}
      >
        {t('cloud_sync_start', 'Start syncing')}
      </OLButton>
    ) : null
    body = (
      <>
        {/* 1. Where the project lives */}
        {status?.folder ? (
          <p className="integration-modal-description">
            {t('cloud_sync_folder_line', 'This project is in your __provider__ folder at', {
              provider: provider.label,
            })}{' '}
            {/^https?:\/\//.test(status.folderUrl ?? '') ? (
              <a
                href={status.folderUrl ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
                translate="no"
              >
                {folderDisplayPath(provider.id, status.folder, status.folderUrl)}
              </a>
            ) : (
              <span translate="no">
                {folderDisplayPath(provider.id, status.folder, status.folderUrl)}
              </span>
            )}
            .
          </p>
        ) : null}

        {/* 2. What a viewer may do, as the backend allows it */}
        {!isOwner ? (
          <div className="my-3">
            <Notification
              type="info"
              content={t(
                'cloud_sync_viewer_info',
                'Only the project owner can sync this project or unlink it. You can see its status here.'
              )}
            />
          </div>
        ) : null}

        {/* 3. Status line */}
        <div aria-live="polite" className="integration-modal-status">
          <CloudSyncStatus state={lineState} text={lineText} />
        </div>

        {actions ? <div className="my-3">{actions}</div> : null}
        {reconnect ? (
          <div className="my-3">
            <Notification
              type="warning"
              content={describeSyncErrorCode('reconnect_required', t, provider.label)}
            />
          </div>
        ) : null}
        {/* 4. Conflicts, skipped files and errors, only when there are any */}
        {conflicts.length > 0 ? (
          <div className="my-3">
            <Notification
              type="warning"
              content={
                <>
                  <div>
                    <strong>{t('conflict_warning_title', 'Conflicts detected')}:</strong>{' '}
                    <span>
                      {t(
                        'integration_conflicts_kept',
                        'These files changed on both sides. Both versions were kept.'
                      )}
                    </span>
                  </div>
                  <ul className="mb-2 mt-2 ps-3 small">
                    {conflicts.map(({ path, copyPath }) => (
                      <li key={copyPath}>{`${path} → ${copyPath}`}</li>
                    ))}
                  </ul>
                  {isOwner ? (
                    <OLButton
                      variant="secondary"
                      size="sm"
                      onClick={() => void dismissConflicts()}
                      disabled={busy}
                      isLoading={action === 'dismiss'}
                    >
                      {t('dismiss_conflicts', 'Dismiss conflicts')}
                    </OLButton>
                  ) : null}
                </>
              }
            />
          </div>
        ) : null}
        {warnings.length > 0 ? (
          <div className="my-3">
            <Notification
              type="warning"
              content={
                <>
                  <strong>{t('skipped_files_title', 'Some files were not synced')}:</strong>
                  <ul className="mb-0 mt-2 ps-3 small">
                    {warnings.map((warning, index) => (
                      <li key={index}>{describeSyncWarning(warning, t)}</li>
                    ))}
                  </ul>
                </>
              }
            />
          </div>
        ) : null}

        {/* 5. Help line and the result of a manual sync */}
        {isOwner && canSync && !actions ? (
          <p className="integration-modal-description small mt-3">
            <Trans
              i18nKey="cloud_sync_help"
              defaults="Changes not appearing in __provider__? Please wait a few minutes. If they still don't appear, you can <0>sync this project now</0>."
              values={{ provider: provider.label }}
              components={[
                <button
                  type="button"
                  className="btn-link p-0 border-0 bg-transparent"
                  onClick={() => void syncNow()}
                  disabled={busy}
                />,
              ]}
            />
          </p>
        ) : null}
        {syncResult ? (
          <div className="my-3">
            <Notification type="success" content={syncResult} />
          </div>
        ) : null}
        {isOwner && status?.canUnlink ? (
          <p className="small mt-3 mb-0">
            <button
              type="button"
              className="btn-link p-0 border-0 bg-transparent"
              disabled={busy}
              onClick={() => setConfirmUnlink(true)}
            >
              {t('cloud_sync_stop_project', 'Stop syncing this project')}
            </button>
          </p>
        ) : null}
        {errorNotice}
      </>
    )
  }

  return (
    <>
      <IntegrationCard
        title={provider.label}
        description={t(
          'integration_sync_folder_description',
          'Sync this project with a __provider__ folder.',
          { provider: provider.label }
        )}
        icon={<provider.Logo size={24} />}
        onClick={open}
        showPaywallBadge={false}
      />
      <IntegrationModal
        id={`${provider.id}-sync`}
        show={show}
        onHide={close}
        icon={<provider.Logo size={24} />}
        title={t('cloud_sync_window_title', 'Sync with __provider__', { provider: provider.label })}
      >
        {body}
      </IntegrationModal>
    </>
  )
}
