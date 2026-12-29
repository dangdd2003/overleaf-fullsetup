import i18next from 'i18next'
import {
  AgentMessage,
  ModelRole,
  ProviderRetry,
  ProviderSettings,
  RequestMeta,
} from '../providers/types'
import { runWritingTool, StreamingClient } from '../writing-tools/run-writing-tool'
import { packageWarning } from '../texgpt/checks'
import { Reader } from '../utils/finding-text'
import { uniqueLabel } from '../generator/labels'
import { GeneratorProgress, NonResult } from '../generator/types'
import { InsertWhere } from './context'
import { TableHabits } from './hints'
import { ParsedTable, parseTableReply, TableReply } from './parse-output'
import { buildTableRepair, TABLE_SYSTEM, TABLE_SYSTEM_TYPST } from './prompt'
import {
  normalizeTypstTable,
  typstColumns,
  typstTableProblems,
  wrapTypstTable,
} from './typst'
import {
  bodyProblems,
  braceSiunitxCells,
  countColumns,
  splitBody,
} from './columns'
import { spliceBlock, TableEnv, TableShape, wrapTable } from './wrap'
import { missingValues, valuesWarning } from './values'
import { tablePackages } from './packages'

/** Tables are long; `runWritingTool` caps this at the model's own limit. */
const TABLE_MAX_TOKENS = 16384

export type TableWarning = {
  kind: 'structure' | 'env' | 'label' | 'wide' | 'values' | 'package'
  message: string
}

/** What the harness knows about the request, gathered when Generate was pressed. */
export type TableFacts = {
  where: InsertWhere
  habits: TableHabits
  /** Labels the project already uses. */
  labels: Set<string>
  /** The selected table's label: kept whatever the model returns, since \ref's point at it. */
  keepLabel: string | null
  loaded: Set<string>
  docClass: string | null
  /** `\rowcolor` works without another package. */
  colorReady: boolean
  /** The anchor's line around the passage, for `spliceBlock`. */
  around: { lineBefore: string; lineAfter: string; indent: string }
  /** Values the author gave (`givenValues`); empty for descriptions and images. */
  values: string[]
  /** A .typ file. */
  typst?: boolean
}

export type TableResult = {
  kind: 'table'
  env: TableEnv
  spec: string
  label: string | null
  caption: string | null
  /** The rows, trimmed. */
  body: string
  /** The table as inserted, in LaTeX or Typst. */
  latex: string
  /** The passage's new text: `latex` on its own lines. */
  text: string
  /** Where the cursor goes after Insert: the end of the table in `text`. */
  cursorOffset: number
  /** null when a Typst table doesn't tell. */
  columns: number | null
  /** Rows, rules excluded. */
  rows: number | null
  /** Packages the table needs that the project does not load. */
  packages: string[]
  notes: string | null
  warnings: TableWarning[]
  /** The reply as sent, for follow-up and retry conversations. */
  raw: string
}

export type TableOutcome = TableResult | NonResult

export type TableProgress = GeneratorProgress<ParsedTable>

export function coerceEnv(env: string | null): { env: TableEnv; coerced: boolean } {
  if (env === 'tabular' || env === 'tabularx') return { env, coerced: false }
  return { env: 'tabular', coerced: env !== null }
}

/** Whether the caption (and label) are written: not where the float has one, not for a bare tabular. */
function captioned(parsed: TableReply, where: InsertWhere): boolean {
  return where.kind === 'inner' ? !where.hasCaption : parsed.float
}

function shapeOf(
  parsed: TableReply,
  facts: TableFacts,
  label: string | null,
  split?: { rows: Array<{ span: number }> }
): TableShape {
  const show = captioned(parsed, facts.where)
  const rows = split ? split.rows : splitBody(parsed.body).rows
  const widest = Math.max(1, ...rows.map(row => row.span))
  return {
    env: coerceEnv(parsed.env).env,
    spec: parsed.spec ?? 'l'.repeat(widest),
    body: parsed.body,
    caption: show ? parsed.caption : null,
    label: show && parsed.caption ? label : null,
    wide: parsed.wide,
    float: parsed.float,
  }
}

/** The rows streamed so far, wrapped as they will be; null before there are any. */
export function previewLatex(parsed: ParsedTable, facts: TableFacts): string | null {
  if (parsed.kind !== 'table' || !parsed.body.trim()) return null
  if (facts.typst) {
    return wrapTypstTable(parsed, facts.habits.indent, facts.where)
  }
  return wrapTable(shapeOf(parsed, facts, parsed.label), facts.habits, facts.where)
}

/** A complete reply, turned into what the card shows. Pure. */
export function buildTableResult(
  parsed: TableReply,
  raw: string,
  facts: TableFacts
): TableResult | { kind: 'empty' } {
  const { typst = false } = facts
  const written = typst
    ? normalizeTypstTable(parsed.body)
    : parsed.body.trim()
  if (!written) return { kind: 'empty' }
  const body =
    typst || !parsed.spec
      ? written
      : braceSiunitxCells(written, parsed.spec, facts.habits.columnTypes)
  const warnings: TableWarning[] = []

  // Typst has one table function
  const { env, coerced } = coerceEnv(typst ? null : parsed.env)
  if (coerced) {
    warnings.push({
      kind: 'env',
      message: i18next.t(
        'ai_assist_table_written_as_tabular',
        'Written as tabular: __env__ is not supported here.',
        { env: parsed.env }
      ),
    })
  }

  let label: string | null = null
  if (captioned(parsed, facts.where) && parsed.caption) {
    if (facts.keepLabel) {
      label = facts.keepLabel
    } else if (parsed.label) {
      label = uniqueLabel(parsed.label, facts.labels)
      if (label !== parsed.label) {
        warnings.push({
          kind: 'label',
          message: i18next.t(
            'ai_assist_generator_label_renamed',
            'Label renamed to __label__: __wanted__ is already used.',
            { label, wanted: parsed.label }
          ),
        })
      }
    }
  }

  if (!typst && parsed.wide && parsed.float && facts.where.kind === 'float' && !facts.habits.twoColumn) {
    warnings.push({
      kind: 'wide',
      message: i18next.t(
        'ai_assist_table_placed_normal',
        'Placed as a normal table: the document has one column.'
      ),
    })
  }

  const split = typst ? { rows: [] } : splitBody(body)
  const shape = typst
    ? {
        spec: '',
        body,
        caption: captioned(parsed, facts.where) ? parsed.caption : null,
        label,
        float: parsed.float,
      }
    : shapeOf({ ...parsed, body }, facts, label, split)
  const latex = typst
    ? wrapTypstTable(shape, facts.habits.indent, facts.where)
    : wrapTable(shape as TableShape, facts.habits, facts.where)
  // A label is only written with a figure
  if (typst && !(latex.startsWith('#figure(') && shape.caption)) {
    shape.label = null
  }
  const spliced = spliceBlock(latex, facts.around)

  const missing = valuesWarning(missingValues(facts.values, written))
  if (missing) warnings.push({ kind: 'values', message: missing })

  const packages = typst
    ? []
    : tablePackages(
        latex,
        shape.spec,
        parsed.packages,
        facts.loaded,
        facts.docClass,
        facts.colorReady
      )
  const note = packageWarning(packages)
  if (note) warnings.push({ kind: 'package', message: note.message })

  return {
    kind: 'table',
    env,
    spec: shape.spec,
    label: shape.label,
    caption: shape.caption,
    body,
    latex,
    text: spliced.text,
    cursorOffset: spliced.blockEnd,
    columns: typst
      ? typstColumns(body) || null
      : countColumns(shape.spec, facts.habits.columnTypes).count,
    rows: typst ? null : split.rows.length,
    packages,
    notes: parsed.notes,
    warnings,
    raw,
  }
}

function outcomeFromParsed(parsed: ParsedTable, raw: string, facts: TableFacts): TableOutcome {
  if (parsed.kind === 'cannot') {
    return parsed.reason.trim().toLowerCase() === 'no-image'
      ? { kind: 'imageUnsupported' }
      : { kind: 'cannot', reason: parsed.reason }
  }
  return buildTableResult(parsed, raw, facts)
}

function problemsFromParsed(
  parsed: ParsedTable,
  facts: TableFacts,
  reader: Reader = 'model'
): string[] {
  if (parsed.kind !== 'table') return []
  if (!parsed.body.trim()) {
    return [
      facts.typst
        ? 'Reply with a <table label="…"> block whose <body> holds the table(...) call.'
        : 'Reply with a <table env="…" spec="…" label="…"> block whose <body> holds the rows.',
    ]
  }
  if (facts.typst) {
    const caption = captioned(parsed, facts.where) ? parsed.caption : null
    return typstTableProblems(parsed.body, caption, reader)
  }
  const problems: string[] = []
  let columns = Infinity
  if (parsed.spec) {
    const counted = countColumns(parsed.spec, facts.habits.columnTypes, reader)
    problems.push(...counted.problems)
    columns = counted.count
  } else {
    problems.push('Give the column spec in spec="…".')
  }
  problems.push(...bodyProblems(parsed.body, columns, reader))
  return problems
}

/** The outcome of a finished reply. */
export function tableOutcomeOf(raw: string, facts: TableFacts): TableOutcome {
  return outcomeFromParsed(
    parseTableReply(raw, true, facts.typst),
    raw,
    facts
  )
}

/** What in a finished reply would not compile: what a repair turn should fix. */
export function tableProblems(raw: string, facts: TableFacts): string[] {
  return problemsFromParsed(parseTableReply(raw, true, facts.typst), facts)
}

/** A version kept despite its problems says so first. */
function withProblems(result: TableResult, problems: string[]): TableResult {
  if (problems.length === 0) return result
  return {
    ...result,
    warnings: [
      {
        kind: 'structure',
        message: i18next.t(
          'ai_assist_table_may_not_compile',
          'This table may not compile: __problem__',
          { problem: problems[0] }
        ),
      },
      ...result.warnings,
    ],
  }
}

/**
 * One table request: a model call, its reply turned into a result
 * deterministically, and one repair turn when the reply would not compile.
 * The repair is kept only when it has fewer problems; a failed repair keeps
 * the first version, which then says it may not compile.
 */
export async function generateTable({
  messages,
  facts,
  settings,
  signal,
  onProgress,
  client,
  onRetry,
  modelOverride,
  onMeta,
}: {
  messages: AgentMessage[]
  facts: TableFacts
  settings: ProviderSettings
  signal?: AbortSignal
  onProgress: (progress: TableProgress) => void
  client?: StreamingClient
  /** Each scheduled retry of the model call, and null once output flows again. */
  onRetry?: (retry: ProviderRetry | null) => void
  modelOverride?: ModelRole
  onMeta?: (meta: RequestMeta) => void
}): Promise<TableOutcome> {
  const call = (conversation: AgentMessage[], onText: (text: string) => void) =>
    runWritingTool({
      settings,
      system: facts.typst ? TABLE_SYSTEM_TYPST : TABLE_SYSTEM,
      editorFeature: 'table',
      messages: conversation,
      maxTokens: TABLE_MAX_TOKENS,
      signal,
      onText,
      onRetry,
      client,
      retryPolicy: 'interactive',
      modelOverride,
      onMeta,
    })

  const raw = await call(messages, text =>
    onProgress({
      stage: 'writing',
      reply: parseTableReply(text, false, facts.typst),
    })
  )
  const parsed = parseTableReply(raw, true, facts.typst)
  const first = outcomeFromParsed(parsed, raw, facts)
  const problems = problemsFromParsed(parsed, facts)
  if (first.kind === 'cannot' || first.kind === 'imageUnsupported' || problems.length === 0) {
    return first
  }

  onProgress({ stage: 'repairing' })
  try {
    const repairedRaw = await call(
      [
        ...messages,
        { role: 'assistant', content: raw },
        { role: 'user', content: buildTableRepair(problems) },
      ],
      () => {}
    )
    const repairedParsed = parseTableReply(repairedRaw, true, facts.typst)
    const second = outcomeFromParsed(repairedParsed, repairedRaw, facts)
    const left = problemsFromParsed(repairedParsed, facts)
    if (second.kind === 'table' && (first.kind !== 'table' || left.length < problems.length)) {
      return withProblems(
        second,
        problemsFromParsed(repairedParsed, facts, 'author')
      )
    }
  } catch (error) {
    if (signal?.aborted) throw error
    // The first version, with its problems, is still worth showing
  }
  return first.kind === 'table'
    ? withProblems(first, problemsFromParsed(parsed, facts, 'author'))
    : first
}
