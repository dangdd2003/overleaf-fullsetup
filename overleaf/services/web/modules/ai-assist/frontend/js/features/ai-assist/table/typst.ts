import { findingText, Reader } from '../utils/finding-text'
import { findSyntaxErrors } from '@/features/source-editor/languages/typst/linter/parser'
import { walkTypst } from '@/features/source-editor/languages/typst/walk-typst'
import {
  calledAt,
  spansAround,
  type TypstSpan,
  typstSpans,
} from '../equation/typst'
import { typstPlace, typstProblems } from '../writing-tools/typst'
import { stripFences } from '../writing-tools/parse-output'
import type { InsertWhere, TableWhere } from './context'

/** Where the body goes in the arguments of a figure; null when it can't. */
function inArguments(
  doc: string,
  spans: TypstSpan[],
  { inner, end }: TypstSpan,
  anchor: { from: number; to: number }
): TableWhere | null {
  const read = (from: number, to: number) => {
    let text = doc.slice(from, to)
    // Commas in brackets and strings are not between arguments
    for (const { open, close } of spans.toReversed()) {
      if (open < from || close > to) continue
      const size = close - open
      text =
        text.slice(0, open - from) +
        '_'.repeat(size) +
        text.slice(open - from + size)
    }
    return text.trim()
  }
  const before = read(inner, anchor.from)
  const after = read(anchor.to, end)
  const isNamed = (part: string) => /^\s*(?:[\w-]+\s*:|$)/.test(part)
  if (
    (before && !before.endsWith(',')) ||
    ![before, after].every(text => text.split(',').every(isNamed))
  ) {
    return null
  }
  const comma = after !== '' && !after.startsWith(',')
  return { kind: 'inner', hasCaption: true, code: true, comma }
}

/** `tableWhere` for Typst. */
export function typstTableWhere(
  doc: string,
  anchor: { from: number; to: number }
): TableWhere {
  const selection = doc.slice(anchor.from, anchor.to)
  if (selection.trim() && typstProblems('', selection).length > 0) {
    return { kind: 'refused', reason: 'selection' }
  }
  const place = typstPlace(doc, anchor.from)
  if (place !== 'markup' && place !== 'code') {
    return { kind: 'refused', reason: 'here' }
  }
  const spans = typstSpans(doc)
  const around = spansAround(spans, anchor.from)
  const calls = around
    .filter(span => span.type === 'code')
    .map(span => calledAt(doc, span.open) ?? '')
  if (calls.some(name => /^(table|grid)/.test(name))) {
    return { kind: 'refused', reason: 'table' }
  }
  const at = around.findLastIndex(
    span => span.type === 'code' && calledAt(doc, span.open) === 'figure'
  )
  // Code, such as other arguments, only takes a table as a figure's body
  if (place === 'code') {
    const where =
      at !== -1 && at === around.length - 1
        ? inArguments(doc, spans, around[at], anchor)
        : null
    return where ?? { kind: 'refused', reason: 'here' }
  }
  if (at === -1) return { kind: 'float' }
  // In the caption or another named argument
  const inner = around[at + 1]
  if (!inner) return { kind: 'refused', reason: 'here' }
  const { open } = inner
  if (/(?<!\bbody)\s*:\s*$/.test(doc.slice(Math.max(0, open - 40), open))) {
    return { kind: 'refused', reason: 'here' }
  }
  // A caption is an argument of the figure, so only the table goes in one
  return { kind: 'inner', hasCaption: true, code: false }
}

export const isTypstTable = (text: string) =>
  /^\s*#?(?:figure|table)\s*\(/.test(text) && /\btable\s*\(/.test(text)

/** The cells written as `[…]`, for checking that no value got lost. */
export const typstCells = (text: string) =>
  [...text.matchAll(/\[([^[\]]*)\]/g)].map(match => match[1])

/** The number of columns; 0 when it cannot be told. */
export function typstColumns(body: string): number {
  const match = /\bcolumns:\s*(?:(\d+)|\(([^()]*)\))/.exec(body)
  if (!match) return 0
  if (match[1]) return Number(match[1])
  return match[2].split(',').filter(part => part.trim()).length
}

/** The `table(…)` call alone, as it was asked for. */
export const normalizeTypstTable = (body: string) =>
  stripFences(body).trim().replace(/^#/, '')

/** The arguments of the call whose list opens at the first `(` of `code`. */
function callArguments(code: string) {
  const spans = typstSpans(`#${code}`).map(span => ({
    ...span,
    open: span.open - 1,
    close: span.close - 1,
    inner: span.inner - 1,
    end: span.end - 1,
  }))
  const list = spans.find(span => code[span.open] === '(')
  if (!list) return null
  let masked = code
  // Commas in comments and strings are not between arguments either
  walkTypst(`#${code}`, {
    token({ from, to, style }) {
      const comment = style?.includes('comment')
      if (!comment && !style?.includes('string')) return
      masked =
        masked.slice(0, from - 1) +
        (comment ? ' ' : '~').repeat(to - from) +
        masked.slice(to - 1)
    },
  })
  for (const { open, close } of spans) {
    if (open <= list.open && close >= list.close) continue
    masked =
      masked.slice(0, open) +
      // not a word character: `table.cell[…]` must still end at a `\b`
      '~'.repeat(close - open) +
      masked.slice(close)
  }
  const parts: Array<{ text: string; masked: string; at: number }> = []
  let from = list.inner
  for (const piece of masked.slice(list.inner, list.end).split(',')) {
    const start = from + piece.length - piece.trimStart().length
    const size = piece.trim().length
    if (size) {
      parts.push({
        text: code.slice(start, start + size),
        masked: piece.trim(),
        at: start,
      })
    }
    from += piece.length + 1
  }
  // `name(…)[a][b]` passes a and b as well
  let trailing = 0
  let at = list.close
  for (;;) {
    const block = spans.find(span => span.open === at && code[at] === '[')
    if (!block) break
    trailing++
    at = block.close
  }
  return { parts, trailing }
}

const NAMED = /^([\p{L}_][\p{L}\p{N}_-]*)\s*:\s*/u

type Count = {
  /** Grid slots the cells fill, spans included. */
  slots: number
  /** Slots of each `table.header`. */
  headers: number[]
  /** Whether a line or a header holds several cells. */
  several: boolean
  columns: string | null
}

/** The cells of a table call; null when they cannot be counted. */
function countCells(code: string): Count | null {
  const found = callArguments(code)
  if (!found) return null
  const count: Count = {
    slots: found.trailing,
    headers: [],
    several: false,
    columns: null,
  }
  let previousEnd = -1
  for (const { text, masked, at } of found.parts) {
    const named = NAMED.exec(masked)
    if (named) {
      if (named[1] === 'columns') count.columns = text.slice(named[0].length)
      continue
    }
    if (masked.startsWith('..')) return null
    if (/^(?:table|grid)\.[hv]line\b/.test(masked)) continue
    if (/^(?:table|grid)\.(?:header|footer)\b/.test(masked)) {
      const inner = countCells(text)
      if (!inner) return null
      count.slots += inner.slots
      if (/^(?:table|grid)\.header/.test(masked)) {
        count.headers.push(inner.slots)
        count.several ||= inner.slots > 1
      }
      continue
    }
    let size = 1
    if (/^(?:table|grid)\.cell\b/.test(masked)) {
      const cell = callArguments(text)
      for (const part of cell?.parts ?? []) {
        const [name, value] = part.text.split(':').map(piece => piece.trim())
        if (name === 'x' || name === 'y') return null
        if (name === 'colspan' || name === 'rowspan') {
          if (!/^\d+$/.test(value)) return null
          size *= Number(value)
        }
      }
    }
    count.slots += size
    // another cell on the line of the one before
    if (previousEnd !== -1 && !code.slice(previousEnd, at).includes('\n')) {
      count.several = true
    }
    previousEnd = at + text.length
  }
  return count
}

/** How many columns `columns:` makes; null when it cannot be read. */
function columnsOf(value: string): number | null {
  if (/^\d+$/.test(value)) return Number(value)
  const tuple = /^\(([^()]*)\)$/.exec(value)
  if (tuple) {
    return tuple[1].includes('..')
      ? null
      : tuple[1].split(',').filter(part => part.trim()).length
  }
  // one track size
  return /^(?:auto|[\d.]+(?:fr|pt|mm|cm|in|em|%))$/.test(value) ? 1 : null
}

/** Cells that do not fill the columns: the rows would come out shifted. */
function cellProblems(table: string, reader: Reader): string[] {
  const count = countCells(table)
  if (!count) return []
  const say = findingText(reader)
  if (count.columns === null) {
    return count.several
      ? [
          say(
            'ai_assist_table_problem_no_columns',
            'The table has several cells per row but no columns: argument.'
          ),
        ]
      : []
  }
  const columns = columnsOf(count.columns)
  if (!columns) return []
  const header = count.headers.find(slots => slots % columns !== 0)
  if (header !== undefined) {
    return [
      say(
        'ai_assist_table_problem_header_cells',
        'table.header has __cells__ cells, which does not fill rows of __columns__ columns.',
        { cells: header, columns }
      ),
    ]
  }
  return count.slots % columns === 0
    ? []
    : [
        say(
          'ai_assist_table_problem_cells',
          'The table has __cells__ cells, which does not fill rows of __columns__ columns.',
          { cells: count.slots, columns }
        ),
      ]
}

/** What would keep the table from compiling or lay it out wrong. */
export function typstTableProblems(
  body: string,
  caption: string | null,
  reader: Reader = 'model'
): string[] {
  const table = normalizeTypstTable(body)
  if (!/^table\s*\(/.test(table) || !table.endsWith(')')) {
    return ['The <body> must be one table(...) call and nothing else.']
  }
  const problems = typstProblems('', `#${table}`)
  // In a code block, each must be one value
  const [inBody] = findSyntaxErrors(`#{${table}}`)
  if (problems.length === 0 && inBody) {
    problems.push(`The <body> has a syntax error: ${inBody.message}`)
  }
  if (problems.length === 0) problems.push(...cellProblems(table, reader))
  const [inCaption] = caption ? findSyntaxErrors(`#{[${caption}]}`) : []
  if (inCaption) {
    problems.push(
      `The <caption> has a syntax error: ${inCaption.message}. Escape special characters with a backslash.`
    )
  }
  return problems
}

/** The table as inserted, without the anchor line's indentation. */
export function wrapTypstTable(
  {
    body,
    caption,
    label,
    float,
  }: {
    body: string
    caption: string | null
    label: string | null
    float: boolean
  },
  unit: string,
  where: InsertWhere
): string {
  const table = normalizeTypstTable(body)
  if (where.kind === 'inner') {
    return where.code ? table + (where.comma ? ',' : '') : `#${table}`
  }
  if (!float || !caption) return `#${table}`
  return [
    '#figure(',
    ...`${table},`.split('\n').map(line => unit + line),
    `${unit}caption: [${caption}],`,
    label ? `) <${label}>` : ')',
  ].join('\n')
}
