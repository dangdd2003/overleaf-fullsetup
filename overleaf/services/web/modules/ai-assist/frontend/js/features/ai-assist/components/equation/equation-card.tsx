import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ParsedEquation } from '../../equation/parse-output'
import { EquationResult } from '../../equation/generate'
import type { RetryingState } from '../../agent/agent-state'
import { MathKind } from '../../equation/context'
import { previewTex } from '../../equation/math-render'
import { normalizeBody } from '../../equation/wrap'
import { normalizeTypstBody } from '../../equation/typst'
import { GeneratorPhase, Versioned } from '../../generator/types'
import { GeneratorCard } from '../generator/generator-card'
import { StreamingCodeBlock } from '../generator/streaming-text'
import { DiffText } from '../writing-tools/diff-text'
import { CodeBlock } from '../texgpt/texgpt-result'
import { MathPreview } from './math-preview'
import { typstMathToLatex } from '@/features/source-editor/languages/typst/math/to-latex'

/** One result, with the conversation that produced it (for follow-ups and retries). */
export type EquationVersion = Versioned<EquationResult>

export type EquationPhase = GeneratorPhase<ParsedEquation>

export type EquationCardProps = {
  /** The prompt, or "From image". */
  title: string
  /** A provider retry while streaming; see GeneratorCard. */
  retry?: RetryingState | null
  imageAttached: boolean
  phase: EquationPhase
  versions: EquationVersion[]
  index: number
  onIndex: (index: number) => void
  /** The passage as it was when Generate was pressed. */
  original: string
  /** Inside math: how the body previews. */
  math?: MathKind
  /** The author's definitions, for the preview. */
  definitions: string
  /** A .typ file: the math is Typst. */
  typst?: boolean
  applyEdits: boolean
  onApplyEdits: (value: boolean) => void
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

/** The review card under the passage. Renders only; the host decides. */
export function EquationCard(props: EquationCardProps) {
  const { t } = useTranslation()
  const { phase, versions, index } = props
  const current: EquationVersion | undefined = versions[index]
  const [failedTex, setFailedTex] = useState<string | null>(null)

  const editsLabel =
    current?.editCount === 1
      ? t('ai_assist_equation_apply_edit', 'Also apply 1 small edit around it')
      : t('ai_assist_equation_apply_edits', 'Also apply __count__ small edits around it', {
          count: current?.editCount ?? 0,
        })

  /** The math typeset, or for Typst that MathJax cannot show, its source. */
  const preview = (form: EquationResult['form'], body: string) => {
    if (!props.typst) {
      return (
        <MathPreview
          {...previewTex(form, body, props.math)}
          definitions={props.definitions}
          onFailed={setFailedTex}
        />
      )
    }
    const tex = typstMathToLatex(body)
    return tex === null ? (
      <div className="ai-generator-latex ai-equation-latex">
        <CodeBlock code={body} language="typst" />
      </div>
    ) : (
      <MathPreview
        tex={tex}
        display={form !== 'inline' && !(form === 'body' && props.math === 'inline')}
        definitions=""
        typst
        onFailed={setFailedTex}
      />
    )
  }

  /** Why the result must not read as done; null when it may. */
  const doubt = () => {
    if (!current) return null
    if (current.warnings.some(warning => warning.kind === 'problem')) {
      return t(
        'ai_assist_equation_status_problem',
        'Check before inserting: this may not compile.'
      )
    }
    const tex = props.typst
      ? typstMathToLatex(current.body)
      : previewTex(current.form, current.body, props.math).tex
    return tex === null || tex === failedTex
      ? t(
          'ai_assist_equation_status_no_preview',
          'No preview: check the code before inserting.'
        )
      : null
  }

  const streamingPreview = (() => {
    if (phase.name !== 'streaming') return null
    const reply = phase.reply
    if (reply?.kind !== 'equation') return null
    if (reply.bodyComplete) {
      const body = (props.typst ? normalizeTypstBody : normalizeBody)(
        reply.body
      ).body
      if (!body) return null
      return preview(reply.form ?? 'display', body)
    }
    if (reply.body) {
      return (
        <div className="ai-generator-latex ai-equation-latex">
          <StreamingCodeBlock
            code={reply.body}
            isLive
            language={props.typst ? 'typst' : 'latex'}
          />
        </div>
      )
    }
    return null
  })()

  return (
    <GeneratorCard
      text={{
        kind: t('ai_assist_equation_label', 'Equation'),
        completedVerb: 'Typeset',
        label: t('ai_assist_equation_card', 'Generated equation'),
        noProvider: t(
          'ai_assist_equation_no_provider',
          'AI is currently unavailable. Please contact your administrator.'
        ),
        cannot: t('ai_assist_equation_cannot', 'The equation generator cannot help with this request.'),
        imageUnsupported: t(
          'ai_assist_equation_image_unsupported',
          "AI cannot read images here. Please describe the equation in words."
        ),
        repairing: props.typst
          ? t('ai_assist_equation_repairing_typst', 'Fixing the Typst…')
          : t('ai_assist_equation_repairing', 'Fixing the LaTeX…'),
        followUpPlaceholder: t('ai_assist_equation_follow_up', 'Ask for changes, e.g. only the first one'),
        retry: t('ai_assist_writing_tools_retry', 'Retry'),
      }}
      className="ai-equation-card"
      title={props.title}
      imageAttached={props.imageAttached}
      phase={phase}
      versionCount={versions.length}
      index={index}
      onIndex={props.onIndex}
      durationMs={props.durationMs}
      copyText={current?.wrapped ?? null}
      streamingPreview={streamingPreview}
      retry={props.retry}
      notes={current?.notes ?? null}
      warnings={current?.warnings ?? []}
      doubt={doubt()}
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
          {preview(current.form, current.body)}
          <details className="ai-generator-latex-details">
            <summary>
              {props.typst ? 'Typst' : t('ai_assist_equation_latex', 'LaTeX')}
            </summary>
            <div className="ai-generator-latex ai-equation-latex">
              <CodeBlock
                code={current.wrapped}
                language={props.typst ? 'typst' : 'latex'}
              />
            </div>
          </details>
          <p className="ai-generator-section-title">
            {t('ai_assist_equation_changes', 'Changes')}
          </p>
          <div className="ai-writing-tools-text ai-generator-diff ai-equation-diff">
            <DiffText
              original={props.original}
              result={props.applyEdits ? current.withEdits : current.equationOnly}
            />
          </div>
          {current.editCount > 0 && (
            <label className="ai-texgpt-packages ai-equation-edits">
              <input
                type="checkbox"
                checked={props.applyEdits}
                onChange={event => props.onApplyEdits(event.target.checked)}
              />
              {editsLabel}
            </label>
          )}
          {current.editsSkipped && (
            <p className="ai-writing-tools-status">
              {t('ai_assist_equation_edits_skipped', 'Edits around it were skipped.')}
            </p>
          )}
        </>
      )}
    </GeneratorCard>
  )
}
