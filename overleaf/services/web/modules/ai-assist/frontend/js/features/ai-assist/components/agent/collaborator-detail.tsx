import { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import DiffView from './diff-view'
import { FileLink, PdfDetailHeader, type TranslateFn } from './pdf-tool-shared'

// What the comment, tracked change and version history tools returned.

type OpenFile = (path: string, line?: number) => void

function Note({ children }: { children: ReactNode }) {
  return <div className="ai-assist-tool-detail-note">{children}</div>
}

/** One entry with its place in the project, as a search hit shows it. */
function PlaceRow({
  item,
  openFile,
  children,
}: {
  item: any
  openFile: OpenFile
  children: ReactNode
}) {
  return (
    <div className="ai-assist-search-hit">
      <FileLink path={item.path} line={item.startLine} openFile={openFile} />
      <span className="ai-assist-search-text">{children}</span>
    </div>
  )
}

function CommentThread({ thread, openFile }: { thread: any; openFile: OpenFile }) {
  const { t } = useTranslation()
  return (
    <PlaceRow item={thread} openFile={openFile}>
      “{thread.text}”
      {thread.resolved && (
        <Note>{t('marked_as_resolved', 'Marked as resolved')}</Note>
      )}
      {(thread.messages ?? []).map((message: any, idx: number) => (
        <div key={idx}>
          <strong>{message.author}</strong>{' '}
          <span className="ai-assist-file-meta">{message.time}</span>:{' '}
          {message.content}
        </div>
      ))}
    </PlaceRow>
  )
}

/** The server's word for a change to a file, in the user's language. */
function fileChangeLabel(change: string, t: TranslateFn) {
  if (change === 'edited') return t('file_action_edited')
  if (change === 'added') return t('file_action_created')
  if (change === 'deleted') return t('file_action_deleted')
  return `${t('file_action_renamed')}: ${change.replace(/^renamed from /, '')}`
}

function changeLabel(type: string, t: TranslateFn) {
  return type === 'added'
    ? t('tracked_change_added')
    : t('tracked_change_deleted')
}

function HistoryDetail({ result, openFile }: { result: any; openFile: OpenFile }) {
  const { t } = useTranslation()
  const versions = (row: any) =>
    t('ai_assist_history_versions', {
      from: row.fromVersion,
      to: row.toVersion,
      defaultValue: 'versions __from__ to __to__',
    })
  const labels = (row: any) =>
    row.changes.map((change: string) => fileChangeLabel(change, t)).join(', ')
  const rows: any[] = result.sessions ?? result.files

  return (
    <div className="ai-assist-tool-detail-files">
      <PdfDetailHeader
        parts={[result.path, [result.from, result.to].filter(Boolean).join(' – ')]}
      />
      {rows.length === 0 && (
        <Note>{t('ai_assist_history_empty', 'No changes in this period.')}</Note>
      )}
      {rows.map((row, idx) => (
        <div key={idx} className="ai-assist-file-row">
          {result.sessions ? (
            <span>
              {row.start} – {row.end}
            </span>
          ) : (
            <FileLink path={row.path} openFile={openFile} />
          )}
          <span className="ai-assist-file-meta">
            {[
              labels(row),
              row.authors.join(', '),
              versions(row),
              row.lastTime,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
      ))}
      {result.readBackTo && (
        <Note>
          {t('ai_assist_history_cut', {
            time: result.readBackTo,
            defaultValue: 'Read back to __time__ only.',
          })}
        </Note>
      )}
    </div>
  )
}

function HistoryDiffDetail({ result, openFile }: { result: any; openFile: OpenFile }) {
  const { t } = useTranslation()
  const header = (
    <PdfDetailHeader
      parts={[
        result.path,
        t('ai_assist_history_versions', {
          from: result.fromVersion,
          to: result.toVersion,
          defaultValue: 'versions __from__ to __to__',
        }),
      ]}
    />
  )
  if (result.ranges) {
    return (
      <div className="ai-assist-tool-detail-search">
        {header}
        {result.ranges.map((range: any, idx: number) => (
          <PlaceRow
            key={idx}
            item={{ ...range, path: result.path }}
            openFile={openFile}
          >
            +{range.addedChars} −{range.deletedChars} · {range.authors.join(', ')}
          </PlaceRow>
        ))}
      </div>
    )
  }
  const changes: any[] = result.changes ?? []
  return (
    <div className="ai-assist-tool-detail-diff">
      {header}
      {changes.length === 0 && (
        <Note>{t('ai_assist_history_empty', 'No changes in this period.')}</Note>
      )}
      {changes.map((change, idx) => (
        <div key={idx}>
          <Note>
            {changeLabel(change.type, t)} · {change.authors.join(', ')}
          </Note>
          <DiffView
            oldText={change.type === 'deleted' ? change.text : ''}
            newText={change.type === 'added' ? change.text : ''}
            startLine={change.startLine}
            path={result.path}
            onLineClick={line => openFile(result.path, line)}
          />
        </div>
      ))}
    </div>
  )
}

/** The detail of a finished call, or null when it has nothing to lay out. */
export function CollaboratorDetail({
  result,
  openFile,
}: {
  result: any
  openFile: OpenFile
}) {
  const { t } = useTranslation()
  if (Array.isArray(result?.comments)) {
    return result.comments.length === 0 ? (
      <Note>{t('ai_assist_no_open_comments', 'No open comments.')}</Note>
    ) : (
      <div className="ai-assist-tool-detail-search">
        {result.comments.map((thread: any) => (
          <CommentThread
            key={thread.threadId}
            thread={thread}
            openFile={openFile}
          />
        ))}
      </div>
    )
  }
  if (Array.isArray(result?.reviews)) {
    return result.reviews.length === 0 ? (
      <Note>
        {t('ai_assist_no_tracked_changes', 'No tracked changes are waiting.')}
      </Note>
    ) : (
      <div className="ai-assist-tool-detail-search">
        {result.reviews.map((change: any, idx: number) => (
          <PlaceRow key={idx} item={change} openFile={openFile}>
            {changeLabel(change.type, t)} · {change.author}
            {change.time && ` · ${change.time}`}
            <div>{change.text}</div>
          </PlaceRow>
        ))}
      </div>
    )
  }
  if (Array.isArray(result?.sessions) || Array.isArray(result?.files)) {
    return <HistoryDetail result={result} openFile={openFile} />
  }
  if (typeof result?.toVersion === 'number') {
    return <HistoryDiffDetail result={result} openFile={openFile} />
  }
  if (result?.threadId) {
    return (
      <div className="ai-assist-tool-detail-search">
        <PlaceRow item={result} openFile={openFile}>
          “{result.text}”{result.comment && <div>{result.comment}</div>}
        </PlaceRow>
      </div>
    )
  }
  return result?.message ? <Note>{result.message}</Note> : null
}
