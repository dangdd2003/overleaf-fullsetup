import { LastCompile, LogEntrySummary } from './project-handle'
import { errorExcerpt } from './tools/compile-result'
import { TranscriptEntry } from './agent-messages'

/** What the server compares the build after a fix with (AiAssistFixCheck.mjs). */
export type FixContext = {
  /** The log entry the fix is for; without one, every error before it is. */
  target?: LogEntrySummary & { level: string }
  /** The entries of the last build before the fix. */
  before?: { errors: LogEntrySummary[]; warnings: LogEntrySummary[] }
}

/** What the build after a fix said, as the server reports it. */
export type FixCheck = {
  compiled: boolean
  targetResolved: boolean | null
  newErrors: { file: string | null; line: number | null; message: string }[] | null
  newErrorCount: number | null
  remainingErrors: number | null
}

const MAX_ENTRIES = 200

export function buildFixContext(
  last: LastCompile | null,
  entry?: {
    level?: string
    message?: string
    file?: string | null
    line: number | null
    raw?: string | null
  }
): FixContext {
  const excerpt = entry ? errorExcerpt({ raw: entry.raw }) : null
  return {
    ...(entry?.message
      ? {
          target: {
            level: entry.level ?? 'error',
            message: entry.message,
            file: entry.file ?? null,
            line: entry.line,
            ...(excerpt ? { excerpt } : {}),
          },
        }
      : {}),
    ...(last && last.status !== 'still-building'
      ? {
          before: {
            errors: last.errors.slice(0, MAX_ENTRIES),
            warnings: last.warnings.slice(0, MAX_ENTRIES),
          },
        }
      : {}),
  }
}

/** The check of the last build a fix run made, or null before there is one. */
export function fixCheckOf(transcript: TranscriptEntry[]): FixCheck | null {
  for (let i = transcript.length - 1; i >= 0; i--) {
    const entry = transcript[i]
    if (entry.role !== 'assistant') continue
    for (const { result } of [...entry.toolCalls].reverse()) {
      const check = (result as { fixCheck?: FixCheck } | null | undefined)
        ?.fixCheck
      if (check) return check
    }
  }
  return null
}
