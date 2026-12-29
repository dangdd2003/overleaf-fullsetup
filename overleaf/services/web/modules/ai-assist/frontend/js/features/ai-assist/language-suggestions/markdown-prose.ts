import type { TextContainer } from '../inline-context/cursor-context'
import { MaskedBuilder, PlaceholderKind } from './masked-text'
import type { Paragraph } from './prose'

/**
 * The prose of Markdown and plain-text files. Both read in one pass: users
 * choose the text, so no search here may go back over it.
 */

type Segment = [from: number, to: number]

/** The YAML (or TOML) head of a Markdown file; null without one. */
export function markdownFrontMatter(
  doc: string
): { end: number; text: string; title?: string; language?: string } | null {
  // With a blank line after it, a first `---` is a rule, not front matter
  const open = /^(---|\+\+\+)[ \t]*\r?\n(?![ \t]*\r?\n)/.exec(doc)
  if (!open) return null
  const close =
    open[1] === '---' ? /^(?:---|\.\.\.)[ \t]*$/gm : /^\+\+\+[ \t]*$/gm
  close.lastIndex = open[0].length
  const match = close.exec(doc)
  if (!match) return null
  const text = doc.slice(open[0].length, match.index)
  const value = (key: string) =>
    new RegExp(`^${key}[ \\t]*[:=](.*)$`, 'm')
      .exec(text)?.[1]
      .trim()
      .replace(/^["']|["']$/g, '') || undefined
  return {
    end: match.index + match[0].length,
    text,
    title: value('title'),
    language: value('lang'),
  }
}

/** The first `token` at or after a position that only moves forward. */
function finder(text: string, token: string) {
  let found = -2
  return (from: number) => {
    if (found !== -1 && found < from) found = text.indexOf(token, from)
    return found
  }
}

/** For each opening bracket, the index of the one that closes it. */
function pairs(text: string): Map<number, number> {
  const match = new Map<number, number>()
  const open: Record<string, number[]> = { ')': [], ']': [], '}': [] }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') i++
    else if (ch === '(') open[')'].push(i)
    else if (ch === '[') open[']'].push(i)
    else if (ch === '{') open['}'].push(i)
    else if (open[ch]?.length) match.set(open[ch].pop()!, i)
  }
  return match
}

/** Backtick runs by length, in order. */
function backtickRuns(text: string): Map<number, number[]> {
  const runs = new Map<number, number[]>()
  for (const match of text.matchAll(/`+/g)) {
    const list = runs.get(match[0].length)
    if (list) list.push(match.index!)
    else runs.set(match[0].length, [match.index!])
  }
  return runs
}

const SPACE = /\s/
const ADDRESS_CHAR = /[\p{L}\p{N}._%+@-]/u
const WORD_CHAR = /[\p{L}\p{N}]/u
const URL_PATTERN = /(?:(?:https?|ftp):\/\/|www\.)[^\s<>"`]+/y
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/uy
const URL_END = '.,;:!?\'")]*_'
const TAG = /<\/?[A-Za-z][^<>]*>|<[^\s<>@]+@[^\s<>]+>/y
const R_REF = /\\@ref\([^()\n]*\)/y
const COMMAND = /\\[A-Za-z]+\*?/y
const BRACKETED = /\[[^[\]]*\]/y
const REFERENCE_LINK = /\]\[[^[\]]*\]/y
const CITES = /(?:^\[|[\s;-])@[\p{L}\p{N}_{]/u
const CITE_KEY = /@(?:\{[^{}\n]*\}|[\p{L}\p{N}_](?:[:./-]?[\p{L}\p{N}_])*)/uy
const ATTRIBUTES = /\{[ \t]*(?:[#.-]|[\w-]+=)/y

const stickyMatch = (pattern: RegExp, text: string, at: number) => {
  pattern.lastIndex = at
  return pattern.exec(text)?.[0]
}

/**
 * Appends `text` to `builder`, what is not prose as placeholders or left out.
 * `at` is where each character of `text` stands in the document. Without
 * `markdown`, only addresses are masked.
 */
export function maskInline(
  builder: MaskedBuilder,
  text: string,
  at: number[],
  markdown: boolean
) {
  const match = markdown ? pairs(text) : new Map<number, number>()
  const runs = markdown ? backtickRuns(text) : new Map<number, number[]>()
  const nextRun = new Map<number, number>()
  const comment = finder(text, '-->')
  const display = finder(text, '$$')
  const parenthesis = finder(text, '\\)')
  const shortcode = finder(text, '>}}')
  // Dollars that can close inline math (Pandoc's rule)
  const dollars: number[] = []
  if (markdown) {
    for (let i = 1; i < text.length; i++) {
      if (
        text[i] === '$' &&
        !SPACE.test(text[i - 1]) &&
        text[i - 1] !== '\\' &&
        !/\d/.test(text[i + 1] ?? '')
      ) {
        dollars.push(i)
      }
    }
  }
  let dollar = 0

  const push = (i: number) => builder.push(text[i], at[i], at[i] + 1, 'text')
  const place = (kind: PlaceholderKind, from: number, to: number) => {
    builder.pushPlaceholder(kind, at[from], at[to - 1] + 1, text.slice(from, to))
    return to
  }

  /** Reads Markdown syntax at `i`; 0 when the character there is prose. */
  const syntax = (i: number): number => {
    const ch = text[i]
    const next = text[i + 1] ?? ''
    if (ch === '\\') {
      const ref = stickyMatch(R_REF, text, i)
      if (ref) return place('R', i, i + ref.length)
      if (next === '(') {
        const close = parenthesis(i + 2)
        if (close !== -1) return place('M', i, close + 2)
      }
      const command = stickyMatch(COMMAND, text, i)
      if (command) {
        let end = i + command.length
        while ((text[end] === '{' || text[end] === '[') && match.has(end)) {
          end = match.get(end)! + 1
        }
        const kind = /cite/.test(command)
          ? 'C'
          : /ref/.test(command)
            ? 'R'
            : 'X'
        return place(kind, i, end)
      }
      // A backslash at the end of a line is a line break
      if (next === '\n') return i + 1
      if (!next || WORD_CHAR.test(next) || SPACE.test(next)) return 0
      builder.push(next, at[i], at[i + 1] + 1, 'escaped')
      return i + 2
    }
    if (ch === '`') {
      let end = i + 1
      while (text[end] === '`') end++
      const length = end - i
      const list = runs.get(length) ?? []
      let k = nextRun.get(length) ?? 0
      while (k < list.length && list[k] < end) k++
      nextRun.set(length, k)
      if (k < list.length) return place('X', i, list[k] + length)
      for (let j = i; j < end; j++) push(j)
      return end
    }
    if (ch === '$') {
      if (next === '$') {
        const close = display(i + 2)
        return close === -1 ? 0 : place('M', i, close + 2)
      }
      if (!next || SPACE.test(next)) return 0
      while (dollar < dollars.length && dollars[dollar] <= i) dollar++
      return dollar < dollars.length ? place('M', i, dollars[dollar] + 1) : 0
    }
    if (ch === '<') {
      if (text.startsWith('<!--', i)) {
        const close = comment(i + 4)
        return close === -1 ? text.length : close + 3
      }
      const tag = stickyMatch(TAG, text, i)
      if (!tag) return 0
      // <https://…> and <a@b.c> are links; a tag prints nothing
      return /:\/\/|@/.test(tag) && !/[\s=]/.test(tag)
        ? place('X', i, i + tag.length)
        : i + tag.length
    }
    if (ch === '!' && next === '[') {
      const close = match.get(i + 1)
      if (close === undefined) return 0
      const end = match.get(close + 1)
      return end === undefined ? 0 : place('X', i, end + 1)
    }
    if (ch === '[') {
      const bracketed = stickyMatch(BRACKETED, text, i)
      if (bracketed && text[i + bracketed.length] !== '(') {
        if (bracketed.startsWith('[^')) {
          return place('R', i, i + bracketed.length)
        }
        if (CITES.test(bracketed)) return place('C', i, i + bracketed.length)
      }
      // A link or a span: its words stay, the bracket goes
      const close = match.get(i)
      return close !== undefined && /[([{]/.test(text[close + 1] ?? '')
        ? i + 1
        : 0
    }
    if (ch === ']') {
      if (next === '(' && match.has(i + 1)) {
        return place('R', i, match.get(i + 1)! + 1)
      }
      const reference = stickyMatch(REFERENCE_LINK, text, i)
      if (reference) return place('R', i, i + reference.length)
      return next === '{' ? i + 1 : 0
    }
    if (ch === '{') {
      // Quarto's {{< include … >}}
      if (text.startsWith('{{<', i)) {
        const end = shortcode(i + 3)
        if (end !== -1) return place('X', i, end + 3)
      }
      const close = match.get(i)
      return close !== undefined && stickyMatch(ATTRIBUTES, text, i)
        ? place('X', i, close + 1)
        : 0
    }
    if (ch === '@') {
      if (WORD_CHAR.test(text[i - 1] ?? '')) return 0
      const key = stickyMatch(CITE_KEY, text, i)
      return key ? place('C', i, i + key.length) : 0
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      let end = i + 1
      while (text[end] === ch) end++
      const before = text[i - 1] ?? ' '
      const after = text[end] ?? ' '
      const literal =
        (SPACE.test(before) && SPACE.test(after)) ||
        (ch === '_' && WORD_CHAR.test(before) && WORD_CHAR.test(after))
      if (literal) {
        for (let j = i; j < end; j++) push(j)
      }
      return end
    }
    return 0
  }

  let i = 0
  while (i < text.length) {
    if (SPACE.test(text[i])) {
      let end = i
      let lineBreak = false
      while (end < text.length && SPACE.test(text[end])) {
        if (text[end] === '\n') lineBreak = true
        end++
      }
      builder.pushSpace(at[i], at[end - 1] + 1, lineBreak ? 'break' : 'space')
      i = end
      continue
    }
    if (i === 0 || !ADDRESS_CHAR.test(text[i - 1])) {
      let address = stickyMatch(URL_PATTERN, text, i)
      if (address) {
        let length = address.length
        while (URL_END.includes(address[length - 1])) length--
        address = address.slice(0, length)
      } else {
        address = stickyMatch(EMAIL, text, i)
      }
      if (address) {
        i = place('X', i, i + address.length)
        continue
      }
    }
    const end = markdown ? syntax(i) : 0
    if (end > i) {
      i = end
    } else {
      push(i)
      i++
    }
  }
}

/** One paragraph made of the given stretches of the document, one per line. */
function paragraph(
  doc: string,
  segments: Segment[],
  container: TextContainer,
  format: 'markdown' | 'text'
): Paragraph | null {
  const parts: string[] = []
  const at: number[] = []
  segments.forEach(([from, to], n) => {
    if (n > 0) at.push(segments[n - 1][1])
    for (let i = from; i < to; i++) at.push(i)
    parts.push(doc.slice(from, to))
  })
  const builder = new MaskedBuilder()
  maskInline(builder, parts.join('\n'), at, format === 'markdown')
  const masked = { ...builder.build(), format }
  return masked.text.length > 0 ? { container, masked } : null
}

function lines(doc: string, from: number): Segment[] {
  const result: Segment[] = []
  let start = from
  while (start < doc.length) {
    const newline = doc.indexOf('\n', start)
    const end = newline === -1 ? doc.length : newline
    result.push([start, doc[end - 1] === '\r' ? end - 1 : end])
    start = end + 1
  }
  return result
}

/** Paragraphs of plain text, separated by blank lines. */
export function scanTextProse(doc: string): Paragraph[] {
  const out: Paragraph[] = []
  let segments: Segment[] = []
  const flush = () => {
    const found = segments.length && paragraph(doc, segments, 'text', 'text')
    if (found) out.push(found)
    segments = []
  }
  for (const [from, to] of lines(doc, 0)) {
    const line = doc.slice(from, to)
    const indent = line.length - line.trimStart().length
    if (indent === line.length) flush()
    else segments.push([from + indent, to])
  }
  flush()
  return out
}

const QUOTE_MARK = / {0,3}>[ \t]?/y
const FENCE = /^(`{3,}(?=[^`]*$)|~{3,})/
const ITEM = /(?:[-+*]|\d{1,9}[.)]|\(@[\w-]*\)|:)[ \t]+(?:\[[ xX]\][ \t]+)?/y
const HEADING = /^#{1,6}(?:[ \t]+|$)/
const RULE = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const UNDERLINE = /^(?:=+|-+)[ \t]*$/
const FOOTNOTE = /^\[\^[^\]\s]+\]:[ \t]*/
const DEFINITION = /^\[[^\]^][^\]]*\]:[ \t]/
const RAW_HTML = /^<(script|style|pre|textarea)\b/i
const ENVIRONMENT = /^\\begin\{([A-Za-z]+\*?)\}/

const isTableRule = (line: string) =>
  /^[|:\- \t]+$/.test(line) && line.includes('-') && line.includes('|')

/** The stretches between the pipes of a table row. */
function cells(doc: string, from: number, to: number): Segment[] {
  const result: Segment[] = []
  let start = from
  let code = false
  for (let i = from; i <= to; i++) {
    if (i < to && doc[i] === '\\') i++
    else if (i < to && doc[i] === '`') code = !code
    else if (i >= to || (doc[i] === '|' && !code)) {
      if (i > start) result.push([start, Math.min(i, to)])
      start = i + 1
    }
  }
  return result
}

/**
 * The prose of a Markdown file, paragraph by paragraph: not the front matter,
 * code, display math, raw blocks, comments or link definitions.
 */
export function scanMarkdownProse(doc: string): Paragraph[] {
  const out: Paragraph[] = []
  let segments: Segment[] = []
  let container: TextContainer = 'text'
  let depth = 0
  /** A `$$` in the paragraph waits for its pair. */
  let openMath = false
  const emit = (parts: Segment[], as: TextContainer) => {
    const found = paragraph(doc, parts, as, 'markdown')
    if (found) out.push(found)
  }
  const flush = () => {
    if (segments.length) emit(segments, container)
    segments = []
    container = 'text'
    openMath = false
  }

  let fence: { mark: string; depth: number } | null = null
  /** What ends the raw block the lines are in. */
  let until: string | null = null
  let comment = false
  let list = false
  let table = false
  const all = lines(doc, markdownFrontMatter(doc)?.end ?? 0)

  for (let n = 0; n < all.length; n++) {
    let [start, end] = all[n]
    if (comment) {
      const close = doc.slice(start, end).indexOf('-->')
      if (close === -1) continue
      start += close + 3
      comment = false
    }
    let quoted = 0
    for (;;) {
      QUOTE_MARK.lastIndex = start
      if (!QUOTE_MARK.test(doc) || QUOTE_MARK.lastIndex > end) break
      start = QUOTE_MARK.lastIndex
      quoted++
    }
    let indent = 0
    while (start < end && (doc[start] === ' ' || doc[start] === '\t')) {
      indent += doc[start] === '\t' ? 4 : 1
      start++
    }
    let body = doc.slice(start, end)

    if (fence && quoted >= fence.depth) {
      const close = FENCE.exec(body)?.[1]
      if (close?.startsWith(fence.mark) && !body.slice(close.length).trim()) {
        fence = null
      }
      continue
    }
    fence = null
    if (until !== null) {
      if (body.toLowerCase().includes(until)) until = null
      continue
    }
    if (!body.trim()) {
      flush()
      table = false
      continue
    }
    // Indented code: after a blank line, deeper inside a list
    if (segments.length === 0 && indent >= (list ? 8 : 4)) continue

    const opened = body.lastIndexOf('<!--')
    if (
      opened !== -1 &&
      !body.includes('-->', opened + 4) &&
      (body.slice(0, opened).split('`').length - 1) % 2 === 0
    ) {
      comment = true
      end = start + opened
      body = body.slice(0, opened)
      if (!body.trim()) continue
    }

    let as: TextContainer | null = null
    ITEM.lastIndex = 0
    const item = !RULE.test(body) && ITEM.exec(body)
    if (item) {
      flush()
      list = true
      as = 'item'
      start += item[0].length
      body = body.slice(item[0].length)
    } else if (indent === 0 && segments.length === 0) {
      list = false
    }

    const mark = FENCE.exec(body)?.[1]
    if (mark) {
      flush()
      fence = { mark, depth: quoted }
      continue
    }
    const raw = RAW_HTML.exec(body)
    const environment = ENVIRONMENT.exec(body)
    const math = body.startsWith('$$')
      ? openMath
        ? null
        : '$$'
      : body.startsWith('\\[')
        ? '\\]'
        : null
    if (raw || environment || math) {
      flush()
      const close = raw
        ? `</${raw[1].toLowerCase()}>`
        : environment
          ? `\\end{${environment[1].toLowerCase()}}`
          : math!
      if (!body.toLowerCase().includes(close, 2)) until = close
      continue
    }
    if (body.startsWith(':::') || DEFINITION.test(body)) {
      flush()
      continue
    }
    if (isTableRule(body)) {
      flush()
      table = true
      continue
    }
    const next = all[n + 1]
    if (
      body.startsWith('|') ||
      (body.includes('|') &&
        (table || (next && isTableRule(doc.slice(next[0], next[1]).trim()))))
    ) {
      flush()
      table = true
      for (const cell of cells(doc, start, end)) emit([cell], 'text')
      continue
    }
    table = false
    if (UNDERLINE.test(body) && segments.length && container === 'text') {
      container = 'heading'
      flush()
      continue
    }
    if (RULE.test(body)) {
      flush()
      continue
    }
    const heading = HEADING.exec(body)
    if (heading) {
      flush()
      let stop = body.length
      while (stop > heading[0].length && ' \t'.includes(body[stop - 1])) stop--
      let hashes = stop
      while (hashes > heading[0].length && body[hashes - 1] === '#') hashes--
      // Closing hashes stand apart from the title
      if (' \t'.includes(body[hashes - 1])) stop = hashes
      emit([[start + heading[0].length, start + stop]], 'heading')
      continue
    }
    const footnote = FOOTNOTE.exec(body)
    if (footnote) {
      flush()
      as = 'footnote'
      start += footnote[0].length
    }
    if (quoted > depth) flush()
    depth = quoted
    if (as) container = as
    segments.push([start, end])
    if ((body.split('$$').length - 1) % 2) openMath = !openMath
  }
  flush()
  return out.sort((a, b) => a.masked.starts[0] - b.masked.starts[0])
}
