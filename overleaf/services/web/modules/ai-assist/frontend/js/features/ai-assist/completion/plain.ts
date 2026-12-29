/**
 * Completion in the files that are neither LaTeX nor Typst: Markdown, BibTeX,
 * code and plain text. One path for the four: where it runs, what the model
 * is told and how the reply is cleaned. None of the LaTeX reading applies.
 */
import { language } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { openDocName } from '@/features/source-editor/extensions/doc-name'
import { codeLanguageOf } from '../../../../../shared/file-format.mjs'
import { documentTag } from '../inline-context/document-tag'
import { FileFormat, formatOfState } from '../inline-context/editor-format'
import { readInlineSuggestionsPreferences } from '../inline-suggestion/preferences'
import { CompletionWindow } from './context'
import {
  CompletionKind,
  CONTEXT_LOOKBACK,
  Detection,
  MIN_CONTEXT_CHARS,
} from './detect'
import {
  CleanCompletion,
  dropOverlap,
  dropSuffixOverlap,
  isRemark,
  MAX_BLOCK_LINES,
  spaced,
} from './clean'
import { CURSOR, MAX_REJECTED, tailOf } from './prompt'
import { indentUnit } from './layout'

export type PlainFormat = Exclude<FileFormat, 'latex' | 'typst'>

export const isPlainFormat = (format: FileFormat): format is PlainFormat =>
  format !== 'latex' && format !== 'typst'

/** The language of a code file; without a name only Python is read as code. */
export const codeLanguageAt = (state: EditorState): string =>
  codeLanguageOf(state.facet(openDocName)) ??
  (state.facet(language)?.name === 'python' ? 'Python' : 'code')

/** Closers and punctuation may follow a completion on its line; words may not. */
const TRAILING_FITS = /^[\s)\]}>"'`$*_.,;:!?|]*$/
/** A citation key or a link target being typed: a model would invent it. */
const MARKDOWN_KEY =
  /(?:(?:^|[\s[;-])@(?:[\p{L}\p{N}_:.-]*(?<![.:]))?|\]\([^)\s]*)$/u
/** The word the text before the cursor ends with. */
const LAST_WORD = /[\p{L}\p{M}]+$/u
/** Scripts that write no spaces between words. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u
const FENCE = /^\s*(`{3,}|~{3,})\s*(.*)$/

/** A line ending in one of these goes on. */
const OPEN_END = /(?:[-+*/%=<>&|^~!?.,:@\\([{])$/
/** A colon that opens an indented block. */
const BLOCK_OPENER =
  /^\s*(?:(?:async\s+)?(?:def|for|with)|class|if|elif|else|while|try|except|finally|match|case)\b.*:$/
/** Words that begin a statement and can never go on with an expression. */
const STATEMENT =
  /^[ \t]*(?:return|def|class|import|raise|while|pass|break|continue|assert|del|global|print)(?![\p{L}\p{N}_])/u
/** Begin a statement, or (after a space) go on with an expression. */
const MAYBE_STATEMENT = /^(?:if|for|with|try|from)[ :]/
const ASSIGNMENT = /^[\p{L}_][\p{L}\p{N}_.]*\s*(?:\+=|<-|=(?!=))/u
/** A closer or a quote: no name can follow it on the line. */
const CLOSED_END = /[)\]}"']$/

/**
 * How a line of code ends: a statement that is finished as far as the line
 * tells, one that opens a block, or neither (open, or with a comment).
 */
function lineEnd(line: string): 'statement' | 'block' | null {
  const code = line
    .trimEnd()
    .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""')
  if (!code.trim() || /["'`]{3}|#|\/\/|\/\*/.test(code)) return null
  if (/["'`]/.test(code.replaceAll('""', ''))) return null
  const open: string[] = []
  for (const char of code) {
    if ('([{'.includes(char)) open.push(char)
    else if (')]}'.includes(char)) {
      // Closing what an earlier line opened: the statement may end here
      open.pop()
    }
  }
  if (open.length > 0) return null
  if (BLOCK_OPENER.test(code)) return 'block'
  return OPEN_END.test(code) ? null : 'statement'
}

/**
 * The reply on a line of its own where the line before the cursor is finished:
 * glued to it, a new statement would not run.
 */
function onNewLine(
  text: string,
  done: boolean,
  line: string,
  unit: string
): string {
  const end = lineEnd(line)
  if (!end) return text
  const current = /^[ \t]*/.exec(line)![0]
  const indent = end === 'block' ? current + unit : current
  if (/^[ \t]*\n/.test(text)) {
    if (end !== 'block') return text
    // Deeper than the line that opens the block, the reply's lines together
    const body = text.replace(/^(?:[ \t]*\n)+/, '')
    const given = /^[ \t]*/.exec(body)![0]
    if (given.length > current.length) return text
    const shift = indent.slice(given.length)
    return `\n${body.replace(/^(?=.*\S)/gm, shift)}`
  }
  const reply = text.replace(/^[ \t]+/, '')
  // A first word still arriving may yet be the rest of a name
  if (!done && /^[\p{L}\p{N}_]*$/u.test(reply)) return ''
  const spacedOff = reply !== text || /[ \t]$/.test(line)
  const starts =
    /^[\p{L}_]/u.test(reply) &&
    (end === 'block' ||
      STATEMENT.test(reply) ||
      (!spacedOff &&
        (CLOSED_END.test(line.trimEnd()) ||
          MAYBE_STATEMENT.test(reply) ||
          (/(?<![=<>!])=(?!=)|<-/.test(line) && ASSIGNMENT.test(reply)))))
  return starts ? `\n${indent}${reply}` : text
}

/** Where `text` closes a brace it did not open; -1 when it never does. */
function unmatchedClose(text: string): number {
  let depth = 0
  for (const { 0: brace, index } of text.matchAll(/\\.|[{}]/g)) {
    if (brace === '{') depth++
    else if (brace === '}' && depth-- === 0) return index!
  }
  return -1
}

/** Whether `text` goes on right after the mark `line` ends with. */
function sticks(line: string, text: string): boolean {
  const mark = line.slice(-1)
  // An odd number of them: this one opens
  if (mark === '"' || mark === '`') return line.split(mark).length % 2 === 0
  return mark === "'" && /^(?:s|t|re|ve|ll|d|m)(?!\p{L})/u.test(text)
}

type Place = { part: 'prose' | 'yaml' } | { part: 'fence'; language: string }

/** In Markdown: prose, a fenced code block, or the YAML front matter. */
function markdownPlace(state: EditorState, pos: number): Place {
  const current = state.doc.lineAt(pos).number
  let number = 1
  // With a blank line after it, a first `---` is a rule, not front matter
  if (
    current > 1 &&
    /^---\s*$/.test(state.doc.line(1).text) &&
    state.doc.line(2).text.trim()
  ) {
    for (number = 2; number < current; number++) {
      if (/^(?:---|\.\.\.)\s*$/.test(state.doc.line(number).text)) break
    }
    if (number === current) return { part: 'yaml' }
    number++
  }
  let open: { fence: string; language: string } | null = null
  for (; number < current; number++) {
    const match = FENCE.exec(state.doc.line(number).text)
    if (!match) continue
    const [, fence, info] = match
    if (!open) {
      // `python`, `{r, echo=FALSE}` or `{.haskell}`
      const name = /^\{?[.=]?([A-Za-z0-9+#_-]{1,30})/.exec(info)?.[1] ?? ''
      open = { fence, language: name }
    } else if (fence.startsWith(open.fence) && !info.trim()) {
      open = null
    }
  }
  return open ? { part: 'fence', language: open.language } : { part: 'prose' }
}

const placeAt = (
  state: EditorState,
  pos: number,
  format: PlainFormat
): Place =>
  format === 'markdown' ? markdownPlace(state, pos) : { part: 'prose' }

/**
 * `detectCompletion` for these formats. A pause in typing keeps the
 * restraint it has in LaTeX, so Automatic asks no more often here.
 */
export function detectPlain(
  state: EditorState,
  pos: number,
  automatic: boolean,
  format: PlainFormat
): Detection {
  const line = state.doc.lineAt(pos)
  const before = line.text.slice(0, pos - line.from)
  const { part } = placeAt(state, pos, format)
  const blocked = (reason: string): Detection => ({ kind: null, reason })
  if (format === 'markdown' && part === 'prose' && MARKDOWN_KEY.test(before)) {
    return blocked('key or path argument')
  }
  if (!TRAILING_FITS.test(line.text.slice(pos - line.from))) {
    return blocked('text after the cursor')
  }
  if (automatic) {
    if (
      line.length === 0 &&
      readInlineSuggestionsPreferences().emptyLineShortcut
    ) {
      return blocked('empty line')
    }
    const recent = state.sliceDoc(Math.max(0, pos - CONTEXT_LOOKBACK), pos)
    if (recent.replace(/\s+/g, '').length < MIN_CONTEXT_CHARS) {
      return blocked('too little text')
    }
    // Front matter is settings, as a preamble is
    if (part === 'yaml') return blocked('preamble')
    const previous = line.number > 1 ? state.doc.line(line.number - 1).text : ''
    const newBlock =
      !previous.trim() ||
      (format === 'markdown' &&
        part === 'prose' &&
        /^(?:#|```|~~~|---)/.test(previous)) ||
      (format === 'bib' && /^\}/.test(previous))
    if (before === '' && !line.text.trim() && newBlock) {
      return blocked('new block: nothing to continue')
    }
  }
  const kind: CompletionKind =
    format === 'code' || format === 'bib' || part !== 'prose'
      ? 'code'
      : before.trim()
        ? 'prose'
        : 'block'
  return { kind, reason: null }
}

const system = (editor: string, rules: string[]) =>
  [
    `You are the autocompletion engine of a ${editor} editor. The author paused at the <cursor/> in an excerpt of their file; you write what most likely comes next there. It is shown as ghost text they accept with Tab, so it must fit in place exactly as written.`,
    '',
    '- Start exactly where the text before <cursor/> stops, with the space or line break that belongs there. Finish a half-typed word without repeating its letters, unless the task asks you to begin with it. Never repeat text already before or after the cursor.',
    '- Follow the language, style and terminology of the excerpt. A short, likely continuation is better than a long, uncertain one.',
    ...rules,
    '',
    'Reply with only the text to insert: no explanation, no quotation marks, no fences around the reply, no tags. If nothing sensible fits, reply with nothing.',
  ].join('\n')

/** One constant prompt per format and code language, so that it caches. */
export function plainSystem(format: PlainFormat, codeLanguage: string): string {
  switch (format) {
    case 'markdown':
      return system('Markdown', [
        '- Write Markdown as Pandoc and R Markdown read it: `#` headings, `*emphasis*`, `-` lists, pipe tables, `[@key]` citations, `$...$` math. Never write LaTeX document commands such as `\\section`, `\\begin` or `\\cite`.',
        '- Do not invent references, citation keys, links, numbers or results.',
        '- In a fenced code block write only its language; in YAML front matter write only YAML.',
      ])
    case 'bib':
      return system('BibTeX', [
        '- Complete the BibTeX or BibLaTeX entry or field at the cursor, in the style of the entries around it.',
        '- NEVER invent an author, title, year, journal, publisher, DOI, URL or page number. Write only structure (field names, braces, commas), or finish text already begun that the excerpt itself supports.',
      ])
    case 'code':
      return system(`${codeLanguage} code`, [
        `- Write ${codeLanguage}. Follow the names, style and indentation of the excerpt exactly.`,
        '- Do not invent file names, paths or data.',
      ])
    case 'text':
      return system('plain text', [
        '- Write plain text: no LaTeX, Markdown or other markup.',
        '- Do not invent references, numbers or results.',
      ])
  }
}

function instructionFor(
  format: PlainFormat,
  place: Place,
  codeLanguage: string
): string {
  if (place.part === 'yaml') {
    return 'The cursor is in the YAML front matter. Continue the YAML with its indentation.'
  }
  if (place.part === 'fence') {
    return `The cursor is in a fenced ${place.language || 'code'} block. Continue the code with its indentation; no prose and no closing fence.`
  }
  return {
    markdown: 'The cursor is in Markdown prose.',
    bib: 'The cursor is in a BibTeX file. Complete the entry or field.',
    code: `The cursor is in a ${codeLanguage} file. Continue the code, or the comment if the cursor is in one.`,
    text: 'The cursor is in a plain text file.',
  }[format]
}

const LENGTH: Partial<Record<CompletionKind, string>> = {
  prose: 'Length: the rest of this sentence, or one more, on this line.',
  block: 'Length: one or two sentences, or one small block.',
  code: 'Length: the rest of this line, or a few lines, at most six.',
}

/** The reply as ghost text. Indentation is kept exactly: it can be syntax. */
export function cleanPlain(
  reply: string,
  done: boolean,
  {
    format,
    kind,
    part = 'prose',
    before,
    after,
  }: {
    format: PlainFormat
    kind: CompletionKind
    part?: Place['part']
    before: string
    after: string
  }
): CleanCompletion {
  const nothing = { text: '', complete: false }
  // A fence may still be opening
  if (!done && /^\s*(?:`{1,2}|```[^\n]*)$/.test(reply)) return nothing
  let text = reply.replace(/^\s*<completion>[ \t]*\n?/i, '')
  text = text.replace(/\n?[ \t]*<\/completion>\s*$/i, '')
  // In Markdown a fence with a language is a code block of the document
  // In a fenced block, a fence with a blank line after it closes the block
  const wrapper = (
    format === 'markdown' && part === 'prose'
      ? /^\s*```(?:markdown|md)?[ \t]*\n/i
      : part === 'fence'
        ? /^\s*```(?![ \t]*\n[ \t]*\n)[^\n]*\n/
        : /^\s*```[^\n]*\n/
  ).exec(text)
  if (wrapper) text = text.slice(wrapper[0].length)
  if (wrapper || format !== 'markdown') {
    text = text.replace(done ? /\n?[ \t]*```\s*$/ : /\n[ \t]*`{1,3}\s*$/, '')
  }
  text = text
    .replace(/^\s*<excerpt[^>]*>[ \t]*\n?/i, '')
    .replace(/\n?[ \t]*<\/excerpt>\s*$/i, '')
    .replace(/<cursor\s*\/?>/gi, '')
  if (!done) text = text.replace(/<\/?[a-z]*$/i, '')

  if (format === 'markdown' || format === 'text') {
    const remark = isRemark(text, done)
    if (remark === null) return nothing
    if (remark) return { text: '', complete: true }
  }

  const line = before.slice(before.lastIndexOf('\n') + 1)
  const atIndent = !line.trim()
  // The comma that separates the fields is already there
  if (format === 'bib' && /,\s*$/.test(before)) {
    text = text.replace(/^([ \t]*),/, '$1')
    if (!atIndent) text = text.replace(/^[ \t]+(?=\n)/, '')
  }
  // The line written again, or its indentation, is already there
  if (line && (atIndent || line.trim().length >= 3) && text.startsWith(line)) {
    text = text.slice(line.length)
  } else if (line && atIndent) {
    text = text.replace(/^[ \t]+/, '')
  }
  const rest = dropOverlap(text, before, done)
  if (rest === null) return nothing
  // What a repeat was cut from says itself where the words part
  let joined = rest !== text
  text = rest
  // The last word written again, as the task asks: half-typed or finished
  const word = kind === 'prose' ? LAST_WORD.exec(before)?.[0] : undefined
  if (word && !joined) {
    const reply = text.replace(/^[ \t]+/, '')
    if (!done && word.startsWith(reply)) return nothing
    const after = reply.slice(word.length)
    // With a space before it, a longer word is a new one ("the theory")
    if (
      reply.startsWith(word) &&
      (reply === text || !/^\p{L}/u.test(after))
    ) {
      text = after
      joined = true
    }
  }
  if (!atIndent && /[ \t]$/.test(line)) {
    text = text.replace(/^[ \t]+/, '')
  } else if (
    kind === 'prose' &&
    !joined &&
    !/^\s/.test(text) &&
    !sticks(line, text) &&
    !(UNSPACED.test(line.slice(-1)) && UNSPACED.test(text.charAt(0)))
  ) {
    text = spaced(text, before)
  }

  if (
    (format === 'code' || part === 'fence') &&
    !after.split('\n', 1)[0].trim()
  ) {
    text = onNewLine(text, done, line, indentUnit(before + after))
  }

  let complete = false
  const lead = /^\s*/.exec(text)![0].length
  const cutAt = (pattern: RegExp, from = lead) => {
    const at = text.slice(from).search(pattern)
    if (at === -1) return
    text = text.slice(0, from + at)
    complete = true
  }
  // The block's own end is the author's
  if (part === 'fence') cutAt(/(?:^|\n)[ \t]*(?:```|~~~)/, 0)
  if (part === 'yaml') cutAt(/(?:^|\n)(?:---|\.\.\.)[ \t]*(?:\n|$)/, 0)
  if (kind === 'prose') cutAt(/\n/)
  if (kind === 'block' || format === 'bib') cutAt(/\n[ \t]*\n/)
  // The brace that closes here is already after the cursor
  if (format === 'bib' && unmatchedClose(after.split('\n', 1)[0]) !== -1) {
    const close = unmatchedClose(text)
    if (close !== -1) {
      text = text.slice(0, close)
      complete = true
    }
  }
  const lines = text.slice(lead).split('\n')
  if (lines.length > MAX_BLOCK_LINES) {
    text = text.slice(0, lead) + lines.slice(0, MAX_BLOCK_LINES).join('\n')
    complete = true
  }
  if (done || complete) {
    text = dropSuffixOverlap(text, after).replace(/\s+$/, '')
  }
  return { text: text.trim() ? text : '', complete }
}

/** The prompt of one completion, and how its reply is cleaned. */
export function plainRequest(
  state: EditorState,
  {
    pos,
    kind,
    window,
    rejected,
  }: {
    pos: number
    kind: CompletionKind
    window: CompletionWindow
    rejected?: string
  }
) {
  const format = formatOfState(state) as PlainFormat
  const place = placeAt(state, pos, format)
  const codeLanguage = codeLanguageAt(state)
  const task = [instructionFor(format, place, codeLanguage), LENGTH[kind]]
  const tail = tailOf(window.prefix)
  const word = kind === 'prose' ? LAST_WORD.exec(tail)?.[0] : undefined
  const after = window.suffix.split('\n', 1)[0]
  if (
    !after.trim() &&
    (format === 'code' || place.part === 'fence')
  ) {
    const end = lineEnd(window.prefix.slice(window.prefix.lastIndexOf('\n') + 1))
    if (end === 'block') {
      task.push(
        'The line before the cursor opens a block: start your reply with a line break, indented one level deeper.'
      )
    } else if (end === 'statement') {
      task.push(
        'If the line before the cursor is a complete statement, start your reply with a line break and the indentation of the new line. If it is half-written, finish it on the same line.'
      )
    }
  }
  if (word && !UNSPACED.test(word)) {
    task.push(
      `Begin your reply with "${word}", the last word before the cursor (completed if it is half-typed), then continue.`
    )
  }
  task.push(
    tail
      ? `Your text is inserted right after: "${tail}"`
      : 'The cursor is on an empty line.'
  )
  if (rejected?.trim()) {
    const shown = rejected.trim().slice(0, MAX_REJECTED)
    task.push(
      `The author dismissed this suggestion; write a different continuation: "${shown}"`
    )
  }
  const content = [
    documentTag({}, [
      ['file', state.facet(openDocName)],
      ['format', format],
    ]),
    `<excerpt${window.atStart ? ' start="document"' : ''}>\n${window.prefix}${CURSOR}${window.suffix}\n</excerpt>`,
    `<task>\n${task.join('\n')}\n</task>`,
  ].join('\n\n')
  return {
    system: plainSystem(format, codeLanguage),
    content,
    clean: (raw: string, done: boolean) =>
      cleanPlain(raw, done, {
        format,
        kind,
        part: place.part,
        before: window.prefix,
        after: window.suffix,
      }),
  }
}
