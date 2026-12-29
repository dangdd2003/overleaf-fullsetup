import HoverHint from '@/shared/components/hover-hint'
import { FC, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Code } from '@phosphor-icons/react'
import { ToolCallRecord, TranscriptEntry, blocksForEntry } from '../../agent/agent-messages'
import { sumDiffStats } from './diff-stats'
import { DiffStatBadge } from './diff-stat-badge'
import { useOpenFileInEditor } from '../../hooks/use-open-file'

function isAppliedFileEdit(call: ToolCallRecord) {
  if (call.isError) return false
  const status = toArgs(call.result).status
  if (call.name === 'rename_symbol') return status === 'renamed'
  return (call.name === 'edit_file' || call.name === 'create_file') &&
    status === 'applied'
}

/** Every call of an assistant turn once, in the order they were made. */
function turnCalls(
  entry: Extract<TranscriptEntry, { role: 'assistant' }>
): ToolCallRecord[] {
  const calls: ToolCallRecord[] = []
  const seenIds = new Set<string>()

  const candidateCalls = [
    ...(entry.toolCalls ?? []),
    ...blocksForEntry({ ...entry, toolCalls: entry.toolCalls ?? [] })
      .filter((b): b is Extract<typeof b, { type: 'tool_call' }> => b.type === 'tool_call')
      .map(b => b.call),
  ]

  for (const call of candidateCalls) {
    if (!call || seenIds.has(call.id)) continue
    seenIds.add(call.id)
    calls.push(call)
  }

  return calls
}

/** The calls of an assistant turn that changed the text of files. */
export function getFileEditCalls(
  entry: Extract<TranscriptEntry, { role: 'assistant' }>
): ToolCallRecord[] {
  return turnCalls(entry).filter(isAppliedFileEdit)
}

function editedPathsOf(call: ToolCallRecord): string[] {
  const args = toArgs(call.args)
  const result = toArgs(call.result)
  const paths =
    call.name === 'rename_symbol'
      ? (Array.isArray(result.files) ? result.files : []).map(
          file => toArgs(file).path
        )
      : [result.path ?? args.path ?? args.filePath ?? args.file]
  return paths.map(p => (typeof p === 'string' ? p.trim() : ''))
}

const bare = (path: unknown) =>
  typeof path === 'string' ? path.replace(/^\/+/, '') : ''

/**
 * The files the edits of a turn changed, where they are now: later moves of
 * the turn are followed, and a file it deleted is left out.
 */
function editedFiles(all: ToolCallRecord[], edits: ToolCallRecord[]) {
  let files: Array<{ call: ToolCallRecord; path: string }> = []
  for (const call of all) {
    const result = toArgs(call.result)
    if (edits.some(edit => edit.id === call.id)) {
      files.push(...editedPathsOf(call).map(path => ({ call, path })))
    } else if (call.name === 'move_file' && result.status === 'moved') {
      const { from, path: to } = result
      if (typeof to !== 'string' || !bare(from)) continue
      files = files.map(file =>
        bare(file.path) === bare(from) ? { ...file, path: to } : file
      )
    } else if (call.name === 'delete_file' && result.status === 'deleted') {
      if (!bare(result.path)) continue
      files = files.filter(file => bare(file.path) !== bare(result.path))
    }
  }
  return files
}

function toArgs(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export type EditedCodeBadgeProps = {
  entry: Extract<TranscriptEntry, { role: 'assistant' }>
  toolCalls?: ToolCallRecord[]
}

export const EditedCodeBadge: FC<EditedCodeBadgeProps> = ({
  entry,
  toolCalls,
}) => {
  const { t } = useTranslation()
  const openFile = useOpenFileInEditor()

  const files = useMemo(() => {
    const edits = toolCalls?.length
      ? toolCalls.filter(isAppliedFileEdit)
      : getFileEditCalls(entry)
    const all = turnCalls(entry)
    const missing = edits.filter(edit => !all.some(call => call.id === edit.id))
    return editedFiles([...missing, ...all], edits)
  }, [toolCalls, entry])

  const calls = useMemo(
    () => [...new Set(files.map(file => file.call))],
    [files]
  )

  // Extract affected file paths
  const paths = useMemo(
    () => [...new Set(files.map(file => file.path).filter(Boolean))],
    [files]
  )

  // Compute diff stats (+added -removed)
  const stats = useMemo(() => sumDiffStats(calls), [calls])

  const primaryCall = calls[0]
  const primaryPath = paths[0] || ''
  const primaryArgs = toArgs(primaryCall?.args)
  const primaryResult = toArgs(primaryCall?.result)
  const rawStartLine = primaryResult.startLine ?? primaryArgs.startLine
  const startLine =
    typeof rawStartLine === 'number' && rawStartLine > 0 ? rawStartLine : 1

  const fileLabel = paths.length > 2
    ? t('ai_assist_edited_code_file_total', {
        total: paths.length,
        defaultValue: 'in __total__ files',
      })
    : paths.length > 0
      ? t('ai_assist_edited_code_in_files', {
          files: paths.join(', '),
          defaultValue: 'in __files__',
        })
      : ''
  const description = primaryPath
    ? t('ai_assist_view_edited_code', {
        file: primaryPath,
        defaultValue: 'View edited code in __file__',
      })
    : t('ai_assist_edited_code', 'Edited code')

  const handleClick = useCallback(() => {
    if (primaryPath) {
      openFile(primaryPath, startLine)
    }

    window.dispatchEvent(new CustomEvent('aiAssist:stickToBottom'))
  }, [primaryPath, startLine, openFile])

  if (calls.length === 0) return null

  return (
    <HoverHint description={description}>
      <button
        type="button"
        className="ai-assist-edited-code-badge"
        onClick={handleClick}
        aria-label={description}
      >
        <Code size={13} className="ai-assist-edited-code-icon" aria-hidden="true" />
        <span className="ai-assist-edited-code-title">
          {t('ai_assist_edited_code', 'Edited code')}
        </span>
        {stats && (stats.added > 0 || stats.removed > 0) && (
          <DiffStatBadge stats={stats} />
        )}
        {fileLabel && (
          <span className="ai-assist-edited-code-file">{fileLabel}</span>
        )}
      </button>
    </HoverHint>
  )
}
