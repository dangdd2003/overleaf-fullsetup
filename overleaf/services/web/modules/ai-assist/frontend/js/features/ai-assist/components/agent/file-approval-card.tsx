import { useTranslation } from 'react-i18next'
import OLBadge from '@/shared/components/ol/ol-badge'
import type { ApprovalDecision, FileApproval } from '../../agent/agent-events'
import { useOpenFileInEditor } from '../../hooks/use-open-file'
import DiffView from './diff-view'
import { FileLink } from './pdf-tool-shared'
import { ProposalActions } from './proposal-actions'
import { ReferenceLines } from './reference-lines'
import { recordsOf, renameTarget, textOf } from './file-operations'

type Rename = Extract<FileApproval, { toolName: 'rename_symbol' }>
type RenamedFile = Rename['files'][number]

/** Asks before the assistant renames a symbol, or moves or deletes a file. */
export function FileApprovalCard({
  file,
  onDecision,
}: {
  file: FileApproval
  onDecision: (decision: ApprovalDecision) => void
}) {
  const { t } = useTranslation()
  const openFile = useOpenFileInEditor()

  const header = () => {
    switch (file.toolName) {
      case 'rename_symbol':
        return {
          title:
            file.symbol === 'label'
              ? t('ai_assist_confirm_rename_label', 'Rename this label?')
              : file.symbol === 'citation'
                ? t(
                    'ai_assist_confirm_rename_citation',
                    'Rename this citation key?'
                  )
                : file.symbol === 'macro'
                  ? t('ai_assist_confirm_rename_macro', 'Rename this macro?')
                  : t('ai_assist_confirm_rename_symbol', 'Rename this symbol?'),
          badge: t('ai_assist_rename_badge', 'rename'),
          bg: 'info',
        }
      case 'move_file':
        return {
          title: t('ai_assist_confirm_move_file', 'Move this file?'),
          badge: t('ai_assist_move_file_badge', 'move file'),
          bg: 'info',
        }
      default:
        return {
          title: t('ai_assist_confirm_delete_file', 'Delete this file?'),
          badge: t('ai_assist_delete_file_badge', 'delete file'),
          bg: 'danger',
        }
    }
  }
  const { title, badge, bg } = header()

  const body = () => {
    switch (file.toolName) {
      case 'rename_symbol': {
        const count = typeof file.total === 'number' ? file.total : undefined
        return (
          <>
            <div>{renameTarget(file)}</div>
            {count !== undefined && (
              <div>
                {t('ai_assist_tool_rename_changes', {
                  count,
                  defaultValue: `${count} change${count === 1 ? '' : 's'}`,
                })}
              </div>
            )}
            {recordsOf<RenamedFile>(file.files).map((changed, idx) => {
              const path = textOf(changed.path)
              const edits = recordsOf<RenamedFile['edits'][number]>(
                changed.edits
              )
              const hidden =
                typeof changed.count === 'number'
                  ? changed.count - edits.length
                  : 0
              return (
                <div key={idx}>
                  <FileLink path={path} openFile={openFile} />
                  {typeof changed.count === 'number' && ` (${changed.count})`}
                  {edits.map((edit, editIdx) => (
                    <DiffView
                      key={editIdx}
                      oldText={textOf(edit.before)}
                      newText={textOf(edit.after)}
                      startLine={edit.line}
                      path={path}
                      onLineClick={line => openFile(path, line)}
                    />
                  ))}
                  {edits.length > 0 && hidden > 0 && (
                    <div>
                      {t('ai_assist_tool_more_count', '+__count__ more', {
                        count: hidden,
                      })}
                    </div>
                  )}
                </div>
              )
            })}
            {typeof file.moreFiles === 'number' && file.moreFiles > 0 && (
              <div>
                {t('ai_assist_more_files', {
                  count: file.moreFiles,
                  defaultValue: `+${file.moreFiles} more files`,
                })}
              </div>
            )}
            <ReferenceLines
              references={file.references}
              more={file.moreReferences}
              renamed
              openFile={openFile}
            />
          </>
        )
      }
      case 'move_file':
        return (
          <>
            <div>
              <FileLink path={textOf(file.path)} openFile={openFile} />
              {' → '}
              {textOf(file.newPath)}
            </div>
            {file.runsCode === true && (
              <div>
                {t(
                  'ai_assist_move_runs_code',
                  'This file can run code when the project compiles.'
                )}
              </div>
            )}
            <ReferenceLines
              references={file.references}
              more={file.moreReferences}
              openFile={openFile}
            />
          </>
        )
      default:
        return (
          <>
            <div>
              <FileLink path={textOf(file.path)} openFile={openFile} />
              {typeof file.lines === 'number' &&
                ` · ${t('ai_assist_rewind_line_count', { count: file.lines })}`}
            </div>
            <div>
              {t(
                'ai_assist_delete_recoverable',
                'You can bring it back with rewind or project history.'
              )}
            </div>
            {file.losesComments === true && (
              <div role="alert" className="text-danger">
                {t(
                  'ai_assist_delete_loses_comments',
                  'Its comments and tracked changes will be lost.'
                )}
              </div>
            )}
            <ReferenceLines
              references={file.references}
              more={file.moreReferences}
              openFile={openFile}
            />
          </>
        )
    }
  }

  return (
    <div className="ai-assist-edit-approval ai-assist-settings-approval">
      <div className="ai-assist-edit-approval-header">
        <span className="ai-assist-edit-approval-prompt">{title}</span>
        <OLBadge bg={bg} className="ms-2">
          {badge}
        </OLBadge>
      </div>

      <div className="ai-assist-settings-list">{body()}</div>

      <ProposalActions locked={false} onDecision={onDecision} />
    </div>
  )
}
