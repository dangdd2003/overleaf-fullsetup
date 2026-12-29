import { pageLanguage } from '@/utils/dates'
import HoverHint from '@/shared/components/hover-hint'
import { useAutoDismiss, ACTION_NOTICE_MS } from '@/shared/hooks/use-auto-dismiss'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import OLButton from '@/shared/components/ol/ol-button'
import OLTable from '@/shared/components/ol/ol-table'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import MaterialIcon from '@/shared/components/material-icon'
import { getJSON, postJSON } from '@/infrastructure/fetch-json'
import LinkingStatus from './status'
import { describeSyncErrorCode } from '@modules/file-sync/frontend/js/cloud-sync-messages'

export type ImportFolderStatus = 'queued' | 'importing' | 'synced' | 'failed'

export interface ImportJob {
  id: string
  status: 'queued' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed'
  total: number
  importedCount: number
  failedCount: number
  error?: string | null
  folders: Array<{
    folderId: string
    name: string
    status: ImportFolderStatus
    projectId: string | null
    error: string | null
  }>
}

export interface DriveFolder {
  folderId: string
  name: string
  linked: boolean
  projectId: string | null
  lastSyncedAt: string | null
}

const POLL_INTERVAL_MS = 3000

export function isImportActive(job: ImportJob | null) {
  return (
    job?.status === 'queued' ||
    job?.status === 'running' ||
    job?.status === 'paused'
  )
}

function formatDate(dateInput?: string | null): string {
  if (!dateInput) return ''
  const date = new Date(dateInput)
  if (isNaN(date.getTime())) return ''
  return date.toLocaleDateString(pageLanguage(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

/**
 * Tracks the user's background "scan and import folders from Google Drive" job.
 */
export function useGoogleDriveImport(
  providerId: string,
  isLinked: boolean,
  onFinished: (job: ImportJob) => void
) {
  const [job, setJob] = useState<ImportJob | null>(null)
  const watchedJobId = useRef<string | null>(null)
  const onFinishedRef = useRef(onFinished)
  onFinishedRef.current = onFinished

  const applyJob = useCallback((next: ImportJob | null) => {
    setJob(next)
    if (isImportActive(next)) {
      watchedJobId.current = next!.id
    } else if (next && watchedJobId.current === next.id) {
      watchedJobId.current = null
      onFinishedRef.current(next)
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const data = await getJSON<{ job: ImportJob | null }>(
        `/auth/${providerId}/import-job`
      )
      applyJob(data.job)
    } catch {
      // Retried on next poll
    }
  }, [applyJob, providerId])

  useEffect(() => {
    if (isLinked) {
      refresh()
    } else {
      setJob(null)
      watchedJobId.current = null
    }
  }, [isLinked, refresh])

  const active = isImportActive(job)
  useEffect(() => {
    if (!active) {
      return undefined
    }
    const timer = setInterval(refresh, POLL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [active, refresh])

  return { job, active, applyJob, refresh }
}

type GoogleDriveImportPanelProps = {
  providerId: string
  providerLabel: string
  job: ImportJob | null
  onJobChange: (job: ImportJob | null) => void
  onClose: () => void
}

export function GoogleDriveImportPanel({
  providerId,
  providerLabel,
  job,
  onJobChange,
  onClose,
}: GoogleDriveImportPanelProps) {
  const { t } = useTranslation()
  const [folders, setFolders] = useState<DriveFolder[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  useAutoDismiss(Boolean(error), () => setError(''), ACTION_NOTICE_MS, error)
  const [starting, setStarting] = useState(false)
  const [cancelling, setCancelling] = useState(false)

  const active = isImportActive(job)

  const loadFolders = useCallback(async () => {
    try {
      // Fast query: fetches top-level folder names only
      const data = await getJSON<{ folders: DriveFolder[] }>(
        `/auth/${providerId}/import-folders`
      )
      setLoadError('')
      setFolders(data.folders)
      // Pre-select the folders not yet imported. A project the user unlinked keeps its
      // folder (projectId stays set), so it is not pre-selected
      const initialSelected = new Set(
        (data.folders || [])
          .filter(f => !f.linked && !f.projectId)
          .map(f => f.folderId)
      )
      setSelected(initialSelected)
    } catch (err: any) {
      setFolders([])
      setLoadError(
        err?.data?.code === 'disabled_by_admin'
          ? describeSyncErrorCode('disabled_by_admin', t, providerLabel)
          : err?.data?.message ||
              t(
                'cloud_sync_scan_folders_failed',
                'Failed to scan __provider__ folders',
                { provider: providerLabel }
              )
      )
    }
  }, [t])

  useEffect(() => {
    loadFolders()
  }, [loadFolders])

  // Refresh folder list once a run completes
  const previouslyActive = useRef(active)
  useEffect(() => {
    if (previouslyActive.current && !active) {
      loadFolders()
    }
    previouslyActive.current = active
  }, [active, loadFolders])

  const jobStatusById = new Map(
    active || job?.status === 'completed'
      ? (job?.folders || []).map(f => [f.folderId, f])
      : []
  )

  const allSelected =
    folders !== null && folders.length > 0 && selected.size === folders.length
  const someSelected = selected.size > 0 && !allSelected

  const selectAllRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected
    }
  }, [someSelected, folders])

  const toggleAll = useCallback(() => {
    setSelected(
      allSelected
        ? new Set()
        : new Set((folders || []).map(f => f.folderId))
    )
  }, [allSelected, folders])

  const toggleOne = useCallback((id: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }, [])

  const handleImportNow = useCallback(async () => {
    setStarting(true)
    setError('')
    try {
      const data = await postJSON<{ job: ImportJob }>(
        `/auth/${providerId}/import-job`,
        { body: { folderIds: [...selected] } }
      )
      onJobChange(data.job)
    } catch (err: any) {
      if (err?.data?.code === 'disabled_by_admin') {
        setError(describeSyncErrorCode('disabled_by_admin', t, providerLabel))
        return
      }
      setError(
        err?.data?.message ||
          t(
            'cloud_sync_import_failed',
            'Failed to start importing projects from __provider__',
            { provider: providerLabel }
          )
      )
    } finally {
      setStarting(false)
    }
  }, [selected, onJobChange, t])

  const handleCancel = useCallback(async () => {
    if (active) {
      setCancelling(true)
      try {
        const data = await postJSON<{ job: ImportJob | null }>(
          `/auth/${providerId}/import-job/cancel`
        )
        onJobChange(data.job)
      } catch (err: any) {
        setError(
          err?.data?.message ||
            t(
              'cloud_sync_import_cancel_failed',
              'Failed to cancel the import from __provider__',
              { provider: providerLabel }
            )
        )
        setCancelling(false)
        return
      }
      setCancelling(false)
    }
    onClose()
  }, [active, onJobChange, onClose, t])

  const renderStatus = (folder: DriveFolder) => {
    const entry = jobStatusById.get(folder.folderId)
    switch (entry?.status) {
      case 'queued':
        return <span className="text-muted">{t('queued', 'Queued')}</span>
      case 'importing':
        return (
          <span className="google-drive-bulk-sync-status">
            <OLSpinner size="sm" />
            {t('importing', 'Importing...')}
          </span>
        )
      case 'synced':
        return (
          <span className="google-drive-bulk-sync-status text-success">
            <MaterialIcon type="check_circle" />
            {t('synced', 'Synced')}
          </span>
        )
      case 'failed':
        return (
          <HoverHint
            description={
              entry.error
                ? describeSyncErrorCode(entry.error, t, providerLabel)
                : undefined
            }
          >
            <span
              className="google-drive-bulk-sync-status text-danger"
              tabIndex={entry.error ? 0 : undefined}
            >
              <MaterialIcon type="error" />
              {t('failed', 'Failed')}
            </span>
          </HoverHint>
        )
    }
    if (folder.linked) {
      return (
        <span className="text-muted">
          {t('already_linked', 'Already linked')}
          {folder.lastSyncedAt ? ` (${formatDate(folder.lastSyncedAt)})` : ''}
        </span>
      )
    }
    // The folder of a project the user stopped syncing
    if (folder.projectId) {
      return <span className="text-muted">{t('cloud_sync_not_syncing', 'Not syncing')}</span>
    }
    return (
      <span className="text-primary">
        {t('cloud_sync_new_folder', 'New in __provider__', { provider: providerLabel })}
      </span>
    )
  }

  return (
    <div
      className="google-drive-bulk-sync"
      data-testid="google-drive-import-panel"
    >
      {loadError ? (
        <div className="mb-2">
          <LinkingStatus status="error" description={loadError} />
        </div>
      ) : null}

      {job?.status === 'paused' ? (
        <div className="mb-2">
          <LinkingStatus
            status="pending"
            description={describeSyncErrorCode('paused', t, providerLabel)}
          />
        </div>
      ) : null}

      {job?.status === 'failed' ? (
        <div className="mb-2">
          <LinkingStatus
            status="error"
            description={describeSyncErrorCode(job.error ?? undefined, t, providerLabel)}
          />
        </div>
      ) : null}

      {error ? (
        <div className="mb-2">
          <LinkingStatus status="error" description={error} />
        </div>
      ) : null}

      {folders === null ? (
        <div className="d-flex align-items-center gap-2 py-3">
          <OLSpinner size="sm" />
          <span>{t('cloud_sync_scanning', 'Scanning __provider__ folders…', { provider: providerLabel })}</span>
        </div>
      ) : loadError ? null : folders.length === 0 ? (
        <p className="small text-muted py-2 mb-0">
          {t(
            'cloud_sync_no_folders_found',
            'No project folders found in your __provider__ folder.',
            { provider: providerLabel }
          )}
        </p>
      ) : (
        <div className="google-drive-bulk-sync-table-container">
          <OLTable
            className="google-drive-bulk-sync-table"
            container={false}
            hover
            size="sm"
          >
            <thead>
              <tr>
                <th className="cell-checkbox">
                  <OLFormCheckbox
                    autoComplete="off"
                    checked={allSelected}
                    inputRef={selectAllRef}
                    onChange={toggleAll}
                    disabled={active}
                    aria-label={t('select_all_drive_folders', 'Select all folders')}
                    data-testid="google-drive-import-select-all"
                  />
                </th>
                <th>{t('folder_project_name', 'Folder / Project Name')}</th>
                <th className="cell-status">{t('status', 'Status')}</th>
              </tr>
            </thead>
            <tbody>
              {folders.map(folder => (
                <tr key={folder.folderId}>
                  <td className="cell-checkbox">
                    <OLFormCheckbox
                      autoComplete="off"
                      checked={selected.has(folder.folderId)}
                      onChange={() => toggleOne(folder.folderId)}
                      disabled={active}
                      aria-label={folder.name}
                    />
                  </td>
                  <td className="cell-name">{folder.name}</td>
                  <td className="cell-status">{renderStatus(folder)}</td>
                </tr>
              ))}
            </tbody>
          </OLTable>
        </div>
      )}

      <div className="google-drive-bulk-sync-actions mt-2">
        <OLButton
          variant="secondary"
          size="sm"
          onClick={handleCancel}
          disabled={cancelling}
          isLoading={cancelling}
          loadingLabel={t('cancelling', 'Cancelling...')}
          data-testid="google-drive-import-cancel"
        >
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant="primary"
          size="sm"
          onClick={handleImportNow}
          disabled={active || selected.size === 0}
          isLoading={starting}
          loadingLabel={t('importing', 'Importing...')}
          data-testid="google-drive-import-now"
        >
          {t('import_now', 'Import now')}
        </OLButton>
      </div>
    </div>
  )
}
