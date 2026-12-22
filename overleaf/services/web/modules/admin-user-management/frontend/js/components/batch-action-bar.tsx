import { useTranslation } from 'react-i18next'
import OLButton from '@/shared/components/ol/ol-button'
import type { BatchUserActionKind } from './list/batch-user-action-modal'
import { ActionIcon, RowActions } from '@/shared/components/admin-panel'

export interface BatchActionBarProps {
  selectedCount: number
  tab: 'active' | 'deleted'
  selfSelected: boolean
  activationEligible: boolean
  canSuspend: boolean
  canUnsuspend: boolean
  canGrantAdmin: boolean
  canRevokeAdmin: boolean
  onDeselectAll: () => void
  onAction: (kind: BatchUserActionKind) => void
  onRevokeSessions: () => void
  onDelete: () => void
  onRestore: () => void
  onPurge: () => void
}

// Bulk actions for the ticked rows; shown in the list toolbar
export default function BatchActionBar({
  selectedCount,
  tab,
  selfSelected,
  activationEligible,
  canSuspend,
  canUnsuspend,
  canGrantAdmin,
  canRevokeAdmin,
  onDeselectAll,
  onAction,
  onRevokeSessions,
  onDelete,
  onRestore,
  onPurge,
}: BatchActionBarProps) {
  const { t } = useTranslation()

  if (selectedCount === 0) return null

  const selection = (
    <>
      <span className="admin-panel-muted small">
        {selectedCount}{' '}
        {selectedCount === 1
          ? t('admin_user_selected', 'user selected')
          : t('admin_users_selected', 'users selected')}
      </span>
      <OLButton variant="link" size="sm" onClick={onDeselectAll}>
        {t('admin_deselect_all', 'Deselect all')}
      </OLButton>
    </>
  )

  // Actions that cannot apply to the caller's own account are disabled
  // while it is part of the selection.
  if (tab === 'deleted') {
    return (
      <>
        {selection}
        <RowActions>
          <ActionIcon id="batch-restore" icon="restore_from_trash" label={t('admin_restore_selected', 'Restore Selected')} onClick={onRestore} />
          <ActionIcon id="batch-purge" icon="delete_forever" label={t('admin_purge_selected', 'Purge Selected')} danger onClick={onPurge} />
        </RowActions>
      </>
    )
  }

  return (
    <>
      {selection}
      <RowActions>
        <ActionIcon id="batch-activation" icon="mail" label={t('admin_send_activation_email', 'Send activation email')} disabled={selfSelected || !activationEligible} onClick={() => onAction('activation')} />
        <ActionIcon id="batch-sessions" icon="logout" label={t('admin_revoke_sessions', 'Revoke Sessions')} onClick={onRevokeSessions} />
        <ActionIcon id="batch-transfer" icon="drive_file_move" label={t('admin_transfer_projects', 'Transfer projects')} disabled={selfSelected} onClick={() => onAction('transfer')} />
        <ActionIcon id="batch-suspend" icon="block" label={t('disable', 'Disable')} disabled={selfSelected || !canSuspend} onClick={() => onAction('suspend')} />
        <ActionIcon id="batch-unsuspend" icon="check_circle" label={t('enable', 'Enable')} disabled={selfSelected || !canUnsuspend} onClick={() => onAction('unsuspend')} />
        <ActionIcon id="batch-admin" icon="shield" label={t('admin_grant_site_admin', 'Grant Site Admin')} disabled={selfSelected || !canGrantAdmin} onClick={() => onAction('admin')} />
        <ActionIcon id="batch-unadmin" icon="remove_moderator" label={t('admin_revoke_site_admin', 'Revoke Site Admin')} disabled={selfSelected || !canRevokeAdmin} onClick={() => onAction('unadmin')} />
        <ActionIcon id="batch-delete" icon="delete" label={t('admin_delete_selected', 'Delete Selected')} danger disabled={selfSelected} onClick={onDelete} />
      </RowActions>
    </>
  )
}
