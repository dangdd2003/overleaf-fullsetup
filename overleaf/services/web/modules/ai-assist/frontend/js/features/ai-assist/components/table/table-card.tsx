import { useTranslation } from 'react-i18next'
import type { RetryingState } from '../../agent/agent-state'
import { GeneratorPhase, Versioned } from '../../generator/types'
import { TableResult } from '../../table/generate'
import { ParsedTable } from '../../table/parse-output'
import { GeneratorCard } from '../generator/generator-card'
import { StreamingCodeBlock } from '../generator/streaming-text'
import { CodeBlock } from '../texgpt/texgpt-result'
import { DiffText } from '../writing-tools/diff-text'

export type TableVersion = Versioned<TableResult>

type TablePhase = GeneratorPhase<ParsedTable>

export type TableCardProps = {
  /** The prompt, "From pasted data", "From selection" or "From image". */
  title: string
  imageAttached: boolean
  phase: TablePhase
  versions: TableVersion[]
  index: number
  onIndex: (index: number) => void
  /** The selection the table replaces; empty at a cursor. */
  original: string
  /** The rows streamed so far, wrapped; null before there are any. */
  streamingCode: string | null
  /** A provider retry while the rows stream; see GeneratorCard. */
  retry?: RetryingState | null
  canAddPackages: boolean
  addPackages: boolean
  onAddPackages: (value: boolean) => void
  stale: boolean
  followUp: string
  onFollowUp: (value: string) => void
  onSendFollowUp: () => void
  onStop: () => void
  onRetry: () => void
  onTryWithFast?: () => void
  onRetryAdvanced?: () => void
  usedFallbackFast?: boolean
  onEditPrompt: () => void
  onDiscard: () => void
  durationMs?: number
  onInsert: () => void
  onConsent: () => void
}

/** A Typst table is a `#figure` or `#table` call; LaTeX never starts so. */
function codeLanguage(code: string) {
  return /^\s*(#|(figure|table)\()/.test(code) ? 'typst' : 'latex'
}

function ruleStyle(body: string): string | null {
  if (/\\(?:top|mid|bottom)rule\b/.test(body)) return 'booktabs'
  if (/\\hline\b/.test(body)) return '\\hline'
  return null
}

/**
 * The review card under the insertion point, on the equation card's
 * template (the redesign comes later): the LaTeX, and Changes when a
 * selection is replaced. Renders only; the host decides.
 */
export function TableCard(props: TableCardProps) {
  const { t } = useTranslation()
  const current: TableVersion | undefined = props.versions[props.index]

  const summary = current
    ? [
        current.columns === null
          ? null
          : current.columns === 1
            ? t('ai_assist_table_one_column', '1 column')
            : t('ai_assist_table_columns', '__count__ columns', { count: current.columns }),
        current.rows === null
          ? null
          : current.rows === 1
            ? t('ai_assist_table_one_row', '1 row')
            : t('ai_assist_table_rows', '__count__ rows', { count: current.rows }),
        ruleStyle(current.body),
      ]
        .filter(Boolean)
        .join(' · ')
    : ''

  return (
    <GeneratorCard
      retry={props.retry}
      text={{
        kind: t('ai_assist_table_label', 'Table'),
        completedVerb: 'Generated',
        label: t('ai_assist_table_card', 'Generated table'),
        noProvider: t(
          'ai_assist_table_no_provider',
          'AI is currently unavailable. Please contact your administrator.'
        ),
        cannot: t('ai_assist_table_cannot', 'The table generator cannot help with this request.'),
        imageUnsupported: t(
          'ai_assist_table_image_unsupported',
          "AI cannot read images here. Please paste the cells as text."
        ),
        repairing: t('ai_assist_table_repairing', 'Fixing the table…'),
        followUpPlaceholder: t(
          'ai_assist_table_follow_up',
          'Ask for changes, e.g. merge the first two columns'
        ),
        retry: t('ai_assist_table_regenerate', 'Regenerate'),
      }}
      className="ai-table-card"
      title={props.title}
      imageAttached={props.imageAttached}
      phase={props.phase}
      versionCount={props.versions.length}
      index={props.index}
      onIndex={props.onIndex}
      durationMs={props.durationMs}
      copyText={current?.latex ?? null}
      streamingPreview={
        props.streamingCode ? (
          <div className="ai-generator-latex ai-table-latex">
            <StreamingCodeBlock
              code={props.streamingCode}
              isLive
              language={codeLanguage(props.streamingCode)}
            />
          </div>
        ) : null
      }
      notes={current?.notes ?? null}
      warnings={current?.warnings ?? []}
      packages={current?.packages ?? []}
      canAddPackages={props.canAddPackages}
      addPackages={props.addPackages}
      onAddPackages={props.onAddPackages}
      stale={props.stale}
      followUp={props.followUp}
      onFollowUp={props.onFollowUp}
      onSendFollowUp={props.onSendFollowUp}
      onStop={props.onStop}
      onRetry={props.onRetry}
      onTryWithFast={props.onTryWithFast}
      onRetryAdvanced={props.onRetryAdvanced}
      usedFallbackFast={props.usedFallbackFast}
      onEditPrompt={props.onEditPrompt}
      onDiscard={props.onDiscard}
      onInsert={props.onInsert}
      onConsent={props.onConsent}
    >
      {current && (
        <>
          <p className="ai-table-summary">{summary}</p>
          <div className="ai-generator-latex ai-table-latex">
            <CodeBlock
              code={current.latex}
              language={codeLanguage(current.latex)}
            />
          </div>
          {props.original.trim() && (
            <>
              <p className="ai-generator-section-title">
                {t('ai_assist_table_changes', 'Changes')}
              </p>
              <div className="ai-writing-tools-text ai-generator-diff ai-table-diff">
                <DiffText original={props.original} result={current.text} />
              </div>
            </>
          )}
        </>
      )}
    </GeneratorCard>
  )
}
