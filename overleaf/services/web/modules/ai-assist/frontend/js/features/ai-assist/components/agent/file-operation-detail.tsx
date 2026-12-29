import { useTranslation } from 'react-i18next'
import type { ToolCallRecord } from '../../agent/agent-messages'
import { useOpenFileInEditor } from '../../hooks/use-open-file'
import { FileLink } from './pdf-tool-shared'
import { ReferenceLines } from './reference-lines'
import { recordsOf, renameTarget, textOf } from './file-operations'

type LibraryEntry = {
  key: string
  title: string
  authors: string | string[]
  year: string | number
}

/** What a finished rename, move, delete or library search did. */
export function FileOperationDetail({
  call,
  result,
}: {
  call: ToolCallRecord
  result: any
}) {
  const { t } = useTranslation()
  const openFile = useOpenFileInEditor()

  if (call.name === 'search_library') {
    const entries = recordsOf<LibraryEntry>(result.results)
    if (entries.length === 0) {
      return (
        <div className="ai-assist-tool-detail-note">
          {t('ai_assist_library_no_results', 'No matching references.')}
        </div>
      )
    }
    return (
      <div className="ai-assist-tool-detail-files">
        {entries.map((entry, idx) => (
          <div key={idx}>
            <div>
              <code>{textOf(entry.key)}</code> {textOf(entry.title)}
            </div>
            <div className="ai-assist-tool-detail-note">
              {[
                Array.isArray(entry.authors)
                  ? entry.authors.map(textOf).join(', ')
                  : textOf(entry.authors),
                textOf(entry.year),
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (call.name === 'rename_symbol') {
    const skipped = recordsOf<{ path: string }>(result.skipped)
    return (
      <div className="ai-assist-tool-detail-files">
        <div>{renameTarget(result)}</div>
        {recordsOf<{ path: string; count: number }>(result.files).map(
          (file, idx) => (
            <div key={idx} className="ai-assist-file-row">
              <FileLink path={textOf(file.path)} openFile={openFile} />
              <span className="ai-assist-file-meta">{textOf(file.count)}</span>
            </div>
          )
        )}
        {skipped.length > 0 && (
          <div className="ai-assist-tool-detail-note">
            {t('ai_assist_rename_skipped', 'Not changed:')}{' '}
            {skipped.map(file => textOf(file.path)).join(', ')}
          </div>
        )}
        <ReferenceLines
          references={result.references}
          more={result.moreReferences}
          renamed
          openFile={openFile}
        />
      </div>
    )
  }

  const moved = call.name === 'move_file'
  const path = textOf(result.path)
  return (
    <div className="ai-assist-tool-detail-files">
      <div>
        {moved ? (
          <>
            {textOf(result.from)}
            {' → '}
            <FileLink path={path} openFile={openFile} />
          </>
        ) : (
          path
        )}
      </div>
      <ReferenceLines
        references={result.references}
        more={result.moreReferences}
        gonePath={moved ? textOf(result.from) : path}
        openFile={openFile}
      />
    </div>
  )
}
