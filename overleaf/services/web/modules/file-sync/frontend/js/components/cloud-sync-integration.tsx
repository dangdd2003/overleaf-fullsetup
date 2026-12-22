import { useEffect, useState } from 'react'
import type { ComponentType } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'
import Notification from '@/shared/components/notification'
import getMeta from '@/utils/meta'
import OLButton from '@/shared/components/ol/ol-button'
import { useEditorContext } from '@/shared/context/editor-context'
import IntegrationCard from '@/features/integrations-panel/integration-card'
import IntegrationModal, {
  AccountSettingsButton,
} from '@/features/integrations-panel/integration-modal'
import {
  describeSyncWarning,
  formatSyncTime,
  type SyncWarning,
} from '@modules/file-sync/frontend/js/cloud-sync-messages'

export type CloudSyncProviderUi = {
  id: 'dropbox' | 'nextcloud'
  label: string
  enabled: () => boolean
  Logo: ComponentType<{ size?: number }>
  messages: (t: TFunction) => {
    tryAgainAt: (time: string) => string
    syncing: string
    lastSynced: (time: string) => string
    notSyncedYet: string
    reconnectRequired: string
    conflictsSaved: (paths: string) => string
    syncNow: string
    unlink: string
  }
}

type SyncError = { code?: string; retryAt?: string }

type ProjectSyncStatus = {
  linked: boolean
  folder?: string
  syncState?: 'idle' | 'syncing' | 'conflict' | 'error'
  lastSyncedAt?: string | null
  warnings?: SyncWarning[]
  conflicts?: { path: string; copyPath: string }[]
  lastError?: SyncError | null
  // An admin switched this integration off for the account
  turnedOff?: boolean
  reconnectRequired?: boolean
  canSync?: boolean
}

// Enforced at render time, like the GitHub panel: slot registrations resolve at build time
export default function CloudSyncIntegration({
  provider,
}: {
  provider: CloudSyncProviderUi
}) {
  if (!provider.enabled()) return null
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
  const [busy, setBusy] = useState(false)
  const [confirmUnlink, setConfirmUnlink] = useState(false)
  const [actionError, setActionError] = useActionNotice()

  const refresh = () => {
    if (!projectId) return
    fetch(`${base}/status`, { credentials: 'same-origin' })
      .then(res => (res.ok ? res.json() : { linked: false }))
      .then(setStatus)
      .catch(() => setStatus({ linked: false }))
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, projectId])

  const describeSyncError = ({ code, retryAt }: SyncError) => {
    if (code === 'rate_limited' && retryAt) {
      return text.tryAgainAt(formatSyncTime(retryAt))
    }
    if (code === 'busy') return t('git_sync_busy')
    return t('sync_failed')
  }

  const post = (path: string) =>
    fetch(`${base}/${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Csrf-Token': csrfToken ?? '' },
    })

  const syncNow = async () => {
    if (!projectId) return
    setBusy(true)
    setActionError(null)
    try {
      const res = await post('sync')
      if (!res.ok) {
        setActionError(describeSyncError(await res.json().catch(() => ({}))))
      }
    } catch {
      setActionError(t('sync_failed'))
    } finally {
      setBusy(false)
      refresh()
    }
  }

  // Returns true when the project was unlinked
  const unlink = async (): Promise<boolean> => {
    if (!projectId) return false
    setBusy(true)
    setActionError(null)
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
      setBusy(false)
      refresh()
    }
    return ok
  }

  const open = () => {
    setShow(true)
    refresh()
  }

  const close = () => {
    setShow(false)
    setConfirmUnlink(false)
    setActionError(null)
  }

  if (!status || status.turnedOff) return null

  const isOwner = Boolean(isProjectOwner)
  const linked = Boolean(status.linked)
  const syncLocked = !isOwner || status.canSync === false
  const syncing = status.syncState === 'syncing' || busy

  const statusText = syncing
    ? text.syncing
    : status.lastSyncedAt
      ? text.lastSynced(formatSyncTime(status.lastSyncedAt))
      : text.notSyncedYet

  const messageNotice = actionError ? (
    <Notification type="error" content={actionError} />
  ) : null

  let body
  let actions
  let secondaryAction
  let footer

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
        {messageNotice}
      </>
    )
    footer = (
      <>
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
          {t('unlink', 'Unlink')}
        </OLButton>
      </>
    )
  } else if (!isOwner) {
    body = (
      <p className="integration-modal-description">
        {t(
          'integration_owner_only',
          'Only the project owner can set up __provider__ for this project.',
          { provider: provider.label }
        )}
      </p>
    )
  } else if (!linked) {
    body = (
      <p className="integration-modal-description">
        {t(
          'integration_link_account_in_settings',
          'Link your __provider__ account in Account settings to use it with this project.',
          { provider: provider.label }
        )}
      </p>
    )
    actions = <AccountSettingsButton section="project-sync" />
  } else {
    const reconnect = Boolean(status.reconnectRequired)
    body = (
      <>
        <div className="integration-modal-section">
          {status.folder ? (
            <div className="integration-modal-section-title" translate="no">
              {status.folder}
            </div>
          ) : null}
          <p className="integration-modal-description" aria-live="polite">
            {statusText}
          </p>
        </div>
        {reconnect ? (
          <Notification type="warning" content={text.reconnectRequired} />
        ) : null}
        {(status.warnings ?? []).map((warning, index) => (
          <Notification
            key={index}
            type="warning"
            content={describeSyncWarning(warning, t)}
          />
        ))}
        {(status.conflicts ?? []).length > 0 ? (
          <Notification
            type="warning"
            content={text.conflictsSaved(
              (status.conflicts ?? []).map(c => c.copyPath).join(', ')
            )}
          />
        ) : null}
        {actionError ? (
          messageNotice
        ) : status.lastError && !syncing && !reconnect ? (
          <Notification
            type="error"
            content={describeSyncError(status.lastError)}
          />
        ) : null}
      </>
    )
    secondaryAction = status.folder ? (
      <OLButton
        variant="danger-ghost"
        disabled={busy}
        onClick={() => setConfirmUnlink(true)}
      >
        {text.unlink}
      </OLButton>
    ) : null
    actions = reconnect ? (
      <AccountSettingsButton section="project-sync" />
    ) : (
      <OLButton
        variant="primary"
        disabled={syncLocked || syncing}
        onClick={() => void syncNow()}
      >
        {text.syncNow}
      </OLButton>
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
        showPaywallBadge={false}
        onClick={open}
      />
      <IntegrationModal
        id={`${provider.id}-sync`}
        show={show}
        onHide={close}
        icon={<provider.Logo size={24} />}
        title={provider.label}
        actions={actions}
        secondaryAction={secondaryAction}
        footer={footer}
      >
        {body}
      </IntegrationModal>
    </>
  )
}
