import i18next from 'i18next'
import {
  AgentMessage,
  ModelRole,
  ProviderRetry,
  ProviderSettings,
  RequestMeta,
} from '../providers/types'
import { runWritingTool, StreamingClient } from '../writing-tools/run-writing-tool'
import { missingPackages, packageWarning } from '../texgpt/checks'
import { typstProblems } from '../writing-tools/typst'
import { CursorWhere } from './context'
import {
  EquationForm,
  hasEquationBlock,
  ParsedEquation,
  parseEquationReply,
} from './parse-output'
import {
  buildEquationRepair,
  EQUATION_SYSTEM,
  EQUATION_SYSTEM_TYPST,
} from './prompt'
import {
  normalizeTypstBody,
  resolveTypstForm,
  TypstNames,
  unknownMathNames,
  wrapTypstEquation,
} from './typst'
import { alignEdges, guardPassage, normalizeSlots, SLOT } from './checks'
import { MathProblems, previewTex } from './math-render'
import {
  isBlockForm,
  isNumbered,
  joinAround,
  normalizeBody,
  resolveForm,
  uniqueLabel,
  wrapEquation,
} from './wrap'

/** An equation and its passage are short; `runWritingTool` caps it at the model's limit. */
export const EQUATION_MAX_TOKENS = 4096

export type EquationWarning = {
  kind: 'form' | 'label' | 'math' | 'package' | 'problem'
  message: string
}

/** What the harness knows about the request, gathered when Generate was pressed. */
export type EquationFacts = {
  where: CursorWhere
  /** The passage, split at the anchor (the selection taken out). */
  before: string
  selection: string
  after: string
  /** Indentation of the anchor's line, for block forms. */
  indent: string
  /** Labels the project already uses. */
  labels: Set<string>
  parenInline: boolean
  loaded: Set<string>
  docClass: string | null
  /** A .typ file; `numbering` says whether its equations can be referred to. */
  typst?: boolean
  numbering?: boolean
  /** What a .typ file defines and imports, for names in math. */
  names?: TypstNames
  /** A Markdown file: its own structure must survive the edits around. */
  markdown?: boolean
  /**
   * The request showed none of the text around the cursor (a picture is the
   * source and the text there has math), so the reply's passage means nothing.
   */
  passageHidden?: boolean
}

export type EquationResult = {
  kind: 'equation'
  form: EquationForm
  label: string | null
  body: string
  /** The equation as inserted. */
  wrapped: string
  /** The passage's new text, with the edits around the equation. */
  withEdits: string
  /** The passage's new text with the equation alone. */
  equationOnly: string
  /** Runs of edits outside the equation; 0 hides the checkbox. */
  editCount: number
  /** The guards dropped the model's edits. */
  editsSkipped: boolean
  /** Packages the equation needs that the project does not load. */
  packages: string[]
  notes: string | null
  warnings: EquationWarning[]
  /** The reply as sent, for follow-up and retry conversations. */
  raw: string
}

export type EquationOutcome =
  | EquationResult
  | { kind: 'cannot'; reason: string }
  | { kind: 'imageUnsupported' }
  | { kind: 'empty' }

export type EquationProgress =
  | { stage: 'writing'; reply: ParsedEquation }
  | { stage: 'repairing' }

/** A complete reply, turned into what the card shows. Pure. */
export function buildResult(
  parsed: Extract<ParsedEquation, { kind: 'equation' }>,
  raw: string,
  facts: EquationFacts
): EquationResult | { kind: 'empty' } {
  const { typst = false } = facts
  const normalized = (typst ? normalizeTypstBody : normalizeBody)(parsed.body)
  if (!normalized.body) return { kind: 'empty' }
  const warnings: EquationWarning[] = []

  const { form, coerced } = (typst ? resolveTypstForm : resolveForm)(
    parsed.form,
    normalized.body,
    facts.where
  )
  if (coerced && facts.where.kind === 'text') {
    warnings.push({
      kind: 'form',
      message: i18next.t(
        'ai_assist_equation_placed_inline',
        'Placed as inline math: display math cannot go here.'
      ),
    })
  }

  let label: string | null = null
  const wanted = parsed.label ?? normalized.label
  const labelled = typst
    ? form === 'display' && facts.numbering
    : isNumbered(form)
  if (wanted && labelled) {
    label = uniqueLabel(wanted, facts.labels)
    if (label !== wanted) {
      warnings.push({
        kind: 'label',
        message: i18next.t(
          'ai_assist_generator_label_renamed',
          'Label renamed to __label__: __wanted__ is already used.',
          { label, wanted }
        ),
      })
    }
  }

  const wrapped = (typst ? wrapTypstEquation : wrapEquation)({
    form,
    body: normalized.body,
    label,
    indent: facts.indent,
    parenInline: facts.parenInline,
  })
  const block = isBlockForm(form)
  const equationOnly = joinAround(facts.before, wrapped, facts.after, block)

  let withEdits = equationOnly
  let editCount = 0
  let editsSkipped = false
  if (parsed.passage !== null && !facts.passageHidden) {
    const reply = alignEdges(normalizeSlots(parsed.passage), facts.before + SLOT + facts.after)
    const guard = guardPassage(
      facts,
      reply,
      typst ? 'typst' : facts.markdown ? 'markdown' : 'latex'
    )
    // A reference to a label that is not written would not compile
    const dangling = typst && wanted && !label && reply.includes(`@${wanted}`)
    if (guard.ok && !dangling) {
      const [left, right] = reply.split(SLOT)
      withEdits = joinAround(left, wrapped, right, block)
      editCount = guard.editCount
    } else {
      editsSkipped = true
    }
  }

  // Typst has no packages to add to a preamble
  const packages = typst
    ? []
    : missingPackages(wrapped, parsed.packages, facts.loaded, facts.docClass)
  const note = packageWarning(packages)
  if (note) warnings.push({ kind: 'package', message: note.message })

  return {
    kind: 'equation',
    form,
    label,
    body: normalized.body,
    wrapped,
    withEdits,
    equationOnly,
    editCount,
    editsSkipped,
    packages,
    notes: parsed.notes,
    warnings,
    raw,
  }
}

/** The outcome of a finished reply. */
export function outcomeOf(raw: string, facts: EquationFacts): EquationOutcome {
  const parsed = parseEquationReply(raw, true)
  if (parsed.kind === 'cannot') {
    return parsed.reason.trim().toLowerCase() === 'no-image'
      ? { kind: 'imageUnsupported' }
      : { kind: 'cannot', reason: parsed.reason }
  }
  return buildResult(parsed, raw, facts)
}

/** MathJax's view of a body; null when MathJax cannot load (then nothing is checked). */
export type MathChecker = (tex: string, display: boolean) => Promise<MathProblems | null>

type Attempt = {
  outcome: EquationOutcome
  problems: string[]
  /** What the author is told when the problems are kept. */
  notice: string | null
}

/** A version kept despite its problems says so first. */
function withProblems({ outcome, notice }: Attempt): EquationOutcome {
  if (outcome.kind !== 'equation' || !notice) return outcome
  return {
    ...outcome,
    warnings: [{ kind: 'problem', message: notice }, ...outcome.warnings],
  }
}

/** The outcome of a reply, and what a repair turn should fix in it. */
async function assess(
  raw: string,
  facts: EquationFacts,
  checkMath?: MathChecker
): Promise<Attempt> {
  const outcome = outcomeOf(raw, facts)
  if (outcome.kind !== 'equation') {
    return { outcome, problems: [], notice: null }
  }
  const problems: string[] = []
  let notice: string | null = null
  const mayNotCompile = (problem: string) => {
    notice ??= i18next.t(
      'ai_assist_equation_may_not_compile',
      'This equation may not compile: __problem__',
      { problem }
    )
  }
  if (!hasEquationBlock(raw)) {
    notice = i18next.t(
      'ai_assist_equation_unexpected_reply',
      'The reply was not in the expected form; check the equation.'
    )
    problems.push('Reply with an <equation form="…" label="…">…</equation> block, then the <passage>.')
  }
  const parsed = parseEquationReply(raw, true)
  if (parsed.kind === 'equation' && parsed.passage !== null) {
    const slots = normalizeSlots(parsed.passage).split(SLOT).length - 1
    if (slots !== 1) problems.push(`The <passage> must contain ${SLOT} exactly once.`)
  }
  if (facts.typst && outcome.body) {
    const found = problems.length
    if (/\\[A-Za-z]{2,}/.test(outcome.body)) {
      problems.push('This is Typst math: no backslash commands such as \\frac.')
    }
    if (/(?<!\\)\$/.test(outcome.body)) {
      problems.push('Write the body without dollar signs.')
    }
    problems.push(...typstProblems('', outcome.wrapped))
    if (problems.length > found) mayNotCompile(problems[found])
    // a LaTeX command, reported above, would read as a name
    const unknown = /\\[A-Za-z]{2,}/.test(outcome.body)
      ? []
      : unknownMathNames(outcome.body, facts.names?.defined ?? new Set())
    const names = unknown.join(', ')
    if (unknown.length > 0 && facts.names?.importsAll) {
      outcome.warnings.push({
        kind: 'math',
        message: i18next.t(
          'ai_assist_equation_typst_names_unchecked',
          'Check that an import defines __names__.',
          { names }
        ),
      })
    } else if (unknown.length > 0) {
      problems.push(
        `Unknown variable: ${names}. Letters written together are one name: write a product as a c, or put words in quotes.`
      )
      mayNotCompile(
        i18next.t(
          'ai_assist_equation_typst_unknown_names',
          'unknown variable __names__ (write a product as a c, or put words in quotes).',
          { names }
        )
      )
    }
  } else if (checkMath) {
    const math = facts.where.kind === 'math' ? facts.where.math : undefined
    const preview = previewTex(outcome.form, outcome.body, math)
    const found = await checkMath(preview.tex, preview.display)
    for (const error of found?.errors ?? []) {
      problems.push(`MathJax cannot read the body: ${error}`)
      mayNotCompile(error)
    }
    for (const macro of found?.undefinedMacros ?? []) {
      outcome.warnings.push({
        kind: 'math',
        message: i18next.t(
          'ai_assist_equation_preview_macro',
          "The preview can't show __macro__; check that it compiles.",
          { macro }
        ),
      })
    }
  }
  return { outcome, problems, notice }
}

/**
 * One equation request: a model call, its reply turned into a result
 * deterministically, and — only when the reply has no equation block, a
 * broken slot or math MathJax cannot read — one repair turn that shows the
 * model its reply and the problems. The repaired version is kept only when
 * it has fewer problems; a failed repair keeps the first version.
 */
export async function generateEquation({
  messages,
  facts,
  settings,
  signal,
  onProgress,
  client,
  checkMath,
  onRetry,
  modelOverride,
  onMeta,
}: {
  messages: AgentMessage[]
  facts: EquationFacts
  settings: ProviderSettings
  signal?: AbortSignal
  onProgress: (progress: EquationProgress) => void
  client?: StreamingClient
  checkMath?: MathChecker
  /** Each scheduled retry of the model call, and null once output flows again. */
  onRetry?: (retry: ProviderRetry | null) => void
  modelOverride?: ModelRole
  onMeta?: (meta: RequestMeta) => void
}): Promise<EquationOutcome> {
  const call = (conversation: AgentMessage[], onText: (text: string) => void) =>
    runWritingTool({
      settings,
      system: facts.typst ? EQUATION_SYSTEM_TYPST : EQUATION_SYSTEM,
      editorFeature: 'equation',
      messages: conversation,
      maxTokens: EQUATION_MAX_TOKENS,
      signal,
      onText,
      onRetry,
      client,
      retryPolicy: 'interactive',
      modelOverride,
      onMeta,
    })

  const raw = await call(messages, text =>
    onProgress({ stage: 'writing', reply: parseEquationReply(text, false) })
  )
  const first = await assess(raw, facts, checkMath)
  if (first.problems.length === 0) return first.outcome

  onProgress({ stage: 'repairing' })
  try {
    const repairedRaw = await call(
      [
        ...messages,
        { role: 'assistant', content: raw },
        { role: 'user', content: buildEquationRepair(first.problems) },
      ],
      () => {}
    )
    const second = await assess(repairedRaw, facts, checkMath)
    if (second.outcome.kind === 'equation' && second.problems.length < first.problems.length) {
      return withProblems(second)
    }
  } catch (error) {
    if (signal?.aborted) throw error
    // The first version, with its problems, is still worth showing
  }
  return withProblems(first)
}
