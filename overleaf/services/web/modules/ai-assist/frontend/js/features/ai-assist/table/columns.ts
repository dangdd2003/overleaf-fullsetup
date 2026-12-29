import { matchingBrace } from '../texgpt/latex-text'
import { FindingText, findingText, Reader } from '../utils/finding-text'
import { braceBalance } from '../writing-tools/latex-check'

/** How many columns a column spec makes, and what in it is wrong. */
export type SpecColumns = { count: number; problems: string[] }

/** One row of a tabular body. */
export type TableRow = {
  /** 1-based, for messages. */
  number: number
  /** Cell texts, trimmed. */
  cells: string[]
  /** Columns the row spans, counting `\multicolumn`. */
  span: number
  /** Rule commands before the row (`\midrule`, `\cmidrule(lr){2-3}`). */
  rules: string[]
  /** A rule command after the cells, with no `\\` before it. */
  misplacedRule: boolean
}

/** A `tabular`-like environment found in some text. */
export type TabularSource = { env: string; spec: string; body: string; from: number; to: number }

/** Letters that make one column each: base LaTeX, tabularx (X), siunitx (S, s). */
const SINGLE = new Set(['l', 'c', 'r', 'X', 'S', 's'])

/** The `{…}` group at `at` (whitespace skipped): its content and the index after it. */
function readGroup(text: string, at: number): { content: string; end: number } | null {
  let i = at
  while (/\s/.test(text[i] ?? '')) i++
  if (text[i] !== '{') return null
  const close = matchingBrace(text, i)
  if (close === -1) return null
  return { content: text.slice(i + 1, close), end: close + 1 }
}

/** The index after an optional `[…]` at `at` (whitespace skipped), or `at`. */
function skipOptional(text: string, at: number): number {
  let i = at
  while (/\s/.test(text[i] ?? '')) i++
  if (text[i] !== '[') return at
  const close = text.indexOf(']', i)
  return close === -1 ? text.length : close + 1
}

/** How many columns `spec` makes. `custom` holds the document's `\newcolumntype` letters. */
export function countColumns(
  spec: string,
  custom: Set<string> = new Set(),
  reader: Reader = 'model'
): SpecColumns {
  const { letters, problems } = readSpec(spec, custom, reader)
  return { count: letters.length, problems }
}

/** The column letters of `spec` in order, `*{n}{…}` written out. */
function readSpec(
  spec: string,
  custom: Set<string>,
  reader: Reader = 'model'
): { letters: string[]; problems: string[] } {
  const say = findingText(reader)
  const letters: string[] = []
  const problems: string[] = []
  const group = (at: number) => {
    const found = readGroup(spec, at)
    if (found) return found
    problems.push(
      say(
        'ai_assist_table_problem_spec_braces',
        'The column spec "__spec__" is missing a { } argument.',
        { spec }
      )
    )
    return { content: '', end: spec.length }
  }
  let i = 0
  while (i < spec.length) {
    const char = spec[i]
    if (/\s/.test(char) || char === '|' || char === ':') {
      i++
    } else if (char === '@' || char === '!' || char === '>' || char === '<') {
      i = group(i + 1).end
    } else if (char === '\\') {
      const name = /^\\[a-zA-Z]+/.exec(spec.slice(i))
      i += name ? name[0].length : 2
    } else if (char === '*') {
      const times = group(i + 1)
      const repeated = group(times.end)
      const n = parseInt(times.content.trim(), 10)
      const inner = readSpec(repeated.content, custom, reader)
      if (Number.isNaN(n)) {
        problems.push(
          say(
            'ai_assist_table_problem_repeat_number',
            '*{__value__} needs a number.',
            { value: times.content }
          )
        )
      } else {
        // bounded: a spec never needs thousands of columns
        for (let k = 0; k < Math.min(n, 1000) && letters.length < 1000; k++) {
          letters.push(...inner.letters)
        }
      }
      problems.push(...inner.problems)
      i = repeated.end
    } else if (char === 'p' || char === 'm' || char === 'b') {
      letters.push(char)
      i = group(i + 1).end
    } else if (char === 'w' || char === 'W') {
      letters.push(char)
      i = group(group(i + 1).end).end
    } else if (SINGLE.has(char) || custom.has(char)) {
      letters.push(char)
      i = char === 'S' || char === 's' ? skipOptional(spec, i + 1) : i + 1
    } else {
      problems.push(
        say(
          'ai_assist_table_problem_column_type',
          'Unknown column type "__type__" in the spec "__spec__".',
          { type: char, spec }
        )
      )
      i++
    }
  }
  return { letters, problems }
}

/** A rule command at the start of a row, with its arguments. */
const RULE =
  /^\\(?:(?:hline|toprule|midrule|bottomrule|morecmidrules)\b(?:\s*\[[^\]]*\])?|addlinespace\b(?:\s*\[[^\]]*\])?|(?:cmidrule|cline)\b(?:\s*\([^)]*\))?(?:\s*\[[^\]]*\])?\s*\{[^{}]*\}|specialrule\b(?:\s*\{[^{}]*\}){3}|hhline\b\s*\{[^{}]*\})/
const RULE_ANYWHERE = /\\(?:hline|toprule|midrule|bottomrule|cmidrule|cline)\b/
const MULTICOLUMN = /^\\multicolumn\s*\{\s*(\d+)\s*\}/

/** The body cut at `\\` outside braces (its `*` and `[length]` dropped). The last piece has no `\\`. */
function rowTexts(body: string): Array<{ text: string; ended: boolean }> {
  const pieces: Array<{ text: string; ended: boolean }> = []
  let depth = 0
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const char = body[i]
    if (char === '\\') {
      if (body[i + 1] === '\\' && depth === 0) {
        pieces.push({ text: body.slice(start, i), ended: true })
        let next = i + 2
        if (body[next] === '*') next++
        if (body[next] === '[') {
          const close = body.indexOf(']', next)
          if (close !== -1) next = close + 1
        }
        start = next
        i = next - 1
      } else {
        // An escaped character, a command's first letter, or `\\` inside braces
        i++
      }
    } else if (char === '{') {
      depth++
    } else if (char === '}') {
      depth--
    }
  }
  pieces.push({ text: body.slice(start), ended: false })
  return pieces
}

/** Cells at `&` outside braces; `\&` is text. */
function splitCells(text: string): string[] {
  const cells: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '\\') {
      i++
    } else if (char === '{') {
      depth++
    } else if (char === '}') {
      depth--
    } else if (char === '&' && depth === 0) {
      cells.push(text.slice(start, i))
      start = i + 1
    }
  }
  cells.push(text.slice(start))
  return cells.map(cell => cell.trim())
}

function takeRules(text: string): { rules: string[]; rest: string } {
  const rules: string[] = []
  let rest = text.trimStart()
  for (let match = RULE.exec(rest); match; match = RULE.exec(rest)) {
    rules.push(match[0].trim())
    rest = rest.slice(match[0].length).trimStart()
  }
  return { rules, rest }
}

function spanOf(cells: string[]): number {
  return cells.reduce((sum, cell) => {
    const match = MULTICOLUMN.exec(cell)
    return sum + (match ? parseInt(match[1], 10) : 1)
  }, 0)
}

/** The rows of a tabular body, and the rules after the last one. */
export function splitBody(body: string): { rows: TableRow[]; trailingRules: string[] } {
  const rows: TableRow[] = []
  let trailingRules: string[] = []
  for (const piece of rowTexts(body)) {
    const { rules, rest } = takeRules(piece.text)
    if (!piece.ended && rest.trim() === '') {
      trailingRules = rules
      continue
    }
    const cells = splitCells(rest)
    rows.push({
      number: rows.length + 1,
      cells,
      span: spanOf(cells),
      rules,
      misplacedRule: RULE_ANYWHERE.test(rest),
    })
  }
  return { rows, trailingRules }
}

/** `\cmidrule` and `\cline` ranges outside the columns. */
function ruleRange(
  rule: string,
  columns: number,
  /** The row after the rule, or null after the last one. */
  row: number | null,
  say: FindingText
): string[] {
  const match = /\\(?:cmidrule|cline)[^{]*\{\s*(\d+)\s*-\s*(\d+)\s*\}/.exec(rule)
  if (!match) return []
  const from = parseInt(match[1], 10)
  const to = parseInt(match[2], 10)
  if (from >= 1 && from <= to && to <= columns) return []
  return [
    row === null
      ? say(
          'ai_assist_table_problem_rule_after_last',
          '__rule__ after the last row goes past the __columns__ columns.',
          { rule, columns }
        )
      : say(
          'ai_assist_table_problem_rule_before_row',
          '__rule__ before row __row__ goes past the __columns__ columns.',
          { rule, row, columns }
        ),
  ]
}

/** A cell without its `$…$` and `\(…\)` math; null when a `$` is left open. */
function outsideMath(cell: string): string | null {
  const text = cell.replace(/\\\([\s\S]*?\\\)/g, '')
  let out = ''
  let inMath = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '\\') {
      if (!inMath) out += text.slice(i, i + 2)
      i++
    } else if (char === '$') {
      inMath = !inMath
    } else if (!inMath) {
      out += char
    }
  }
  return inMath ? null : out
}

function rowProblems(row: TableRow, columns: number, say: FindingText): string[] {
  const problems: string[] = []
  if (row.span > columns) {
    problems.push(
      say(
        'ai_assist_table_problem_row_cells',
        'Row __row__ has __cells__ cells but the spec has __columns__ columns.',
        { row: row.number, cells: row.span, columns }
      )
    )
  }
  for (const rule of row.rules) {
    problems.push(...ruleRange(rule, columns, row.number, say))
  }
  if (row.misplacedRule) {
    problems.push(
      say(
        'ai_assist_table_problem_row_rule',
        'Row __row__: a rule command follows the cells; end the row with \\\\ first.',
        { row: row.number }
      )
    )
  }
  const text = row.cells.join(' & ')
  if (/(?<!\\)%/.test(text)) {
    problems.push(
      say(
        'ai_assist_table_problem_row_percent',
        'Row __row__: unescaped % (write \\%).',
        { row: row.number }
      )
    )
  }
  if (/(?<!\\)#/.test(text)) {
    problems.push(
      say(
        'ai_assist_table_problem_row_hash',
        'Row __row__: unescaped # (write \\#).',
        { row: row.number }
      )
    )
  }
  if (braceBalance(text) !== 0) {
    problems.push(
      say(
        'ai_assist_table_problem_row_braces',
        'Row __row__: braces { } do not balance.',
        { row: row.number }
      )
    )
  }
  for (const cell of row.cells) {
    const outside = outsideMath(cell)
    if (outside === null) {
      problems.push(
        say(
          'ai_assist_table_problem_row_dollar',
          'Row __row__: unbalanced $ in "__cell__".',
          { row: row.number, cell }
        )
      )
    } else if (/(?<!\\)[_^]/.test(outside)) {
      problems.push(
        say(
          'ai_assist_table_problem_row_script',
          'Row __row__: _ or ^ outside math in "__cell__" (write \\_ or use $…$).',
          { row: row.number, cell }
        )
      )
    }
  }
  return problems
}

/**
 * What in a tabular body would not compile with `columns` columns. Pass
 * `Infinity` when the spec is unknown: the counts are then not checked.
 */
export function bodyProblems(
  body: string,
  columns: number,
  reader: Reader = 'model'
): string[] {
  const say = findingText(reader)
  const { rows, trailingRules } = splitBody(body)
  if (rows.length === 0) {
    return [say('ai_assist_table_problem_no_rows', 'The table has no rows.')]
  }
  const problems = rows.flatMap(row => rowProblems(row, columns, say))
  for (const rule of trailingRules) {
    problems.push(...ruleRange(rule, columns, null, say))
  }
  return problems
}

export const TABULAR_START = /\\begin\s*\{(?:tabular\*?|tabularx|longtable)\}/
const TABULAR_BEGIN = /\\begin\s*\{(tabular\*?|tabularx|longtable)\}/g

/** Every `tabular`-like environment in the text, in order. Unclosed ones are skipped. */
export function findTabulars(text: string): TabularSource[] {
  const found: TabularSource[] = []
  for (const match of text.matchAll(TABULAR_BEGIN)) {
    const env = match[1]
    let at = (match.index ?? 0) + match[0].length
    if (env === 'tabularx' || env === 'tabular*') {
      const width = readGroup(text, at)
      if (!width) continue
      at = width.end
    }
    const spec = readGroup(text, skipOptional(text, at))
    if (!spec) continue
    const endTag = `\\end{${env}}`
    const end = text.indexOf(endTag, spec.end)
    if (end === -1) continue
    found.push({
      env,
      spec: spec.content.trim(),
      body: text.slice(spec.end, end),
      from: match.index ?? 0,
      to: end + endTag.length,
    })
  }
  return found
}

const SIUNITX_NUMBER = (() => {
  const mantissa = String.raw`(?:\d+(?:[.,]\d*)?|[.,]\d+)`
  const comparator = String.raw`(?:<|>|=|\\(?:leq?|geq?|ll|gg|approx|sim))?`
  const sign = String.raw`(?:[+-]|\\pm|\\mp)?`
  const uncertainty = String.raw`(?:\(\d+(?:[.,]\d+)?\)|(?:\\pm|\+-)${mantissa})?`
  const exponent = String.raw`(?:[eEdD][+-]?\d+)?`
  return new RegExp(
    `^${comparator}${sign}${mantissa}${uncertainty}${exponent}$`
  )
})()

/** What may stand before a cell's value without going in its braces. */
const CELL_PREFIX =
  /^(?:%[^\n]*\n|\\(?:rowcolor|cellcolor)\s*(?:\[[^\]]*\])?\s*\{[^{}]*\}|\\(?:bfseries|itshape)(?![A-Za-z])|\s+)*/

/** A cell with what an S column cannot read as a number put in braces. */
function siunitxCell(cell: string): string {
  let start = 0
  for (;;) {
    const rest = cell.slice(start)
    const skipped =
      CELL_PREFIX.exec(rest)![0].length ||
      (RULE.exec(rest)?.[0].length ?? 0)
    if (!skipped) break
    start += skipped
  }
  let rest = cell.slice(start)
  // a comment after the value
  const comment = /(?<!\\)%/.exec(rest)
  if (comment) rest = rest.slice(0, comment.index)
  const value = rest.trimEnd()
  if (
    !value ||
    SIUNITX_NUMBER.test(value.replace(/\\,|~|\s/g, '')) ||
    MULTICOLUMN.test(value) ||
    (value.startsWith('{') && matchingBrace(value, 0) === value.length - 1)
  ) {
    return cell
  }
  return `${cell.slice(0, start)}{${value}}${cell.slice(start + value.length)}`
}

/**
 * siunitx reads every cell of an S column as a number and stops at text
 * ("Invalid number"): the other cells are braced.
 */
export function braceSiunitxCells(
  body: string,
  spec: string,
  custom: Set<string> = new Set()
): string {
  const { letters } = readSpec(spec, custom)
  if (!letters.includes('S')) return body
  let out = ''
  let column = 0
  let depth = 0
  let start = 0
  /** Adds the cell ending at `end`, and the separator up to `next`. */
  const take = (end: number, next: number) => {
    const cell = body.slice(start, end)
    out +=
      (letters[column] === 'S' ? siunitxCell(cell) : cell) +
      body.slice(end, next)
    const spanned = /\\multicolumn\s*\{\s*(\d+)\s*\}/.exec(cell)
    column += spanned ? parseInt(spanned[1], 10) : 1
    start = next
  }
  for (let i = 0; i < body.length; i++) {
    const char = body[i]
    if (char === '\\') {
      if (body[i + 1] === '\\' && depth === 0) {
        const end = /^\\\\\*?(?:\[[^\]]*\])?/.exec(body.slice(i))![0].length
        take(i, i + end)
        column = 0
        i += end - 1
      } else {
        i++
      }
    } else if (char === '%') {
      const end = body.indexOf('\n', i)
      i = end === -1 ? body.length : end
    } else if (char === '{') {
      depth++
    } else if (char === '}') {
      depth--
    } else if (char === '&' && depth === 0) {
      take(i, i + 1)
    }
  }
  take(body.length, body.length)
  return out
}
