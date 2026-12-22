import { useTranslation } from 'react-i18next'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'
import { useState } from 'react'
import {
  OLModal,
  OLModalHeader,
  OLModalTitle,
  OLModalBody,
  OLModalFooter,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import Notification from '@/shared/components/notification'
import MaterialIcon from '@/shared/components/material-icon'
import { postJSON } from '@/infrastructure/fetch-json'

export type ProjectAction = 'delete' | 'restore' | 'purge'

export interface ActionProject {
  _id: string
  name: string
}

export interface UserProjectActionModalProps {
  show: boolean
  onHide: () => void
  userId: string
  action: ProjectAction | null
  projects: ActionProject[]
  onSuccess: (message: string) => void
}

interface BatchResponse {
  succeeded: string[]
  failed: { projectId: string; error: string }[]
}

export default function UserProjectActionModal({
  show,
  onHide,
  userId,
  action,
  projects,
  onSuccess,
}: UserProjectActionModalProps) {
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [actionError, setActionError] = useActionNotice()

  const isPurge = action === 'purge'
  const isSingle = projects.length === 1

  async function handleConfirm() {
    if (!action || projects.length === 0) return
    setIsLoading(true)
    setActionError(null)
    try {
      let succeededIds = projects.map((p) => p._id)
      let failedCount = 0
      if (isSingle) {
        await postJSON(
          `/admin/users/api/users/${userId}/projects/${projects[0]._id}/${action}`,
          { body: {} }
        )
      } else {
        const res = await postJSON<BatchResponse>(
          `/admin/users/api/users/${userId}/projects/batch-${action}`,
          { body: { projectIds: projects.map((p) => p._id) } }
        )
        succeededIds = res.succeeded || []
        failedCount = res.failed?.length || 0
      }

      if (succeededIds.length > 0) {
        onSuccess(successMessage(succeededIds))
      }
      if (failedCount > 0) {
        setActionError(
          t(
            'admin_project_action_partial_error',
            '__count__ of the selected projects could not be updated.',
            { count: failedCount }
          )
        )
      } else {
        onHide()
      }
    } catch (err: any) {
      setActionError(err?.message || failureMessage())
    } finally {
      setIsLoading(false)
    }
  }

  function successMessage(succeededIds: string[]) {
    const count = succeededIds.length
    const name =
      projects.find((p) => p._id === succeededIds[0])?.name ||
      t('admin_this_project', 'this project')
    if (action === 'restore') {
      return count === 1
        ? t('admin_project_restored', 'Project "__name__" restored.', { name })
        : t('admin_projects_restored_other', '__count__ projects restored.', {
            count,
          })
    }
    if (action === 'purge') {
      return count === 1
        ? t('admin_project_purged', 'Project "__name__" permanently deleted.', {
            name,
          })
        : t(
            'admin_projects_purged_other',
            '__count__ projects permanently deleted.',
            { count }
          )
    }
    return count === 1
      ? t('admin_project_deleted', 'Project "__name__" deleted.', { name })
      : t('admin_projects_deleted_other', '__count__ projects deleted.', {
          count,
        })
  }

  function failureMessage() {
    if (action === 'restore') {
      return t('admin_restore_project_failed', 'Failed to restore project')
    }
    if (action === 'purge') {
      return t(
        'admin_purge_project_failed',
        'Failed to permanently delete project'
      )
    }
    return t('admin_delete_project_failed', 'Failed to delete project')
  }

  function title() {
    if (action === 'restore') {
      return isSingle
        ? t('admin_restore_project_title', 'Restore Project')
        : t('admin_restore_projects_title', 'Restore Selected Projects')
    }
    if (action === 'purge') {
      return isSingle
        ? t(
            'admin_permanently_delete_project_title',
            'Permanently Delete Project'
          )
        : t(
            'admin_permanently_delete_projects_title',
            'Permanently Delete Selected Projects'
          )
    }
    return isSingle
      ? t('admin_delete_project_title', 'Delete Project')
      : t('admin_delete_projects_title', 'Delete Selected Projects')
  }

  function helpText() {
    if (action === 'restore') {
      return t(
        'admin_restore_project_help',
        'Restored projects go back to the owner with "(Restored)" added to their name.'
      )
    }
    if (action === 'purge') {
      return t(
        'admin_purge_project_help',
        'Permanently deleted projects and their history cannot be recovered.'
      )
    }
    return t(
      'admin_delete_project_help',
      'Deleted projects are hidden from the owner. They can be restored from the Deleted filter until they are permanently deleted.'
    )
  }

  function confirmLabel() {
    if (isLoading) {
      return action === 'restore'
        ? t('restoring', 'Restoring')
        : t('deleting', 'Deleting')
    }
    if (action === 'restore') return t('restore', 'Restore')
    if (action === 'purge') {
      return t('admin_permanently_delete', 'Permanently Delete')
    }
    return t('delete', 'Delete')
  }

  return (
    <OLModal show={show} onHide={onHide}>
      {isPurge ? (
        <OLModalHeader className="bg-danger text-white" closeVariant="white">
          <OLModalTitle className="text-white d-flex align-items-center gap-2">
            <MaterialIcon type="warning" />
            {title()}
          </OLModalTitle>
        </OLModalHeader>
      ) : (
        <OLModalHeader closeButton>
          <OLModalTitle>{title()}</OLModalTitle>
        </OLModalHeader>
      )}
      <OLModalBody>
        {actionError ? (
          <Notification type="error" content={actionError} className="mb-3" />
        ) : null}

        {isPurge ? (
          <div className="alert alert-danger d-flex align-items-start gap-2 mb-3">
            <MaterialIcon type="warning" className="fs-5 mt-1 flex-shrink-0" />
            <strong className="small">
              {t(
                'admin_purge_project_warning',
                'Warning: This action is permanent and irreversible!'
              )}
            </strong>
          </div>
        ) : null}

        <div className="border rounded p-3 bg-light mb-3">
          <ul className="list-unstyled mb-0">
            {projects.map((p) => (
              <li key={p._id} className="text-break fw-semibold">
                {p.name}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-muted small mb-0">{helpText()}</p>
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide} disabled={isLoading}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant={isPurge || action === 'delete' ? 'danger' : 'primary'}
          onClick={handleConfirm}
          isLoading={isLoading}
          loadingLabel={confirmLabel()}
          disabled={projects.length === 0}
        >
          {confirmLabel()}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
