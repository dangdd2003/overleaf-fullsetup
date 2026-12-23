import HoverHint from '@/shared/components/hover-hint'
import { useContext, useEffect, useRef, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import OLButton from '@/shared/components/ol/ol-button'
import { ProposalActions } from './proposal-actions'
import OLBadge from '@/shared/components/ol/ol-badge'
import MaterialIcon from '@/shared/components/material-icon'
import type { ApprovalDecision } from '../../agent/agent-events'
import { EditRequest } from '../../agent/project-handle'
import { useOpenFileInEditor } from '../../hooks/use-open-file'
import { FileTreePathContext } from '@/features/file-tree/contexts/file-tree-path'
import {
  getChangeDecisions,
  registerPendingEdit,
  subscribePendingEdits,
} from '../../edit-review/store'
import DiffView from './diff-view'

export function EditApprovalCard({
  edit,
  onDecision,
  decided,
  startLine = 1,
  callId,
}: {
  edit: EditRequest
  onDecision: (decision: ApprovalDecision) => void | Promise<boolean>
  decided?: 'accepted' | 'rejected'
  startLine?: number
  callId?: string
}) {
  const { t } = useTranslation()
  const openFile = useOpenFileInEditor()
  const fileTree = useContext(FileTreePathContext)
  const path = typeof edit?.path === 'string' ? edit.path : ''
  const oldText = typeof edit?.oldText === 'string' ? edit.oldText : ''
  const newText = typeof edit?.newText === 'string' ? edit.newText : ''
  const entity = path ? fileTree?.findEntityByPath(path.replace(/^\/+/, '')) : null
  const docId = entity?.type === 'doc' ? entity.entity._id : undefined
  const changes = edit?.changes

  const onDecisionRef = useRef(onDecision)
  onDecisionRef.current = onDecision

  // Lets the source editor show each change with its own Accept and Reject.
  useEffect(() => {
    if (!callId || !docId || !changes?.length || decided) return
    return registerPendingEdit(
      { id: callId, docId, path, changes },
      async decision => (await onDecisionRef.current(decision)) !== false
    )
  }, [callId, docId, path, changes, decided])

  const decisions = useSyncExternalStore(subscribePendingEdits, () =>
    getChangeDecisions(callId ?? '')
  )
  const decidedCount = Object.keys(decisions).length

  // Accept takes the changes still undecided; those rejected in the editor stay rejected.
  const handleDecision = (decision: ApprovalDecision) => {
    if (decision.accepted && changes?.some(change => decisions[change.id] === 'rejected')) {
      const acceptedChanges = changes
        .filter(change => decisions[change.id] !== 'rejected')
        .map(change => change.id)
      if (acceptedChanges.length === 0) return onDecision({ accepted: false })
      return onDecision({ ...decision, acceptedChanges })
    }
    return onDecision(decision)
  }

  const action: 'create' | 'append' | 'delete' | 'edit' =
    edit?.action ??
    (edit?.toolName === 'create_file'
      ? 'create'
      : edit?.toolName === 'edit_file'
        ? !oldText
          ? 'append'
          : !newText
            ? 'delete'
            : 'edit'
        : !oldText
          ? 'create'
          : !newText
            ? 'delete'
            : 'edit')

  const safeStartLine =
    typeof startLine === 'number' && Number.isFinite(startLine) && startLine > 0
      ? startLine
      : typeof edit?.startLine === 'number' && edit.startLine > 0
        ? edit.startLine
        : 1

  const handleOpen = () => {
    if (path) {
      openFile(path, safeStartLine)
    }
  }

  const getActionConfig = () => {
    switch (action) {
      case 'create':
        return {
          title: t(
            'ai_assist_confirm_create_title',
            'Review new file before adding:'
          ),
          badgeText: t('ai_assist_new_file_badge', 'new file'),
          badgeBg: 'info' as const,
        }
      case 'append':
        return {
          title: t(
            'ai_assist_confirm_append_title',
            'Review text to append to file:'
          ),
          badgeText: t('ai_assist_append_text_badge', 'append text'),
          badgeBg: 'primary' as const,
        }
      case 'delete':
        return {
          title: t(
            'ai_assist_confirm_delete_title',
            'Review text to delete from file:'
          ),
          badgeText: t('ai_assist_delete_text_badge', 'delete text'),
          badgeBg: 'danger' as const,
        }
      case 'edit':
      default:
        return {
          title: t(
            'ai_assist_confirm_edit_title',
            'Review proposed change before applying:'
          ),
          badgeText: t('ai_assist_edit_file_badge', 'edit file'),
          // Overleaf's $secondary is white, so a secondary badge is white on white.
          badgeBg: 'light' as const,
        }
    }
  }

  const { title, badgeText, badgeBg } = getActionConfig()

  return (
    <div className="ai-assist-edit-approval">
      <div className="ai-assist-edit-approval-header">
        <span className="ai-assist-edit-approval-prompt">{title}</span>
        {!decided && decidedCount > 0 && changes && (
          <OLBadge
            bg="light"
            className="badge-themed ai-assist-neutral-badge ai-assist-edit-decision-badge"
          >
            {t('ai_assist_edit_review_progress', '__decided__ of __total__ decided', {
              decided: decidedCount,
              total: changes.length,
            })}
          </OLBadge>
        )}
        {decided && (
          <OLBadge
            bg={decided === 'accepted' ? 'success' : 'danger'}
            className="ai-assist-edit-decision-badge"
            prepend={
              <MaterialIcon type={decided === 'accepted' ? 'check' : 'close'} />
            }
          >
            {decided === 'accepted'
              ? t('ai_assist_decision_accepted', 'Accepted')
              : t('ai_assist_decision_rejected', 'Rejected')}
          </OLBadge>
        )}
      </div>

      <div className="ai-assist-edit-approval-path">
        <HoverHint
          description={t('ai_assist_open_file', {
            path,
            defaultValue: `Open ${path}`,
          })}
        >
          <span className="ai-assist-edit-approval-location">
            <OLButton
              type="button"
              variant="link"
              size="sm"
              className="ai-assist-file-link"
              onClick={handleOpen}
            >
              {path}
            </OLButton>
            {safeStartLine > 1 && (
              <span className="ai-assist-edit-approval-line">
                :{safeStartLine}
              </span>
            )}
          </span>
        </HoverHint>
        <OLBadge
          bg={badgeBg}
          className={
            badgeBg === 'light'
              ? 'badge-themed ai-assist-neutral-badge'
              : undefined
          }
        >
          {badgeText}
        </OLBadge>
      </div>

      <DiffView
        oldText={oldText}
        newText={newText}
        startLine={safeStartLine}
        path={path}
        onLineClick={line => {
          if (path) openFile(path, line)
        }}
      />

      <ProposalActions locked={Boolean(decided)} onDecision={handleDecision} />
    </div>
  )
}
