import { useTranslation } from 'react-i18next'
import type { FileReference } from '../../agent/agent-events'
import { FileLink } from './pdf-tool-shared'
import { recordsOf, textOf } from './file-operations'

/** The lines that still have a path or a name which is changed or deleted. */
export function ReferenceLines({
  references,
  more,
  gonePath,
  renamed = false,
  openFile,
}: {
  references: unknown
  more?: unknown
  /** A file that no longer exists: its own lines are not linked. */
  gonePath?: string
  /** The lines use a symbol that is renamed, not a path. */
  renamed?: boolean
  openFile: (path: string, line?: number) => void
}) {
  const { t } = useTranslation()
  const lines = recordsOf<FileReference>(references)
  if (lines.length === 0) return null

  return (
    <>
      <div>
        {renamed
          ? t('ai_assist_name_references', 'Lines that still use the old name:')
          : t(
              'ai_assist_file_references',
              'Lines that still name the old path:'
            )}
      </div>
      {lines.map((reference, idx) => {
        const path = textOf(reference.path)
        const line =
          typeof reference.line === 'number' ? reference.line : undefined
        return (
          <div key={idx} className="ai-assist-settings-row is-reference">
            <span className="ai-assist-settings-key">
              {path === gonePath ? (
                `${path}:${textOf(line)}`
              ) : (
                <FileLink path={path} line={line} openFile={openFile} />
              )}
            </span>
            <span className="ai-assist-settings-value">
              {textOf(reference.text)}
            </span>
          </div>
        )
      })}
      {typeof more === 'number' && more > 0 && (
        <div>
          {t('ai_assist_tool_more_count', '+__count__ more', { count: more })}
        </div>
      )}
    </>
  )
}
