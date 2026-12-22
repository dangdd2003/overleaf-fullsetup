import { useAutoDismiss, ACTION_NOTICE_MS } from '@/shared/hooks/use-auto-dismiss'
import { useState, useCallback, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import MaterialIcon from '@/shared/components/material-icon'
import GoogleDriveLogo from '@/shared/svgs/google-drive-logo'
import { useProjectContext } from '@/shared/context/project-context'
import { useRailContext } from '@/features/ide-react/context/rail-context'
import getMeta from '@/utils/meta'
import IntegrationModal, {
  AccountSettingsButton,
} from '@/features/integrations-panel/integration-modal'

export interface GoogleDriveConflict {
  path: string
  conflictPath: string
  detectedAt?: string
}

export interface GoogleDriveStatus {
  linked?: boolean
  driveFolderId?: string | null
  folderName?: string | null
  folderUrl?: string | null
  syncStatus?: 'idle' | 'syncing' | 'error' | 'unlinked' | 'up_to_date' | string
  lastSyncedAt?: string | Date | null
  lastManualSyncAt?: string | Date | null
  lastError?: string | null
  isSyncing?: boolean
  fileCount?: number
  conflicts?: Array<GoogleDriveConflict> | Array<any> | boolean
  syncSuspended?: boolean
  suspendReason?: string
  // A site admin turned Google Drive off for the credential holder or project owner
  turnedOff?: boolean
  skippedFiles?: Array<{ path: string; reason: string }>
}

const MANUAL_SYNC_COOLDOWN_MS = 60000

function secondsRemaining(lastManualSyncAt?: string | Date | null): number {
  if (!lastManualSyncAt) return 0
  const lastSyncTime = new Date(lastManualSyncAt).getTime()
  if (isNaN(lastSyncTime)) return 0
  const elapsedMs = Date.now() - lastSyncTime
  return Math.max(0, Math.ceil((MANUAL_SYNC_COOLDOWN_MS - elapsedMs) / 1000))
}

export type GoogleDriveModalProps = {
  show: boolean
  onHide?: () => void
}

function formatDate(dateInput?: string | Date | null): string {
  if (!dateInput) return ''
  const date = new Date(dateInput)
  if (isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export default function GoogleDriveModal({
  show,
  onHide,
}: GoogleDriveModalProps) {
  const { t } = useTranslation()
  const { project, projectId: ctxProjectId } = useProjectContext()
  const { setActiveModal } = useRailContext()

  const [status, setStatus] = useState<GoogleDriveStatus | null>(null)
  const [loading, setLoading] = useState<boolean>(false)
  const [syncing, setSyncing] = useState<boolean>(false)
  const [dismissing, setDismissing] = useState<boolean>(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  useAutoDismiss(Boolean(actionError), () => setActionError(null), ACTION_NOTICE_MS, actionError)
  const [cooldownSecondsLeft, setCooldownSecondsLeft] = useState<number>(0)

  const projectId = project?._id || ctxProjectId || ''

  const handleClose = useCallback(() => {
    setActionError(null)
    if (onHide) {
      onHide()
    } else {
      setActiveModal(null)
    }
  }, [onHide, setActiveModal])

  const fetchStatus = useCallback(async () => {
    if (!projectId) return
    setLoading(true)
    setStatusError(null)
    try {
      const res = await fetch(`/project/${projectId}/google-drive/status`)
      if (res.ok) {
        const data = await res.json()
        setStatus(data)
        setCooldownSecondsLeft(secondsRemaining(data?.lastManualSyncAt))
      } else {
        const errData = await res.json().catch(() => ({}))
        setStatusError(
          errData.message ||
            t(
              'failed_to_fetch_status',
              'Failed to fetch Google Drive sync status'
            )
        )
      }
    } catch (err: any) {
      setStatusError(
        err?.message ||
          t(
            'failed_to_fetch_status',
            'Failed to fetch Google Drive sync status'
          )
      )
    } finally {
      setLoading(false)
    }
  }, [projectId, t])

  useEffect(() => {
    if (show && projectId) {
      fetchStatus()
    } else {
      setActionError(null)
    }
  }, [show, projectId, fetchStatus])

  // Ticks the cooldown countdown down to zero once a second while it's active.
  useEffect(() => {
    if (cooldownSecondsLeft <= 0) return
    const intervalId = setInterval(() => {
      setCooldownSecondsLeft(prev => Math.max(0, prev - 1))
    }, 1000)
    return () => clearInterval(intervalId)
  }, [cooldownSecondsLeft])

  const handleSyncNow = useCallback(async () => {
    if (!projectId || syncing || cooldownSecondsLeft > 0) return
    setSyncing(true)
    setActionError(null)
    try {
      const csrfToken =
        (typeof window !== 'undefined' && (window as any).csrfToken) ||
        getMeta('ol-csrfToken') ||
        ''
      const res = await fetch(`/project/${projectId}/google-drive/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Csrf-Token': csrfToken,
        },
      })
      if (res.ok) {
        await fetchStatus()
      } else {
        const errData = await res.json().catch(() => ({}))
        if (res.status === 429 && errData.retryAfterSeconds) {
          setCooldownSecondsLeft(errData.retryAfterSeconds)
        }
        setActionError(
          errData.message ||
            t('sync_failed', 'Failed to sync project with Google Drive')
        )
      }
    } catch (err: any) {
      setActionError(
        err?.message ||
          t('sync_failed', 'Failed to sync project with Google Drive')
      )
    } finally {
      setSyncing(false)
    }
  }, [projectId, syncing, cooldownSecondsLeft, fetchStatus, t])

  const handleDismissConflicts = useCallback(async () => {
    if (!projectId || dismissing) return
    setDismissing(true)
    setActionError(null)
    try {
      const csrfToken =
        (typeof window !== 'undefined' && (window as any).csrfToken) ||
        getMeta('ol-csrfToken') ||
        ''
      const res = await fetch(
        `/project/${projectId}/google-drive/conflicts/dismiss`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Csrf-Token': csrfToken,
          },
        }
      )
      if (res.ok) {
        const data = await res.json()
        setStatus(data)
      } else {
        const errData = await res.json().catch(() => ({}))
        setActionError(
          errData.message ||
            t('dismiss_conflicts_failed', 'Failed to dismiss conflicts')
        )
      }
    } catch (err: any) {
      setActionError(
        err?.message ||
          t('dismiss_conflicts_failed', 'Failed to dismiss conflicts')
      )
    } finally {
      setDismissing(false)
    }
  }, [projectId, dismissing, t])

  const turnedOff = Boolean(status?.turnedOff)
  const isUnlinked = !status?.linked || status?.syncStatus === 'unlinked'
  const isSyncInProgress =
    syncing || status?.isSyncing || status?.syncStatus === 'syncing'
  const isErrorState =
    Boolean(status?.lastError) ||
    status?.syncStatus === 'error' ||
    Boolean(statusError || actionError)
  const neverSynced =
    !isUnlinked && !isSyncInProgress && !isErrorState && !status?.lastSyncedAt
  const isUpToDate =
    !isUnlinked &&
    !isSyncInProgress &&
    !isErrorState &&
    !neverSynced &&
    (status?.syncStatus === 'idle' ||
      status?.syncStatus === 'up_to_date' ||
      status?.linked)

  const hasConflicts =
    Boolean(status?.conflicts) &&
    (Array.isArray(status?.conflicts) ? status.conflicts.length > 0 : true)

  const skippedFiles = status?.skippedFiles || []

  const reasonLabel = (reason: string) =>
    reason === 'not_syncable'
      ? t('skipped_reason_not_syncable', 'Too large, or a Google Docs file')
      : reason === 'moved_outside_project'
        ? t('skipped_reason_moved_outside_project', 'Moved out of the project folder')
        : t('skipped_reason_invalid_name', 'The name cannot be used in Overleaf')

  const folderUrl =
    status?.folderUrl ||
    (status?.driveFolderId
      ? `https://drive.google.com/drive/folders/${status.driveFolderId}`
      : null)

  return (
    <IntegrationModal
      id="google-drive"
      show={show}
      onHide={handleClose}
      icon={<GoogleDriveLogo size={24} />}
      title={t('google_drive_sync_title', 'Google Drive')}
      actions={
        status && isUnlinked ? (
          <AccountSettingsButton section="project-sync" />
        ) : turnedOff ? null : (
          <OLButton
            variant="primary"
            className="google-drive-sync-btn"
            onClick={handleSyncNow}
            disabled={
              syncing ||
              loading ||
              isSyncInProgress ||
              Boolean(status?.syncSuspended) ||
              cooldownSecondsLeft > 0
            }
            isLoading={syncing}
            loadingLabel={t('syncing', 'Syncing...')}
            data-testid="sync-now-button"
            aria-label={t('sync_now', 'Sync now')}
          >
            {cooldownSecondsLeft > 0
              ? `${t('sync_now', 'Sync now')} (${cooldownSecondsLeft}s)`
              : t('sync_now', 'Sync now')}
          </OLButton>
        )
      }
    >
      <p className="integration-modal-description">
        {t(
          'google_drive_modal_desc',
          'Synchronize this project with your Google Drive folder.'
        )}
      </p>

      {/* Loading status */}
      {loading && !status && (
        <div
          className="integration-modal-status"
          data-testid="google-drive-loading-status"
        >
          <OLSpinner size="sm" />
          <span>{t('loading_status', 'Loading sync status...')}</span>
        </div>
      )}

      {/* Unlinked State */}
      {!loading && !statusError && isUnlinked && (
        <div className="my-3" data-testid="google-drive-unlinked-status">
          <Notification
            type="info"
            content={
              <p className="mb-0">
                {t(
                  'google_drive_not_linked',
                  'Not linked to Google Drive. Link your account in Account Settings.'
                )}
              </p>
            }
          />
        </div>
      )}

      {/* Sync in progress */}
      {!loading && !isUnlinked && isSyncInProgress && (
        <div
          className="integration-modal-status"
          data-testid="google-drive-syncing-status"
        >
          <OLSpinner size="sm" />
          <span>{t('syncing', 'Syncing...')}</span>
        </div>
      )}

      {/* Turned off by a site admin */}
      {!loading && turnedOff && (
        <div className="my-3" data-testid="google-drive-turned-off-status">
          <Notification
            type="info"
            content={t(
              'feature_currently_unavailable',
              'This feature is currently unavailable.'
            )}
          />
        </div>
      )}

      {/* Never synced yet notice */}
      {!loading && !turnedOff && neverSynced && (
        <div className="my-3" data-testid="google-drive-never-synced-status">
          <Notification
            type="info"
            content={
              <>
                <p className="mb-1">
                  {t(
                    'google_drive_never_synced',
                    "This project hasn't been synced with Google Drive yet."
                  )}
                </p>
                <p className="small mb-0">
                  {t(
                    'google_drive_never_synced_hint',
                    'Click "Sync now" below to start.'
                  )}
                </p>
              </>
            }
          />
        </div>
      )}

      {/* Up to date status */}
      {!loading && isUpToDate && (
        <div
          className="integration-modal-status"
          data-testid="google-drive-up-to-date-status"
        >
          <MaterialIcon type="check_circle" className="fs-5" />
          <div>
            <span className="fw-semibold">{t('up_to_date', 'Up to date')}</span>
            {status?.lastSyncedAt && (
              <span className="integration-modal-description small ms-2">
                ({t('last_synced', 'Last synced')}:{' '}
                {formatDate(status.lastSyncedAt)})
              </span>
            )}
          </div>
        </div>
      )}

        {/* Error notification */}
        {isErrorState && (
          <div className="my-3" data-testid="google-drive-error-alert">
            <Notification
              type="error"
              content={
                <>
                  <strong>{t('sync_error_title', 'Sync Error')}:</strong>{' '}
                  <span>
                    {actionError ||
                      statusError ||
                      status?.lastError ||
                      t(
                        'sync_error_unknown',
                        'An error occurred during synchronization.'
                      )}
                  </span>
                </>
              }
            />
          </div>
        )}

        {/* Suspended notification */}
        {status?.syncSuspended && (
          <div className="my-3" data-testid="google-drive-suspended-alert">
            <Notification
              type="error"
              content={
                <>
                  <strong>{t('sync_suspended_title', 'Sync Suspended')}:</strong>{' '}
                  <span>
                    {status.suspendReason
                      ? `${t('sync_suspended_reason', 'Synchronization has been suspended')}: ${status.suspendReason}`
                      : t(
                          'sync_suspended_message',
                          'Synchronization has been suspended for this project.'
                        )}
                  </span>
                </>
              }
            />
          </div>
        )}

        {skippedFiles.length > 0 && (
          <div className="my-3" data-testid="google-drive-skipped-alert">
            <Notification
              type="warning"
              content={
                <>
                  <div>
                    <strong>
                      {t('skipped_files_title', 'Some files were not synced')}:
                    </strong>{' '}
                    <span>
                      {t('skipped_files_message', 'These Google Drive files were skipped. Their project copies were left unchanged.')}
                    </span>
                  </div>
                  <ul className="mb-0 mt-2 ps-3 small" data-testid="google-drive-skipped-list">
                    {skippedFiles.map(entry => (
                      <li key={entry.path}>
                        {entry.path} ({reasonLabel(entry.reason)})
                      </li>
                    ))}
                  </ul>
                </>
              }
            />
          </div>
        )}

        {/* Conflict notification */}
        {hasConflicts && (
          <div className="my-3" data-testid="google-drive-conflict-alert">
            <Notification
              type="warning"
              content={
                <>
                  <div>
                    <strong>
                      {t('conflict_warning_title', 'Conflicts detected')}:
                    </strong>{' '}
                    <span>
                      {t(
                        'conflict_warning_message',
                        'Overleaf preserved your live edits and created timestamped conflict copies for conflicting Google Drive files.'
                      )}
                    </span>
                  </div>
                  {Array.isArray(status?.conflicts) &&
                    status.conflicts.length > 0 && (
                      <ul
                        className="mb-2 mt-2 ps-3 small"
                        data-testid="google-drive-conflict-list"
                      >
                        {status.conflicts.map((conflict: any, idx: number) => {
                          const conflictText =
                            typeof conflict === 'string'
                              ? conflict
                              : conflict.conflictPath
                                ? `${conflict.path} → ${conflict.conflictPath}`
                                : conflict.path || JSON.stringify(conflict)
                          return <li key={idx}>{conflictText}</li>
                        })}
                      </ul>
                    )}
                  <div className="mt-2">
                    <OLButton
                      variant="secondary"
                      size="sm"
                      onClick={handleDismissConflicts}
                      disabled={dismissing}
                      isLoading={dismissing}
                      data-testid="dismiss-conflicts-button"
                    >
                      {t('dismiss_conflicts', 'Dismiss conflicts')}
                    </OLButton>
                  </div>
                </>
              }
            />
          </div>
        )}

        {/* Google Drive folder link */}
        {folderUrl && (
          <div className="integration-modal-section">
            <h3 className="integration-modal-section-title">
              {t('google_drive_folder', 'Google Drive Folder')}
            </h3>
            <OLButton
              variant="secondary"
              size="sm"
              href={folderUrl}
              target="_blank"
              rel="noopener noreferrer"
              trailingIcon="open_in_new"
              data-testid="google-drive-folder-link"
            >
              {t('open_folder_in_google_drive', 'Open folder in Google Drive')}
            </OLButton>
          </div>
        )}
    </IntegrationModal>
  )
}
