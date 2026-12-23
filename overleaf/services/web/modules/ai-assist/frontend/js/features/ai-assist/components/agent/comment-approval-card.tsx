import { useTranslation } from 'react-i18next'
import type {
  ApprovalDecision,
  CommentApproval,
} from '../../agent/agent-events'
import OLBadge from '@/shared/components/ol/ol-badge'
import { useOpenFileInEditor } from '../../hooks/use-open-file'
import { FileLink } from './pdf-tool-shared'
import { ProposalActions } from './proposal-actions'

/** Asks before the assistant writes to a comment thread as the user. */
export function CommentApprovalCard({
  comment,
  onDecision,
}: {
  comment: CommentApproval
  onDecision: (decision: ApprovalDecision) => void
}) {
  const { t } = useTranslation()
  const openFile = useOpenFileInEditor()

  const prompt = () => {
    switch (comment.toolName) {
      case 'reply_comment':
        return t('ai_assist_confirm_reply_comment', 'Post this reply?')
      case 'resolve_comment':
        return comment.reopen
          ? t('ai_assist_confirm_reopen_comment', 'Reopen this comment?')
          : t('ai_assist_confirm_resolve_comment', 'Resolve this comment?')
      default:
        return t('ai_assist_confirm_add_comment', 'Add this comment?')
    }
  }

  const rows = [
    ...(comment.text ? [{ label: t('text'), value: comment.text }] : []),
    ...(comment.messages ?? []).map(message => ({
      label: message.author,
      value: message.content,
    })),
    ...(comment.comment
      ? [
          {
            label:
              comment.toolName === 'reply_comment' ? t('reply') : t('comment'),
            value: comment.comment,
          },
        ]
      : []),
  ]

  return (
    <div className="ai-assist-edit-approval ai-assist-settings-approval">
      <div className="ai-assist-edit-approval-header">
        <span className="ai-assist-edit-approval-prompt">{prompt()}</span>
        <OLBadge bg="info" className="ms-2">
          {t('comment')}
        </OLBadge>
      </div>

      <div className="ai-assist-settings-list">
        {comment.path && (
          <div>
            <FileLink
              path={comment.path}
              line={comment.startLine}
              openFile={openFile}
            />
          </div>
        )}
        {rows.map((row, idx) => (
          <div key={idx} className="ai-assist-settings-row">
            <span className="ai-assist-settings-key">{row.label}:</span>
            <span className="ai-assist-settings-value">{row.value}</span>
          </div>
        ))}
      </div>

      <ProposalActions locked={false} onDecision={onDecision} />
    </div>
  )
}
