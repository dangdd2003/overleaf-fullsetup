import Path from 'node:path'
import { normalizeProjectPath } from './AiAssistProjectPath.mjs'
import {
  changesChildCode,
  changesRCode,
  introducedLatexEscape,
  isPartlyJudged,
  LATEX_ESCAPE_MESSAGE,
  namesFile,
  newlyNamedFiles,
  runsFile,
} from './AiAssistLatexGuard.mjs'
import {
  proseInChunk,
  proseInChunkError,
  unusedReferences,
} from '../../shared/markdown-scan.mjs'
import logger from '@overleaf/logger'
import { promiseMapWithLimit } from '@overleaf/promise-utils'
import {
  projectGateway,
  runInProjectScope,
  checkProjectRead,
  PdfPageError,
  PDF_PAGE_ERRORS,
  REGIONS as PDF_PAGE_REGIONS,
  resolveBlock,
  buildFingerprint,
  digestContent,
  diffFingerprints,
} from './AgentProjectGateway.mjs'
import Settings from '@overleaf/settings'
import { LatexLogParser } from './LatexLogParser.mjs'
import { matchesGlob } from './AiAssistGlob.mjs'
import { formatOf, hasRChunks } from '../../shared/file-format.mjs'
import { buildProjectIndex, matchSection } from './AiAssistProjectIndex.mjs'
import { regexSearch } from './AiAssistRegexSearch.mjs'
import {
  imagePolicyFor,
  inspectOptionsFor,
  wantsColor,
} from './AiAssistImagePolicy.mjs'
import { isInstructionPath, isProgramPath } from './AiAssistModePolicy.mjs'
import {
  getSafeCompilers,
  hasPhitexAccess,
} from '../../../../app/src/Features/Compile/PhitexAccess.mjs'
import { canUseTypst, getTypstVersion } from '../../../../app/src/Features/Compile/TypstAccess.mjs'
import { parseRLog, withoutRErrors } from '../../shared/r-log.mjs'
import { parseTypstLog } from '../../shared/typst-log.mjs'
import {
  COLLABORATOR_TOOL_SPECS,
  collaboratorFailure,
  previewCommentCall,
  runCollaboratorTool,
} from './AiAssistCollaboratorTools.mjs'
import {
  outdatedRefusal,
  previewFileChange,
  runFileChange,
  searchLibrary,
  UNKNOWN_STORAGE_RESULT,
} from './AiAssistFileTools.mjs'

// A tool call reads the project through one snapshot: one flush plus one bulk
// read, instead of one document-updater request per document per call. Short
// enough that a user typing alongside the agent is seen on the next step;
// read_file and edit_file still read the live document.
const SNAPSHOT_TTL_MS = 5000
// Bounds the document-updater requests made when the flush fails.
const SNAPSHOT_READ_CONCURRENCY = 8
const MAX_FILE_ROWS = 400
const MAX_READ_LINES = 1000
// Without from/to, read_file returns a window instead of a whole long file:
// the result stays in the conversation and is re-sent on every later step.
const DEFAULT_READ_LINES = 500
const MAX_SEARCH_HITS = 50
// Search results are re-sent on every later step, so each hit carries only a
// few lines of context, and each line is cut at a fixed length. The hit line
// keeps more: a LaTeX paragraph is often one long line, and the match can sit
// far into it.
const MAX_SEARCH_CONTEXT_LINES = 5
const MAX_SEARCH_HIT_CHARS = 2000
const MAX_SEARCH_CONTEXT_CHARS = 300
const truncateSearchLine = (text, max) =>
  text.length > max ? `${text.slice(0, max)}... [truncated]` : text
const MAX_REMEMBERED_COMPILES = 100
const MAX_PDF_QUERY_CHARS = 200
// CLSI build ids and server ids, as McpCompileController validates them. A
// build id from the browser is only ever used to read that build's output.
const OBJECT_ID_RE = /^[0-9a-f]{24}$/i
// Highlights the viewer draws at most, and the bounds of one box's numbers
const MAX_PDF_BOXES = 200
const MAX_PDF_PAGE = 10_000
const MAX_PDF_POINTS = 100_000
const BUILD_ID_RE = /^[a-f0-9]+-[a-f0-9]+$/
const CLSI_SERVER_ID_RE = /^[a-z0-9-]+$/

const FORBIDDEN_ACCOUNT_KEYS = new Set([
  'password',
  'email',
  'emails',
  'first_name',
  'last_name',
  'role',
  'institution',
  'tokens',
  'sessions',
  'saml',
  'billing',
  'subscription',
  'admin',
])

/** Keys the AI tools may never change, whatever case the model sent them in. */
function forbiddenAccountKeysIn(keys) {
  return keys.filter(k => FORBIDDEN_ACCOUNT_KEYS.has(k.toLowerCase()))
}

async function saveUser(user) {
  if (typeof user.save === 'function') {
    await user.save()
  }
}

const ALLOWED_APPEARANCE_KEYS = new Set([
  'overallTheme',
  'editorTheme',
  'editorLightTheme',
  'editorDarkTheme',
  'darkModePdf',
  'fontSize',
  'fontFamily',
  'lineHeight',
])

export const DARK_EDITOR_THEMES = new Set([
  'ambiance',
  'chaos',
  'clouds_midnight',
  'cobalt',
  'dracula',
  'gob',
  'gruvbox',
  'idle_fingers',
  'kr_theme',
  'merbivore',
  'merbivore_soft',
  'mono_industrial',
  'monokai',
  'nord_dark',
  'overleaf_dark',
  'pastel_on_dark',
  'solarized_dark',
  'terminal',
  'tomorrow_night',
  'tomorrow_night_blue',
  'tomorrow_night_bright',
  'tomorrow_night_eighties',
  'twilight',
  'vibrant_ink',
])

export const LIGHT_EDITOR_THEMES = new Set([
  'chrome',
  'clouds',
  'crimson_editor',
  'dawn',
  'dreamweaver',
  'eclipse',
  'github',
  'iplastic',
  'katzenmilch',
  'kuroir',
  'overleaf',
  'solarized_light',
  'sqlserver',
  'textmate',
  'tomorrow',
  'xcode',
])

// The values the settings menu offers. The account's settings follow the user
// into every project, where the model reads them back: free text in them would
// carry what one project holds, or an instruction, into all the others.
const EDITOR_THEMES = [...DARK_EDITOR_THEMES, ...LIGHT_EDITOR_THEMES]
const FONT_FAMILIES = ['monaco', 'lucida', 'opendyslexicmono']
const LINE_HEIGHTS = ['compact', 'normal', 'wide']
const FONT_SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 22, 24]
const PDF_VIEWERS = ['pdfjs', 'native']
const EDITOR_MODES = ['none', 'default', 'vim', 'emacs']
const ON_OFF = [true, false]
// What is stored for each name of an overall theme
const OVERALL_THEMES = new Map([
  ['', ''],
  ['dark', ''],
  ['default', ''],
  ['light', 'light-'],
  ['light-', 'light-'],
  ['system', 'system'],
])
const overallThemeOf = value =>
  OVERALL_THEMES.get(String(value).toLowerCase().trim())

/** The setting whose value is not one of the allowed ones, as an error. */
function refuseUnknownValues(args, allowed) {
  const key = Object.keys(allowed).find(
    k => args[k] != null && !allowed[k].includes(args[k])
  )
  return key
    ? {
        error: `Unsupported value for ${key}. Nothing was changed. list_available_settings has the allowed values.`,
      }
    : null
}

/** The stored value when it is one of the allowed ones, else the default. */
const knownValue = (allowed, value, fallback) =>
  allowed.includes(value) ? value : fallback

const ALLOWED_COMPILER_KEYS = new Set([
  'compiler',
  'imageName',
  'typstVersion',
  'rootDocPath',
  'rootDocId',
  'draft',
  'stopOnFirstError',
])

const ALLOWED_EDITOR_KEYS = new Set([
  'mode',
  'autoComplete',
  'autoPairDelimiters',
  'syntaxValidation',
  'pdfViewer',
  'mathPreview',
  'breadcrumbs',
  'editorTabs',
  'spellCheckLanguage',
])

function normalizeLines(str) {
  return (str || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

// For hints only: it also takes off numbers that belong to the text
function cleanLineNumbers(text) {
  return (text || '').replace(/^[^\S\n]*\d+[:|]\s?/gm, '')
}

const NUMBER_PREFIX = /^\s*\d+[:|]/

/**
 * Text in which every line carries the number read_file puts before it, counted
 * on without a gap: the first number and the lines without theirs. Else null.
 */
function numberedLines(text) {
  const lines = normalizeLines(text).split('\n')
  const ending = lines.length > 1 && lines.at(-1) === '' ? lines.splice(-1) : []
  const first = parseInt(lines[0], 10)
  const bare = []
  for (const [index, line] of lines.entries()) {
    const match = /^([1-9]\d*)[:|](?: (.*))?$/.exec(line)
    if (Number(match?.[1]) !== first + index) return null
    bare.push(match[2] ?? '')
  }
  return { first, lines: bare, text: [...bare, ...ending].join('\n') }
}

/**
 * The quoted text without read_file's line numbers. They are taken off only when
 * the document has these lines at these numbers and none starts with a number of
 * its own: "8080: web" may be the text itself.
 */
function unnumberAnchor(docText, anchor) {
  const numbered = numberedLines(anchor)
  if (!numbered) return anchor
  const from = numbered.first - 1
  const docLines = normalizeLines(docText)
    .split('\n')
    .slice(from, from + numbered.lines.length)
  const quoted =
    docLines.length === numbered.lines.length &&
    docLines.every((line, index) => {
      const bare = numbered.lines[index].trim()
      if (NUMBER_PREFIX.test(line)) return false
      return bare
        ? line.includes(bare) || line.includes(unescapeCommands(bare))
        : !line.trim()
    })
  return quoted ? numbered.text : anchor
}

// A line as the context shows it: "12: text", or "12: " for an empty one
const NUMBERED_LINE = /^([1-9]\d*)[:|](?: (.*))?$/

/** Whether "N: rest" is the document's line N, as it is or lightly changed. */
function quotesLine(match, docLines) {
  const line = docLines[Number(match[1]) - 1]
  if (line === undefined || NUMBER_PREFIX.test(line)) return false
  const real = line.trim()
  const rest = (match[2] ?? '').trim()
  if (!rest || !real) return rest === real
  if (rest === real) return true
  if (real.length < 8) return false
  const max = Math.min(rest.length, real.length)
  let head = 0
  while (head < max && rest[head] === real[head]) head++
  let tail = 0
  while (head + tail < max && rest.at(-1 - tail) === real.at(-1 - tail)) tail++
  return head + tail >= 0.6 * real.length
}

/** The lines replaced and the one on each side. */
const linesAround = (docLines, startLine, endLine) =>
  docLines.slice(Math.max(0, startLine - 2), endLine + 1)

/**
 * newText without read_file's line numbers. They are taken off when they count
 * on from the first line replaced, or when the document's own lines show that
 * they are its numbers. Never when a line there starts with a number of its own.
 */
function cleanLineNumberPrefixes(text, docText, startLine, endLine) {
  const docLines = normalizeLines(docText).split('\n')
  if (linesAround(docLines, startLine, endLine).some(l => NUMBER_PREFIX.test(l))) {
    return text
  }
  const numbered = numberedLines(text)
  if (numbered?.first === startLine) return numbered.text

  const lines = normalizeLines(text).split('\n')
  const matches = lines.map(line => NUMBERED_LINE.exec(line))
  const found = matches.filter(match => match !== null)
  const proven = found.filter(match => quotesLine(match, docLines))
  if (proven.length === 0) return text
  // Lines quoted from nowhere are taken too when every line is numbered, upwards
  const isNumberedThroughout = lines.every(
    (line, index) => !line.trim() || matches[index]
  ) && found.every((match, index) => !index || Number(match[1]) > Number(found[index - 1][1]))
  if (proven.length !== found.length && !isNumberedThroughout) return text
  return lines
    .map((line, index) => (matches[index] ? (matches[index][2] ?? '') : line))
    .join('\n')
}

/**
 * The first line of newText that still carries a line number of the context,
 * where the text it replaces has none. `prose` is a LaTeX, Typst or Markdown
 * file, where a line does not start with "12: " by itself.
 */
function strayLineNumber(text, docText, startLine, endLine, prose) {
  const docLines = normalizeLines(docText).split('\n')
  if (!docText.trim()) return null
  if (linesAround(docLines, startLine, endLine).some(l => NUMBER_PREFIX.test(l))) {
    return null
  }
  const lines = normalizeLines(text).split('\n')
  return (
    lines.find(line => {
      const match = NUMBERED_LINE.exec(line)
      if (!match || docLines.includes(line)) return false
      if (quotesLine(match, docLines)) return true
      const number = Number(match[1])
      return (
        prose &&
        number >= startLine - 8 &&
        number <= endLine + lines.length + 6
      )
    }) ?? null
  )
}

/** What the model reads when its text still has the line numbers. */
const lineNumberError = (line) =>
  `newText still has the line numbers of the context (the line "${line.slice(0, 80)}"). The "N: " before a line is not part of the file: send the text again without them.`

const indentationOf = line => /^[ \t]*/.exec(line)[0]

/**
 * What an edit replaces and what goes there, for a match at start..end. A match
 * that is not exact begins at its first word, or at a line that newText does not
 * indent as the document does, so the whole line is replaced and newText is
 * moved to the document's indentation.
 */
function fitReplacement(docText, start, end, oldText, newText, isExact) {
  const lineStart = start === 0 ? 0 : docText.lastIndexOf('\n', start - 1) + 1
  if (docText.slice(lineStart, start).trim()) return { start, newText }
  const startLine = docText.slice(0, start).split('\n').length
  const text = cleanLineNumberPrefixes(
    newText,
    docText,
    startLine,
    startLine + docText.slice(start, end).split('\n').length - 1
  )
  if (isExact) return { start, newText: text }

  const isFilled = line => line.trim() !== ''
  const quote = unnumberAnchor(docText, oldText).split('\n')
  const quotedLines = quote.filter(isFilled)
  const quoted = indentationOf(quotedLines[0] ?? '')
  const actual = indentationOf(docText.slice(lineStart, end))
  let lines = text.split('\n')
  // Such a match has no blank lines around it: those of the quote stay in the
  // document, so newText does not bring them again
  const blanksBefore = quote.findIndex(isFilled)
  const blanksAfter = [...quote].reverse().findIndex(isFilled)
  let first = lines.findIndex(isFilled)
  if (first !== -1) {
    const after = [...lines].reverse().findIndex(isFilled)
    lines = lines.slice(
      Math.min(first, blanksBefore),
      lines.length - Math.min(after, blanksAfter)
    )
    first = lines.findIndex(isFilled)
  }
  if (
    first === -1 ||
    quoted === actual ||
    (quoted === '' && lines[first].startsWith(actual))
  ) {
    return { start: lineStart, newText: lines.join('\n') }
  }
  // Quoted from the first word on, with the later lines as the document has them
  const lastLine = docText.slice(docText.lastIndexOf('\n', end - 1) + 1, end)
  const isFirstOnly =
    quoted === '' &&
    quotedLines.length > 1 &&
    indentationOf(quotedLines.at(-1)) === indentationOf(lastLine)
  return {
    start: lineStart,
    newText: lines
      .map((line, index) =>
        isFilled(line) &&
        line.startsWith(quoted) &&
        (index === first || !isFirstOnly)
          ? actual + line.slice(quoted.length)
          : line
      )
      .join('\n'),
  }
}

function abortSignalError() {
  const err = new Error('The tool call was cancelled.')
  err.code = 'aborted'
  return err
}

/**
 * The last check before a write. A stopped run starts no write; once this
 * passes, onCommit tells the run the write has started, so Stop waits for its
 * real outcome instead of cancelling it (see raceAbort in AiAssistRunManager).
 */
function commitPoint(signal, onCommit) {
  if (signal?.aborted) throw abortSignalError()
  onCommit?.()
}

// A server-side compile the tool waits for at most this long.
const COMPILE_DEADLINE_MS = 300_000

/**
 * Resolves with promise, or rejects with code 'timedOut' after ms, or with
 * code 'aborted' when signal fires first.
 */
function withDeadline(promise, ms, signal) {
  let timer
  let onAbort
  const stop = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('Timed out')
      err.code = 'timedOut'
      reject(err)
    }, ms)
    if (signal) {
      onAbort = () => {
        const err = new Error('Aborted')
        err.code = 'aborted'
        reject(err)
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
  })
  return Promise.race([promise, stop]).finally(() => {
    clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
  })
}

// get_references and get_outline results are re-sent on every later step, so
// each list is capped. The result says how many rows there were (totals) and
// which lists were cut (truncated).
const MAX_REFERENCE_ROWS = 300
const MAX_OUTLINE_ROWS = 300
function capRowKinds(result, kinds, max) {
  const totals = {}
  const truncated = {}
  const out = { ...result }
  for (const kind of kinds) {
    if (!Array.isArray(result[kind])) continue
    totals[kind] = result[kind].length
    truncated[kind] = result[kind].length > max
    out[kind] = result[kind].slice(0, max)
  }
  if (Object.keys(totals).length === 0) return result
  return { ...out, totals, truncated }
}
const REFERENCE_KINDS = [
  'labels',
  'duplicateLabels',
  'refs',
  'citations',
  'bibKeys',
  'duplicateBibKeys',
  'incompleteBibEntries',
  'uncitedBibKeys',
  'unusedLabels',
]

// Returned when an edit's target moved between review and write.
const DRIFTED_EDIT_RESULT = Object.freeze({
  status: 'drifted',
  error:
    'The file changed since the edit was reviewed; re-read and propose again.',
})

// Every error result carries isError: true, for the model and the UI alike.
// The existing fields stay as they are.
function markErrorResult(result) {
  if (
    !result ||
    typeof result !== 'object' ||
    Array.isArray(result) ||
    !(
      result.error ||
      result.status === 'error' ||
      result.status === 'drifted' ||
      result.status === 'timedOut'
    )
  ) {
    return result
  }
  return { ...result, isError: true }
}

function errorSignature(e) {
  return `${e.file || ''}::${(e.message || '').trim()}`
}

function computeErrorDelta(currentErrors = [], previousErrors = []) {
  const prevMap = new Map()
  const currMap = new Map()
  for (const e of previousErrors) {
    const sig = errorSignature(e)
    prevMap.set(sig, (prevMap.get(sig) || 0) + 1)
  }
  for (const e of currentErrors) {
    const sig = errorSignature(e)
    currMap.set(sig, (currMap.get(sig) || 0) + 1)
  }

  const newErrors = currentErrors.filter(
    e => (prevMap.get(errorSignature(e)) || 0) === 0
  )

  let resolvedErrorsCount = 0
  for (const [sig, count] of prevMap) {
    const currCount = currMap.get(sig) || 0
    if (count > currCount) {
      resolvedErrorsCount += count - currCount
    }
  }

  const countDelta = currentErrors.length - previousErrors.length

  return {
    countDelta,
    newErrors,
    newErrorsCount: newErrors.length,
    resolvedErrorsCount,
    regressed: countDelta > 0 || newErrors.length > 0,
  }
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0
  const normH = normalizeLines(haystack)
  const normN = normalizeLines(needle)
  if (!normN) return 0
  let count = 0
  let index = normH.indexOf(normN)
  while (index !== -1) {
    count += 1
    index = normH.indexOf(normN, index + Math.max(1, normN.length))
  }
  if (count > 0) return count

  const trimH = normH
    .split('\n')
    .map(l => l.trimEnd())
    .join('\n')
  const trimN = normN
    .split('\n')
    .map(l => l.trimEnd())
    .join('\n')
  if (!trimN) return 0
  index = trimH.indexOf(trimN)
  while (index !== -1) {
    count += 1
    index = trimH.indexOf(trimN, index + Math.max(1, trimN.length))
  }
  return count
}

// Models double the backslash of a command in JSON, e.g. \\centering -> \centering
function unescapeCommands(text) {
  return text.replace(/\\\\([a-zA-Z@]+)/g, '\\$1')
}

// For hints only (see cleanLineNumbers)
function cleanOldText(text) {
  return unescapeCommands(cleanLineNumbers(text))
}

// JSON reads "\\title" with one backslash as a tab and "itle"
const LOST_COMMANDS = { '\t': '\\t', '\b': '\\b', '\f': '\\f', '\r': '\\r' }

/** The text with the backslashes that the model's JSON lost. */
function restoreCommands(text) {
  return text.replace(/[\t\b\f\r](?=[a-zA-Z])/g, char => LOST_COMMANDS[char])
}

/**
 * newText with the same mistakes put right as in the quote, for a quote whose
 * commands were found only after that. `matched` is what the document has.
 */
function fitCommands(newText, anchor, matched) {
  if (anchor === matched) return newText
  // A tab before a word is indentation, unless the document has that command
  const commands = matched.match(/\\[a-zA-Z]+/g) ?? []
  const isLost = (anchor.match(/[\t\b\f\r][a-zA-Z]+/g) ?? []).some(word =>
    commands.includes(restoreCommands(word))
  )
  const text = isLost ? restoreCommands(newText) : newText
  return text.replace(/(?<!\\)\\(\\[a-zA-Z@]+)/g, (doubled, command) =>
    anchor.includes(doubled) && !matched.includes(doubled) ? command : doubled
  )
}

const ROW_END = /[ \t]*\\+\s*$/

/**
 * The quoted lines where only the end of the row differs: the last row of a table
 * often has no "\\\\", but its quote does. Whole lines only, in one place only.
 */
function findRowWithOtherEnd(docText, quote) {
  if (!ROW_END.test(quote)) return null
  const row = quote.replace(ROW_END, '')
  if (!row.trim()) return null
  const restOfLine = /([ \t]*\\*)[ \t]*(?=\n|$)/y
  let found = null
  let at = docText.indexOf(row)
  for (; at !== -1; at = docText.indexOf(row, at + 1)) {
    const lineStart = at === 0 ? 0 : docText.lastIndexOf('\n', at - 1) + 1
    restOfLine.lastIndex = at + row.length
    const rest = restOfLine.exec(docText)
    if (!rest || docText.slice(lineStart, at).trim()) continue
    if (found) return null
    const rowEnd = rest[1].trimEnd()
    found = { charStart: at, charEnd: at + row.length + rowEnd.length, rowEnd }
  }
  return found
}

function tokenizeCode(str) {
  const tokens = []
  const re = /\\[a-zA-Z@]+|[^\s\\{}]+|[\\{}]/g
  let m
  while ((m = re.exec(str)) !== null) {
    tokens.push({
      text: m[0],
      start: m.index,
      end: m.index + m[0].length,
    })
  }
  return tokens
}

// A text of one repeated word or line would hold up the server
const MAX_RUN_COMPARISONS = 20_000_000

/** Where `run` occurs in `items`, when it does so exactly once. Else -1. */
function uniqueRunIndex(items, run) {
  let found = -1
  let comparisons = 0
  for (let i = 0; i <= items.length - run.length; i++) {
    let j = 0
    while (j < run.length && items[i + j] === run[j]) j++
    comparisons += j + 1
    if (comparisons > MAX_RUN_COMPARISONS) return -1
    if (j < run.length) continue
    if (found !== -1) return -1
    found = i
  }
  return found
}

function findWhitespaceAgnosticAnchor(haystack, needle) {
  if (!needle || !haystack) return null
  const hTokens = tokenizeCode(haystack)
  const nTokens = tokenizeCode(needle)
  if (nTokens.length === 0) return null

  const index = uniqueRunIndex(
    hTokens.map(t => t.text),
    nTokens.map(t => t.text)
  )
  if (index === -1) return null
  const charStart = hTokens[index].start
  const charEnd = hTokens[index + nTokens.length - 1].end
  return {
    matchedText: haystack.slice(charStart, charEnd),
    charStart,
    charEnd,
  }
}

/**
 * The quoted text as given, then without line numbers and, in a LaTeX file,
 * with the backslashes that JSON doubled or lost put right. `wholeText` is the document when docText is only
 * a part of it: line numbers count from its start.
 */
function anchorForms(anchor, { latex = true, wholeText }) {
  const bare = unnumberAnchor(wholeText, anchor)
  if (!latex) return [...new Set([anchor, bare])]
  const forms = [anchor, bare, unescapeCommands(bare)]
  // In a document with tabs, one in newText can be meant
  if (!wholeText.includes('\t')) forms.push(restoreCommands(bare))
  return [...new Set(forms)]
}

/**
 * Whether the text is in the document exactly once, as it is. countOccurrences
 * also counts text that differs in the spaces at the end of a line.
 */
function occursOnce(docText, text) {
  const doc = normalizeLines(docText)
  const quote = normalizeLines(text)
  const at = quote ? doc.indexOf(quote) : -1
  return at !== -1 && doc.indexOf(quote, at + 1) === -1
}

function locateAnchorInText(docText, anchor, { latex, wholeText = docText } = {}) {
  if (!docText || !anchor) return null
  const forms = anchorForms(anchor, { latex, wholeText })

  // 1. Exact match, 2. cleaned backslashes / line numbers
  for (const form of forms) {
    if (occursOnce(docText, form)) {
      return { type: form === anchor ? 'exact' : 'cleaned', anchor: form }
    }
  }

  for (const form of latex ? forms : []) {
    const row = findRowWithOtherEnd(docText, form)
    if (row) {
      const anchor = docText.slice(row.charStart, row.charEnd)
      return { type: 'cleaned', anchor, ...row }
    }
  }

  // 3. Fuzzy anchor matching
  for (const form of forms) {
    const fuzzy = findFuzzyUniqueAnchor(docText, form)
    if (fuzzy) {
      // The place is counted in text without "\r\n"
      return docText.includes('\r\n')
        ? { type: 'fuzzy', anchor: fuzzy.anchor }
        : { type: 'fuzzy', ...fuzzy }
    }
  }

  // 4. Whitespace-agnostic token matching
  for (const form of forms) {
    const match = findWhitespaceAgnosticAnchor(docText, form)
    if (match) {
      return {
        type: 'whitespace',
        anchor: match.matchedText,
        charStart: match.charStart,
        charEnd: match.charEnd,
      }
    }
  }

  // 5. Fuzzy word window matching
  for (const form of forms) {
    const match = findFuzzyWordWindow(docText, form)
    if (match) {
      return {
        type: 'fuzzy_words',
        anchor: match.anchor,
        charStart: match.charStart,
        charEnd: match.charEnd,
        score: match.score,
      }
    }
  }

  return null
}

const MAX_FUZZY_WORDS = 20_000
const MAX_FUZZY_HITS = 200
const MAX_FUZZY_NEEDLE_WORDS = 1000
// Other documents scanned for an edit whose named file misses
const MAX_CROSS_FILE_DOCS = 200

function countWords(text) {
  let count = 0
  // Counted in one pass, with no array of tokens for a long file
  const re = /\S+/g
  while (re.exec(text) !== null) {
    count += 1
    if (count > MAX_FUZZY_WORDS) break
  }
  return count
}

/** Exact or line-number-cleaned match only: no fuzzy cascade. */
function locateExactAnchor(docText, anchor, latex) {
  if (!docText || !anchor) return null
  for (const form of anchorForms(anchor, { latex, wholeText: docText })) {
    if (occursOnce(docText, form)) {
      return { type: form === anchor ? 'exact' : 'cleaned', anchor: form }
    }
  }
  return null
}

function cleanWord(w) {
  return (w || '').toLowerCase().replace(/[^a-z0-9\\]/g, '')
}

function findFuzzyWordWindow(docText, needleText, threshold = 0.75) {
  if (!docText || !needleText) return null
  // The window search is O(words x window) and runs per edit: a long file
  // would stall the run, so it is skipped above this many words.
  if (countWords(docText) > MAX_FUZZY_WORDS) return null
  // Signs alone ("- ", "}") are not compared
  const wordsOf = text => {
    const all = []
    for (const m of text.matchAll(/\S+/g)) {
      const clean = cleanWord(m[0])
      all.push({ raw: m[0], clean, start: m.index, end: m.index + m[0].length })
    }
    return { all, words: all.filter(word => word.clean) }
  }
  const { all: docAll, words: docWords } = wordsOf(docText)
  const { all: needleAll, words } = wordsOf(needleText)
  const needleWords = words.map(word => word.clean)

  if (needleWords.length < 3 || docWords.length < 3) return null
  const nLen = needleWords.length
  if (nLen > MAX_FUZZY_NEEDLE_WORDS) return null

  const hits = []
  const minW = Math.max(3, nLen - 4)
  const maxW = Math.min(docWords.length, nLen + 4)

  for (let i = 0; i <= docWords.length - minW; i++) {
    for (let w = minW; w <= Math.min(docWords.length - i, maxW); w++) {
      let matches = 0
      let d = 0
      let n = 0
      while (d < w && n < nLen) {
        if (docWords[i + d].clean === needleWords[n]) {
          matches++
          d++
          n++
        } else if (d + 1 < w && docWords[i + d + 1].clean === needleWords[n]) {
          d += 2
          n++
          matches += 0.8
        } else if (
          n + 1 < nLen &&
          docWords[i + d].clean === needleWords[n + 1]
        ) {
          d++
          n += 2
          matches += 0.8
        } else {
          d++
          n++
        }
      }
      const score = (2 * matches) / (w + nLen)
      if (score >= threshold) {
        hits.push({ startIdx: i, endIdx: i + w - 1, score })
        if (hits.length >= MAX_FUZZY_HITS) break
      }
    }
    if (hits.length >= MAX_FUZZY_HITS) break
  }

  // So many are not one place in the document
  if (hits.length === 0 || hits.length >= MAX_FUZZY_HITS) return null

  hits.sort((a, b) => b.score - a.score)
  const clusters = []
  for (const hit of hits) {
    let merged = false
    for (const cluster of clusters) {
      if (
        Math.max(hit.startIdx, cluster.best.startIdx) <=
        Math.min(hit.endIdx, cluster.best.endIdx)
      ) {
        merged = true
        break
      }
    }
    if (!merged) {
      clusters.push({ best: hit })
    }
  }

  if (clusters.length === 1 && clusters[0].best.score >= threshold) {
    const best = clusters[0].best
    // The signs the quote starts and ends with belong to the match
    let from = docAll.indexOf(docWords[best.startIdx])
    for (let n = needleAll.indexOf(words[0]) - 1; n >= 0; n--) {
      if (docAll[from - 1]?.raw !== needleAll[n].raw) break
      from--
    }
    let to = docAll.indexOf(docWords[best.endIdx])
    for (let n = needleAll.indexOf(words.at(-1)) + 1; n < needleAll.length; n++) {
      if (docAll[to + 1]?.raw !== needleAll[n].raw) break
      to++
    }
    const startChar = docAll[from].start
    const endChar = docAll[to].end
    return {
      anchor: docText.slice(startChar, endChar),
      charStart: startChar,
      charEnd: endChar,
      score: best.score,
    }
  }

  return null
}

function formatAmbiguousOccurrences(
  docText,
  lineNumbers,
  maxOccurrences = 4
) {
  const lines = (docText || '').split('\n')
  const shown = (lineNumbers || []).slice(0, maxOccurrences)
  const previews = shown.map(lineNo => {
    const idx = lineNo - 1
    const start = Math.max(0, idx - 1)
    const end = Math.min(lines.length, idx + 3)
    const snippet = lines
      .slice(start, end)
      .map((l, offset) => `    ${start + offset + 1}: ${l}`)
      .join('\n')
    return `  Occurrence around line ${lineNo}:\n${snippet}`
  })

  return previews.join('\n\n')
}

function findMatchingLines(haystack, needle) {
  if (!needle || !haystack) return []
  const hLines = normalizeLines(haystack).split('\n')
  for (const text of [needle, cleanOldText(normalizeLines(needle))]) {
    const targetLine = normalizeLines(text)
      .split('\n')
      .map(l => l.trim())
      .find(Boolean)
    if (!targetLine) continue

    const results = []
    for (let i = 0; i < hLines.length; i++) {
      const trimmedH = hLines[i].trim()
      if (
        trimmedH === targetLine ||
        (targetLine.length > 5 && trimmedH.includes(targetLine))
      ) {
        results.push(i + 1)
      }
    }
    if (results.length > 0) return results.slice(0, 5)
  }
  return []
}

/** The lines of the document the needle matches when indentation is ignored. */
function findFuzzyUniqueAnchor(haystack, needle) {
  if (!needle) return null
  const hLines = normalizeLines(haystack).split('\n')
  const nLines = normalizeLines(needle)
    .split('\n')
    .map(l => l.trim())
  while (nLines.length > 0 && nLines[nLines.length - 1] === '') nLines.pop()
  if (nLines.length === 0) return null
  const trimmedN = nLines.slice(nLines.findIndex(l => l !== ''))

  const index = uniqueRunIndex(
    hLines.map(l => l.trim()),
    trimmedN
  )
  if (index === -1) return null
  const anchor = hLines.slice(index, index + trimmedN.length).join('\n')
  // The same words can come earlier, inside another line
  const charStart = hLines.slice(0, index).join('\n').length + (index ? 1 : 0)
  return { anchor, charStart, charEnd: charStart + anchor.length }
}

function nearestLines(text, oldText, limit = 5) {
  const cleaned = cleanOldText(oldText || '')
  const probes = cleaned
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length >= 4)
  if (probes.length === 0) return []

  const lines = normalizeLines(text).split('\n')
  const scored = []

  lines.forEach((line, index) => {
    const candidate = line.trim()
    if (!candidate) return
    for (const probe of probes) {
      let score = 0
      if (candidate === probe) score = 3
      else if (candidate.includes(probe) || probe.includes(candidate)) score = 2
      else if (
        probe.length > 6 &&
        candidate.toLowerCase().includes(probe.slice(0, 6).toLowerCase())
      ) {
        score = 1
      }
      if (score > 0) {
        scored.push({ line: index + 1, text: line, score })
        break
      }
    }
  })

  return scored
    .sort((a, b) => b.score - a.score || a.line - b.line)
    .slice(0, limit)
    .map(({ line, text: lineText }) => ({ line, text: lineText }))
}

const MAX_EXCERPT_LINES = 8

/**
 * The log lines TeX printed for one parsed error (`l.12 \foo` and friends),
 * taken from the entry itself rather than searched for in the whole log, so
 * two errors with the same message each keep their own context. The first raw
 * line is the message, which the caller already shows.
 */
function errorExcerpt(entry) {
  if (!entry || typeof entry.raw !== 'string') return null
  const lines = entry.raw
    .split('\n')
    .slice(1)
    .filter(line => line.trim() !== '')
    .slice(0, MAX_EXCERPT_LINES)
  return lines.length > 0 ? lines.join('\n') : null
}

const EDIT_CONTEXT_LINES = 3
const MAX_EDIT_EXCERPT_LINES = 40

/**
 * Where an applied edit landed, in the document as it is now. Line numbers the
 * model read before the edit are stale below it; the new range, the shift and
 * the numbered lines around the change let it chain further edits without
 * reading the file again.
 */
function describeAppliedEdit(plan) {
  const startLine = Math.max(1, plan.startLine || 1)
  const newSpan = plan.newText ? plan.newText.split('\n').length : 0
  const endLine = newSpan > 0 ? startLine + newSpan - 1 : null
  const from = Math.max(1, startLine - EDIT_CONTEXT_LINES)
  const to = Math.min(
    plan.lines.length,
    (endLine ?? startLine) + EDIT_CONTEXT_LINES,
    from + MAX_EDIT_EXCERPT_LINES - 1
  )
  return {
    startLine,
    endLine,
    lineDelta:
      typeof plan.previousLineCount === 'number'
        ? plan.lines.length - plan.previousLineCount
        : 0,
    excerpt: plan.lines
      .slice(from - 1, to)
      .map((line, index) => `${from + index}: ${line}`)
      .join('\n'),
  }
}

/**
 * The 1-based line of the last uncommented `\end{document}`, or null. Text
 * appended to the end of such a file lands after it, where LaTeX never reads it.
 */
export function endDocumentLine(docText) {
  const lines = String(docText || '').split('\n')
  for (let index = lines.length - 1; index >= 0; index--) {
    const code = lines[index].replace(/(^|[^\\])%.*$/, '$1')
    if (code.includes('\\end{document}')) return index + 1
  }
  return null
}

/**
 * Whether an edit starting on startLine puts new text below the last
 * `\end{document}`. Editing text that is already there is allowed.
 */
function addsAfterEndDocument(before, after, startLine) {
  const end = endDocumentLine(before)
  if (!end || startLine > end) return false
  const tail = text => {
    const line = endDocumentLine(text)
    if (!line) return []
    const lines = text.split('\n')
    return [lines[line - 1].split('\\end{document}')[1], ...lines.slice(line)]
      .map(rest => rest.trim())
      .filter(rest => rest && !rest.startsWith('%'))
  }
  const had = new Set(tail(before))
  return tail(after).some(line => !had.has(line))
}

const isProse = path => ['latex', 'typst', 'markdown'].includes(formatOf(path))

/** Why a planned edit must not be written, or null. */
function editFault({ path, baseText, lines, oldText, newText, startLine }) {
  const format = formatOf(path)
  const after = lines.join('\n')
  const stray = strayLineNumber(
    newText,
    baseText,
    startLine,
    startLine + oldText.split('\n').length - 1,
    isProse(path)
  )
  if (stray) return lineNumberError(stray)
  if (format === 'markdown') {
    const chunk = proseInChunk(baseText, after)
    if (chunk) return proseInChunkError(path, chunk)
  }
  if (format === 'latex' && addsAfterEndDocument(baseText, after, startLine)) {
    return `That edit would put new text after \\end{document} in ${path}, where LaTeX ignores it. Insert it before the \\end{document} line.`
  }
  return null
}

/**
 * The build a compile left behind, when it wrote a PDF: what
 * view_compiled_pdf_page renders. Anything malformed is dropped rather than
 * passed on to CLSI.
 */
export function compiledBuild(outcome) {
  const buildId =
    typeof outcome?.buildId === 'string' && BUILD_ID_RE.test(outcome.buildId)
      ? outcome.buildId
      : null
  if (!buildId) return { buildId: null, clsiServerId: null }
  const clsiServerId =
    typeof outcome.clsiServerId === 'string' &&
    CLSI_SERVER_ID_RE.test(outcome.clsiServerId)
      ? outcome.clsiServerId
      : null
  return { buildId, clsiServerId }
}

/**
 * Reads the clean flag out of whatever the model actually sent.
 *
 * Mirrors compile-args.ts on the frontend, which serves the in-editor run; this
 * copy serves the background run, where the same tool call executes here
 * instead. Providers vary in how faithfully they honour a boolean schema and
 * local models routinely send `"true"` for `true`, so both sides coerce rather
 * than trusting the declared type.
 */
function wantsCleanCompile(args) {
  if (!args || typeof args !== 'object') return false
  // `clean` is the documented name. The others are the ways models phrase the
  // same idea when they have not read the schema closely.
  const raw =
    args.clean ??
    args.clearCache ??
    args.clear_cache ??
    args.fromScratch ??
    args.from_scratch ??
    args.rebuild
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'number') return raw !== 0
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    return ['true', '1', 'yes', 'y', 'on'].includes(normalized)
  }
  return false
}

/**
 * The status a compile reports. A build with errors that still wrote a PDF is
 * `success_with_errors` (the MCP vocabulary), not a plain failure: the model
 * can look at the pages it got. Other statuses pass through unchanged.
 */
export function withErrorsStatus(status, errorCount, pdfProduced) {
  if (!pdfProduced || errorCount === 0) return status
  if (status === 'failure' || status === 'success') return 'success_with_errors'
  return status
}

/** Sets `key` as the newest entry of a per-project map of bounded size. */
function remember(map, key, value) {
  map.delete(String(key))
  map.set(String(key), value)
  while (map.size > MAX_REMEMBERED_COMPILES) {
    map.delete(map.keys().next().value)
  }
}

// A parsed LaTeX log entry as the compile tool reports it.
function logEntry(e) {
  return {
    file: e.file || null,
    line: typeof e.line === 'number' ? e.line : parseInt(e.line, 10) || null,
    message: e.message || '',
  }
}

// Some gateways send numeric arguments as strings. Anything that is not a
// number is absent (null), so a caller can tell what the model gave.
function optionalNumber(value) {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.trim() !== '') return Number(value)
  return null
}

function isWholeNumberFrom(value, min) {
  return Number.isInteger(value) && value >= min
}

/**
 * The page, or the source block, that view_compiled_pdf_page was asked for.
 * Returns `{ error }` for arguments the model should correct, and otherwise
 * the parsed values with null for each one it did not give.
 */
function parsePdfPageArgs(args = {}) {
  const page = optionalNumber(args.page)
  const line = optionalNumber(args.line)
  const endLine = optionalNumber(args.endLine)
  const path =
    typeof args.path === 'string' && args.path.trim()
      ? args.path.trim().replace(/^\/+/, '')
      : null
  const region = PDF_PAGE_REGIONS.includes(args.region) ? args.region : null
  const block =
    typeof args.block === 'string' && args.block.trim()
      ? args.block.trim().toUpperCase()
      : null
  const labels = args.labels === true || args.labels === 'true'

  if (block !== null) {
    if (!/^B\d+$/.test(block)) {
      return { error: `block must be a label such as "B3", got ${args.block}.` }
    }
    if (page === null) {
      return {
        error:
          'block goes with page: pass the page the label is shown on, with block.',
      }
    }
    if (path || line !== null || endLine !== null) {
      return {
        error:
          'block replaces path, line and endLine: pass page and block, or path and line, not both.',
      }
    }
  }

  if (page !== null && !isWholeNumberFrom(page, 1)) {
    return { error: `page must be a whole number from 1, got ${args.page}.` }
  }
  if (page === null && path && !isWholeNumberFrom(line, 1)) {
    return {
      error: `Pass line with path: the 1-based line of ${path} whose page to show.`,
    }
  }
  if (endLine !== null) {
    if (page !== null) {
      return {
        error:
          'endLine goes with path and line, not with page. Pass page alone, or path, line and endLine. To zoom into the page, pass region.',
      }
    }
    if (!path || line === null) {
      return {
        error:
          'endLine needs path and line: the block from line to endLine is the part of the page to zoom on.',
      }
    }
    if (!isWholeNumberFrom(endLine, line)) {
      return {
        error: `endLine must be a whole number from line (${line}), got ${args.endLine}.`,
      }
    }
  }
  return { page, path, line, endLine, region, block, labels }
}

/**
 * The pages view_compiled_pdf_overview and search_compiled_pdf were asked
 * for. Each end is null when not given, and the inspector applies its own
 * default. The range is checked from fromPage, which is 1 when not given.
 */
function parsePdfPageRange(args = {}) {
  const fromPage = optionalNumber(args.fromPage)
  const toPage = optionalNumber(args.toPage)
  if (fromPage !== null && !isWholeNumberFrom(fromPage, 1)) {
    return { error: `fromPage must be a whole number from 1, got ${args.fromPage}.` }
  }
  const from = fromPage ?? 1
  if (toPage !== null && !isWholeNumberFrom(toPage, from)) {
    return {
      error: `toPage must be a whole number from fromPage (${from}), got ${args.toPage}.`,
    }
  }
  return { fromPage, toPage }
}

/**
 * The source range highlight_in_pdf was asked for: a path and a 1-based line,
 * with an optional endLine that defaults to line. `{ error }` for arguments
 * the model should correct.
 */
function parsePdfSourceRange(args = {}) {
  const path =
    typeof args.path === 'string' ? args.path.trim().replace(/^\/+/, '') : ''
  const line = optionalNumber(args.line)
  const endLine = optionalNumber(args.endLine)
  if (!path || !isWholeNumberFrom(line, 1)) {
    return {
      error:
        'Give either boxes, or a path and a line: the 1-based line of path to highlight, with endLine for a range.',
    }
  }
  if (endLine !== null && !isWholeNumberFrom(endLine, line)) {
    return {
      error: `endLine must be a whole number from line (${line}), got ${args.endLine}.`,
    }
  }
  return { path, line, endLine: endLine ?? line }
}

/**
 * The boxes highlight_in_pdf was given: each a page from 1 and a position and
 * size in PDF points. Malformed boxes are dropped, as the viewer drops them;
 * null when none is left.
 */
export function parsePdfBoxes(value) {
  if (!Array.isArray(value)) return null
  const boxes = []
  for (const item of value) {
    if (boxes.length >= MAX_PDF_BOXES) break
    if (!item || typeof item !== 'object') continue
    const { page, h, v, width, height } = item
    if (!isWholeNumberFrom(page, 1) || page > MAX_PDF_PAGE) continue
    const numbers = [h, v, width, height]
    if (
      !numbers.every(
        n =>
          typeof n === 'number' &&
          Number.isFinite(n) &&
          Math.abs(n) <= MAX_PDF_POINTS
      )
    ) {
      continue
    }
    if (width < 0 || height < 0) continue
    boxes.push({ page, h, v, width, height })
  }
  return boxes.length > 0 ? boxes : null
}

/**
 * What highlight_in_pdf returns. The boxes travel in `highlights`, which the
 * run forwards to the viewer (dispatchPdfResultHighlights); the model is told
 * the count and the pages only (AiAssistToolRender).
 */
function highlightResult(highlights) {
  const pages = [...new Set(highlights.map(box => box.page))].sort(
    (a, b) => a - b
  )
  return { status: 'highlighted', count: highlights.length, pages, highlights }
}

/** Mirrors the in-browser tool's spec. */
const PDF_HIGHLIGHT_SPEC = {
  name: 'highlight_in_pdf',
  description:
    "Show a place in the user's PDF viewer: it highlights the place and scrolls to it. Give path and line (and endLine for a range) to show where a source line lands in the PDF, or boxes in PDF points measured from the top-left of each page. Use it after an edit so the user can see what changed, or to show the passage you are talking about. It changes only the viewer, never the project. A highlight shows where something is, not that it works: only a successful compile shows that.",
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Project file path, such as sections/intro.tex. Use with line.',
      },
      line: {
        type: 'integer',
        minimum: 1,
        description: 'Source line in path.',
      },
      endLine: {
        type: 'integer',
        minimum: 1,
        description: 'Last source line of a range that starts at line. Defaults to line.',
      },
      boxes: {
        type: 'array',
        description: 'Boxes to highlight, instead of a source range.',
        items: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1 },
            h: { type: 'number', description: 'Left edge, PDF points.' },
            v: { type: 'number', description: 'Top edge, PDF points from the top of the page.' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
          required: ['page', 'h', 'v', 'width', 'height'],
        },
      },
    },
    required: [],
  },
}

export class AiAssistTools {
  constructor({
    docUpdater = projectGateway.docUpdater,
    entityHandler = projectGateway.entityHandler,
    projectGetter = projectGateway.projectGetter,
    editorController = projectGateway.editorController,
    compileManager = projectGateway.compileManager,
    clsiManager = projectGateway.clsiManager,
    projectOptionsHandler = projectGateway.projectOptionsHandler,
    userModel = projectGateway.userModel,
    settings = Settings,
    pdfPageInspector = projectGateway.pdfPageInspector,
    pdfStyleInspector = projectGateway.pdfStyleInspector,
    pdfVisualDiff = projectGateway.pdfVisualDiff,
    collaborator = projectGateway.collaborator,
    history = projectGateway.history,
    crossReferences = projectGateway.crossReferences,
    library = projectGateway.library,
  } = {}) {
    this.docUpdater = docUpdater
    this.entityHandler = entityHandler
    this.projectGetter = projectGetter
    this.editorController = editorController
    this.compileManager = compileManager
    this.clsiManager = clsiManager
    this.projectOptionsHandler = projectOptionsHandler
    this.userModel = userModel
    this.settings = settings
    this.pdfPageInspector = pdfPageInspector
    this.pdfStyleInspector = pdfStyleInspector
    this.pdfVisualDiff = pdfVisualDiff
    this.collaborator = collaborator
    this.history = history
    this.crossReferences = crossReferences
    this.library = library
    this.lastCompileResult = new Map()
    this._lastEdits = new Map()
    this._snapshots = new Map()
    this._indexes = new Map()
  }

  async _getRootFolderId(projectId) {
    try {
      if (this.projectGetter?.getProject) {
        const project = await this.projectGetter.getProject(projectId, {
          rootFolder: true,
        })
        return project?.rootFolder?.[0]?._id ?? null
      }
    } catch {
      // ignore
    }
    return null
  }

  async _resolveValidUserId(userId) {
    if (userId && OBJECT_ID_RE.test(String(userId))) {
      return String(userId)
    }
    return null
  }

  _spellCheckLanguages() {
    return (this.settings?.languages || []).map(({ code }) => code)
  }

  async _loadUserForAce(userId) {
    try {
      return (await this.userModel.findById(userId).exec()) || null
    } catch {
      return null
    }
  }

  async _getDocsList(projectId) {
    const raw = await this.entityHandler.getAllDocs(projectId)
    if (Array.isArray(raw)) {
      return raw.map(d => ({
        _id: d._id,
        name: d.name || '',
        path: (d.path || d.name || '').replace(/^\//, ''),
        lines: d.lines || [],
      }))
    }
    if (raw && typeof raw === 'object') {
      return Object.entries(raw).map(([docPath, d]) => ({
        _id: d._id,
        name: d.name || '',
        path: docPath.replace(/^\//, ''),
        lines: d.lines || [],
      }))
    }
    return []
  }

  /** The project's documents without their text, which costs far less to load. */
  async _getDocPaths(projectId) {
    if (!this.entityHandler.getAllDocPaths) return this._getDocsList(projectId)
    const docs = await this.entityHandler.getAllDocPaths(projectId)
    return docs.map(doc => ({ ...doc, path: doc.path.replace(/^\//, '') }))
  }

  /** The live text of a document, or its saved text when that cannot be read. */
  async _getLines(projectId, doc) {
    try {
      const live = await this.docUpdater.getDocument(projectId, doc._id, -1)
      if (live?.lines) return live.lines
    } catch {
      // use the saved text
    }
    if (doc.lines) return doc.lines
    const docs = await this._getDocsList(projectId)
    return docs.find(d => String(d._id) === String(doc._id))?.lines ?? []
  }

  async _getFilesList(projectId) {
    if (!this.entityHandler.getAllFiles) return []
    const raw = await this.entityHandler.getAllFiles(projectId)
    const entries = Array.isArray(raw)
      ? raw.map(file => [file.path || file.name || '', file])
      : Object.entries(raw || {})
    return entries.map(([filePath, file]) => ({
      _id: file._id,
      path: String(filePath).replace(/^\//, ''),
    }))
  }

  /** Keeps the newest compile per project, for at most MAX_REMEMBERED_COMPILES projects. */
  _rememberCompile(projectId, value) {
    remember(this.lastCompileResult, projectId, value)
  }

  /**
   * Where the agent last changed a project, which is the page
   * view_compiled_pdf_page opens when it is not told one, and the block it
   * zooms on in the visual check. The end line is never before the start.
   */
  _rememberEdit(projectId, path, line, endLine = line) {
    if (!path) return
    const start = Math.max(1, Number(line) || 1)
    remember(this._lastEdits, projectId, {
      path,
      line: start,
      endLine: Math.max(start, Number(endLine) || start),
      at: Date.now(),
    })
  }

  invalidateSnapshot(projectId) {
    this._snapshots.delete(String(projectId))
  }

  /**
   * The fingerprint of the project as it is now: every doc's content, every
   * file's id, the root document, compiler and image. Reads the project fresh,
   * since the snapshot cache may predate edits the user made in the editor.
   */
  async _projectFingerprint(projectId) {
    this.invalidateSnapshot(projectId)
    const snapshot = await this._getSnapshot(projectId)
    const project = await this.projectGetter
      .getProject(projectId, { compiler: 1, imageName: 1, typstVersion: 1 })
      .catch(() => null)
    const entries = [
      ...snapshot.docs.map(doc => ({
        path: doc.path,
        digest: digestContent((doc.lines || []).join('\n')),
      })),
      ...snapshot.files.map(file => ({
        path: file.path,
        digest: String(file._id ?? ''),
      })),
    ]
    return buildFingerprint({
      rootDocPath: snapshot.rootPath,
      compiler: project?.compiler ?? null,
      imageName:
        (project?.compiler === 'typst'
          ? project.typstVersion
          : project?.imageName) ?? null,
      entries,
    })
  }

  async _getSnapshot(projectId) {
    // Checked before the cache: snapshots are shared by every user of the
    // project, so a cache hit proves nothing about this caller's access.
    await checkProjectRead()
    const key = String(projectId)
    const now = Date.now()
    const cached = this._snapshots.get(key)
    if (cached && now - cached.at < SNAPSHOT_TTL_MS) return cached.value

    // Cached snapshots can only grow as projects are opened; drop stale ones.
    for (const [otherKey, entry] of this._snapshots) {
      if (now - entry.at >= SNAPSHOT_TTL_MS) this._snapshots.delete(otherKey)
    }

    let flushed = false
    if (this.docUpdater.flushProjectToMongo) {
      try {
        await this.docUpdater.flushProjectToMongo(projectId)
        flushed = true
      } catch {
        // fall back to reading each document from the document updater
      }
    }

    const listed = await this._getDocsList(projectId)
    const docs = flushed
      ? listed
      : await promiseMapWithLimit(
          SNAPSHOT_READ_CONCURRENCY,
          listed,
          async doc => {
            try {
              const fetched = await this.docUpdater.getDocument(
                projectId,
                doc._id,
                -1
              )
              if (fetched?.lines) return { ...doc, lines: fetched.lines }
            } catch {
              // keep the docstore copy
            }
            return doc
          }
        )

    let rootPath = null
    try {
      const project = await this.projectGetter.getProject(projectId, {
        rootDoc_id: 1,
      })
      if (project?.rootDoc_id) {
        const root = docs.find(
          doc => String(doc._id) === String(project.rootDoc_id)
        )
        rootPath = root ? root.path : null
      }
    } catch {
      // no root document: index in file order
    }

    const files = await this._getFilesList(projectId).catch(() => [])
    const docTexts = {}
    for (const doc of docs) docTexts[doc.path] = (doc.lines || []).join('\n')

    const value = { docs, files, rootPath, docTexts }
    this._snapshots.set(key, { at: Date.now(), value })
    return value
  }

  async _getIndex(projectId) {
    const snapshot = await this._getSnapshot(projectId)
    const key = String(projectId)
    // buildProjectIndex returns `previous` unchanged when no file changed.
    const index = buildProjectIndex(
      { docs: snapshot.docTexts, rootPath: snapshot.rootPath },
      this._indexes.get(key)
    )
    // Bounded like the other per-project caches: each index holds a project's text
    remember(this._indexes, key, index)
    return index
  }

  /**
   * The project's root AGENTS.md, or null. Read from the live snapshot, so an
   * edit the agent or the user just made is seen on the next step.
   */
  async getProjectInstructions(projectId, userId) {
    if (!(await this._resolveValidUserId(userId))) return null
    try {
      const snapshot = await runInProjectScope(
        { projectId, userId },
        () => this._getSnapshot(projectId)
      )
      const doc = snapshot.docs.find(
        d => !d.path.includes('/') && d.path.toLowerCase() === 'agents.md'
      )
      if (!doc) return null
      const full = snapshot.docTexts[doc.path] ?? ''
      if (!full.trim()) return null
      return { path: doc.path, text: full }
    } catch (err) {
      logger.warn({ err, projectId }, '[AiAssist] Could not read AGENTS.md')
      return null
    }
  }

  /** Whether the project compiles with Typst, for the run's system prompt. */
  async isTypstProject(projectId, userId) {
    if (!(await this._resolveValidUserId(userId))) return false
    return runInProjectScope({ projectId, userId }, () =>
      this._isTypstProject(projectId)
    )
  }

  async _isTypstProject(projectId) {
    try {
      const project = await this.projectGetter.getProject(projectId, {
        compiler: 1,
        owner_ref: 1,
      })
      return (
        project?.compiler === 'typst' &&
        (await canUseTypst(project.owner_ref))
      )
    } catch (err) {
      logger.warn({ err, projectId }, '[AiAssist] Could not read the compiler')
      return false
    }
  }

  _normalizePath(filePath) {
    return normalizeProjectPath(filePath)
  }

  async _resolveDoc(projectId, targetPath) {
    const normalized = this._normalizePath(targetPath)
    if (!normalized) {
      return null
    }
    if (this.entityHandler.getDocIdByPath) {
      try {
        const docId = await this.entityHandler.getDocIdByPath(
          projectId,
          normalized
        )
        if (docId) {
          const docs = await this._getDocsList(projectId)
          const found = docs.find(d => String(d._id) === String(docId))
          if (found) return found
          return {
            _id: docId,
            path: normalized,
            name: normalized.split('/').pop(),
            lines: [],
          }
        }
      } catch {
        // Fall back to scanning the docs list
      }
    }
    const docs = await this._getDocPaths(projectId)
    const exact = docs.find(d => d.path === normalized)
    if (exact) return exact
    // A partial path matches whole path segments only ("intro.tex" matches
    // "chapters/intro.tex", never "myintro.tex"), and only when exactly one
    // document fits: taking the first of several reads or edits the wrong file.
    const bySegments = docs.filter(d => d.path.endsWith(`/${normalized}`))
    return bySegments.length === 1 ? bySegments[0] : null
  }

  /**
   * Reads a project document's live lines inside an authorized project scope
   * (for checkpoints and compaction excerpts called outside `execute`).
   * Returns null when no matching document exists; throws if access is denied
   * or the live document read fails.
   */
  async readLiveDocument(projectId, userId, targetPath, { runId } = {}) {
    const validUserId = await this._resolveValidUserId(userId)
    if (!validUserId || !projectId) {
      throw new Error('A valid project and user are required to read a document')
    }
    return runInProjectScope({ projectId, userId: validUserId, runId }, async () => {
      await checkProjectRead()
      const doc = await this._resolveDoc(projectId, targetPath)
      if (!doc) return null
      let lines = Array.isArray(doc.lines) ? doc.lines : null
      if (this.docUpdater?.getDocument && doc._id) {
        const fetched = await this.docUpdater.getDocument(projectId, doc._id, -1)
        if (!Array.isArray(fetched?.lines)) throw new Error('Document content unavailable')
        lines = fetched.lines
      }
      if (!lines) throw new Error('Document content unavailable')
      return {
        doc,
        docId: doc._id ? String(doc._id) : null,
        path: doc.path || targetPath,
        lines,
        content: lines.join('\n'),
      }
    })
  }

  /**
   * Works out what an edit_file call would write, without writing it.
   *
   * Returns { result } for a call that cannot apply (the result is what the
   * model should see), or { doc, lines, path, note? } for one that can. The run
   * loop calls this before asking the user to approve, so nobody reviews a diff
   * that could never apply.
   */
  async _planEdit(projectId, args = {}) {
    const plan = await this._draftEdit(projectId, args)
    const error = plan.result ? null : editFault(plan)
    return error ? { result: { status: 'error', error } } : plan
  }

  async _draftEdit(projectId, args) {
    if (args._parseError) {
      return {
        result: {
          status: 'error',
          error:
            'Tool arguments were truncated or invalid JSON. Please perform smaller edits or edit one section at a time.',
        },
      }
    }
    if (!args.path || typeof args.path !== 'string' || !args.path.trim()) {
      return {
        result: {
          status: 'error',
          error: "Parameter 'path' is required for edit_file.",
        },
      }
    }

    const doc = await this._resolveDoc(projectId, args.path)
    let docText = ''
    if (doc) docText = (await this._getLines(projectId, doc)).join('\n')

    const newText = args.newText || ''

    // Line-range mode: startLine..endLine name the block, so replacing or
    // deleting a long block does not require copying it into oldText. Copying
    // hundreds of lines verbatim takes minutes of generation with nothing on
    // the wire (gateways cut the stream) and rarely matches exactly. The run
    // loop re-executes with the resolved oldText, which equals the range text.
    // Some gateways send numeric arguments as strings.
    const from = optionalNumber(args.startLine) ?? NaN
    const until = optionalNumber(args.endLine) ?? NaN
    if (Number.isInteger(from) && Number.isInteger(until)) {
      const docLines = docText.split('\n')
      const to = Math.min(until, docLines.length)
      const rangeText = doc
        ? docLines.slice(Math.max(0, from - 1), to).join('\n')
        : ''
      if (
        args.oldText === undefined ||
        args.oldText === null ||
        args.oldText === '' ||
        args.oldText === rangeText
      ) {
        if (!doc) {
          return {
            result: {
              status: 'error',
              error: `File not found: ${args.path}. Use list_files to see the project's paths.`,
            },
          }
        }
        // startLine one past the last line appends: the range is empty and
        // newText lands after the file's last line.
        if (from < 1 || until < from || from > docLines.length + 1) {
          return {
            result: {
              status: 'error',
              error: `Line range ${args.startLine}-${args.endLine} is outside ${doc.path}, which has ${docLines.length} lines. Use read_file to check the line numbers.`,
            },
          }
        }
        // An empty range or document has no numbered lines to copy from
        const rangeNewText =
          from > docLines.length || docText.trim() === ''
            ? newText
            : cleanLineNumberPrefixes(newText, docText, from, to)
        const inserted = rangeNewText === '' ? [] : rangeNewText.split('\n')
        return {
          doc,
          baseText: docText,
          lines: [
            ...docLines.slice(0, from - 1),
            ...inserted,
            ...docLines.slice(to),
          ],
          path: doc.path,
          oldText: rangeText,
          newText: rangeNewText,
          startLine: from,
          previousLineCount: docLines.length,
        }
      }
    }

    // Whole file replacement: only when oldText matches the full file or file
    // is empty and oldText is empty
    const isDocEmpty = !doc || docText.trim().length === 0
    const isFullFileReplace =
      (typeof args.oldText === 'string' &&
        args.oldText.trim().length > 0 &&
        normalizeLines(args.oldText).trim() ===
          normalizeLines(docText).trim()) ||
      (isDocEmpty && args.oldText === '')

    if (isFullFileReplace && doc) {
      const lineCount = docText.split('\n').length
      // Blank lines around the text that the quote leaves out stay
      const at = isDocEmpty ? 0 : Math.max(0, docText.indexOf(args.oldText))
      const isQuoted = !isDocEmpty && docText.startsWith(args.oldText, at)
      const before = docText.slice(0, at)
      const startLine = before.split('\n').length
      const fullNewText = isDocEmpty
        ? newText
        : cleanLineNumberPrefixes(newText, docText, startLine, lineCount)
      const after = isQuoted ? docText.slice(at + args.oldText.length) : ''
      return {
        doc,
        baseText: docText,
        lines: (before + fullNewText + after).split('\n'),
        path: doc.path,
        oldText: args.oldText,
        newText: fullNewText,
        startLine,
        previousLineCount: lineCount,
      }
    }

    // Append mode: when oldText is explicitly empty string ""
    if (args.oldText === '' && doc) {
      const endLine = endDocumentLine(docText)
      if (endLine) {
        return {
          result: {
            status: 'error',
            error: `Appending to ${doc.path} would put the text after \\end{document} on line ${endLine}, where LaTeX ignores it. Insert it where it belongs instead: give an oldText anchor from the passage it follows, or startLine and endLine for the lines to replace.`,
          },
        }
      }
      const before =
        docText.endsWith('\n') || docText.length === 0 ? docText : docText + '\n'
      const startLine = before.split('\n').length
      const addedText =
        docText.trim() && isProse(doc.path)
          ? cleanLineNumberPrefixes(newText, docText, startLine, startLine)
          : newText
      const appended = before + addedText
      return {
        doc,
        baseText: docText,
        lines: appended.split('\n'),
        path: doc.path,
        oldText: '',
        newText: addedText,
        startLine,
        previousLineCount: docText.split('\n').length,
      }
    }

    if (typeof args.oldText !== 'string') {
      return {
        result: {
          status: 'error',
          error: `Parameter 'oldText' is required to replace text in ${args.path}. Provide the exact snippet from the file to replace, or pass startLine and endLine to replace those lines.`,
        },
      }
    }

    const targetAnchor = args.oldText
    const search = {
      latex: formatOf(doc?.path) === 'latex',
      wholeText: docText,
    }
    let resolvedDoc = doc
    let resolvedDocText = docText
    let searchDocText = resolvedDocText
    let searchLineOffset = 0

    // Constrain the search if startLine is given. Always the live text
    // (`docText`), never `doc.lines`: that is the stored copy, which lags
    // behind unsaved typing, while the match offset is applied to the live
    // text. `from`/`until` come from optionalNumber above, which accepts numbers sent
    // as strings.
    if (Number.isInteger(from) && from >= 1 && doc) {
      const docLines = docText.split('\n')
      const startIdx = from - 1
      const anchorLineCount = targetAnchor.split('\n').length
      const windowRadius = Math.max(2, anchorLineCount + 1)
      const hasEnd = Number.isInteger(until) && until >= from
      const localEndIdx = hasEnd
        ? until
        : Math.min(docLines.length, startIdx + windowRadius)
      const localSearchText = docLines.slice(startIdx, localEndIdx).join('\n')
      const localMatch = locateAnchorInText(localSearchText, targetAnchor, search)

      if (localMatch) {
        searchDocText = localSearchText
        searchLineOffset = startIdx
      } else {
        const endIdx = hasEnd ? until : docLines.length
        searchDocText = docLines.slice(startIdx, endIdx).join('\n')
        searchLineOffset = startIdx
      }
    }

    let targetMatch = doc
      ? locateAnchorInText(searchDocText, targetAnchor, search)
      : null

    // If scoped search didn't match, fall back to searching the full document
    if (!targetMatch && searchDocText !== resolvedDocText && doc) {
      targetMatch = locateAnchorInText(resolvedDocText, targetAnchor, search)
      searchLineOffset = 0
    }

    // Not in the named file: look in the other documents. Only an exact (or
    // line-number-cleaned) match may move the edit to another file; a fuzzy
    // match in a file the model never named is a guess. Candidates come from
    // the snapshot (one flush and one bulk read), and the chosen file is
    // confirmed against its live text before anything is planned on it.
    // Only exact (or cleaned) matches are tried here, and at most
    // MAX_CROSS_FILE_DOCS documents, so a miss costs a bounded scan.
    if (!targetMatch) {
      const snapshot = await this._getSnapshot(projectId)
      let scanned = 0
      for (const other of snapshot.docs) {
        if (doc && String(other._id) === String(doc._id)) continue
        if (scanned >= MAX_CROSS_FILE_DOCS) break
        scanned += 1
        const latex = formatOf(other.path) === 'latex'
        let liveText = (other.lines || []).join('\n')
        if (!locateExactAnchor(liveText, targetAnchor, latex)) continue

        try {
          const fetched = await this.docUpdater.getDocument(
            projectId,
            other._id,
            -1
          )
          if (fetched?.lines) liveText = fetched.lines.join('\n')
        } catch {}
        const liveMatch = locateExactAnchor(liveText, targetAnchor, latex)
        if (!liveMatch) continue

        resolvedDoc = other
        resolvedDocText = liveText
        targetMatch = liveMatch
        searchLineOffset = 0
        break
      }
    }

    if (!targetMatch || !resolvedDoc) {
      if (resolvedDocText) {
        const checkAnchor =
          anchorForms(targetAnchor, search).find(
            form => countOccurrences(resolvedDocText, form) > 0
          ) ?? targetAnchor
        const matches = countOccurrences(resolvedDocText, checkAnchor)
        if (matches > 1) {
          const occurrences = findMatchingLines(resolvedDocText, checkAnchor)
          const contextPreviews =
            occurrences.length > 0
              ? `:\n${formatAmbiguousOccurrences(resolvedDocText, occurrences)}\n\nTo disambiguate, include unique surrounding text in oldText, or pass startLine to target a specific line (e.g. startLine: ${occurrences[0]}).`
              : '. Include more surrounding context lines or use startLine/endLine to disambiguate.'
          return {
            result: {
              status: 'ambiguous',
              matches,
              error: `That text appears ${matches} times in ${resolvedDoc.path} (around line(s) ${occurrences.join(', ')})${contextPreviews}`,
            },
          }
        }
      }
      const hints = resolvedDocText
        ? nearestLines(resolvedDocText, targetAnchor)
        : []
      const candidateLines = resolvedDocText
        ? findMatchingLines(resolvedDocText, targetAnchor)
        : []
      let candidateHint
      if (hints.length > 0) {
        candidateHint = ` The closest lines in ${args.path} right now are:\n${hints
          .map(h => `${h.line}: ${h.text}`)
          .join(
            '\n'
          )}\nCopy the anchor from those exact lines (without line-number prefixes), or call read_file on ${args.path} first.`
      } else if (candidateLines.length > 0) {
        candidateHint = ` (Found similar line around line(s) ${candidateLines.join(', ')}). Use read_file to inspect the file around those lines.`
      } else {
        candidateHint = ` Use read_file to inspect ${args.path} and copy the exact lines to replace.`
      }
      return {
        result: {
          status: 'noMatch',
          error: `Could not find target text in ${args.path}.${candidateHint} To replace or delete whole lines, pass startLine and endLine and omit oldText.`,
        },
      }
    }

    // Perform replacement
    let searchDocOffset = 0
    if (searchLineOffset > 0 && resolvedDocText) {
      const docLines = resolvedDocText.split('\n')
      for (let i = 0; i < searchLineOffset; i++) {
        searchDocOffset += (docLines[i] ? docLines[i].length : 0) + 1
      }
    }

    let baseText = resolvedDocText
    let matchStart
    let matchEnd
    if (
      targetMatch.charStart !== undefined &&
      targetMatch.charEnd !== undefined
    ) {
      matchStart = searchDocOffset + targetMatch.charStart
      matchEnd = searchDocOffset + targetMatch.charEnd
    } else {
      let matchedAnchor = targetMatch.anchor
      matchStart = baseText.indexOf(matchedAnchor, searchDocOffset)
      if (matchStart === -1) matchStart = baseText.indexOf(matchedAnchor)
      if (matchStart === -1) {
        baseText = normalizeLines(baseText)
        matchedAnchor = normalizeLines(matchedAnchor)
        matchStart = baseText.indexOf(matchedAnchor)
      }
      if (matchStart === -1) {
        return {
          result: {
            status: 'noMatch',
            error: `Could not find target text in ${args.path}. Use read_file to inspect ${args.path} and copy the exact lines to replace.`,
          },
        }
      }
      matchEnd = matchStart + matchedAnchor.length
    }
    let fittedText = newText
    if (search.latex) {
      fittedText = fitCommands(
        newText,
        targetAnchor,
        baseText.slice(matchStart, matchEnd)
      )
      if (targetMatch.rowEnd !== undefined) {
        fittedText = fittedText.replace(ROW_END, targetMatch.rowEnd)
      }
    }
    const replacement = fitReplacement(
      baseText,
      matchStart,
      matchEnd,
      targetAnchor,
      fittedText,
      ['exact', 'cleaned'].includes(targetMatch.type)
    )
    // Slice-based splice: String.replace would read $&, $$, $` and $' in
    // the LaTeX replacement text ($$x$$ would become $x$).
    const replaced =
      baseText.slice(0, replacement.start) +
      replacement.newText +
      baseText.slice(matchEnd)
    const startLine = baseText.slice(0, replacement.start).split('\n').length

    const redirected = !doc || resolvedDoc.path !== doc.path
    const note = redirected
      ? `Text was located in '${resolvedDoc.path}' (redirected from '${args.path}').`
      : undefined
    return {
      doc: resolvedDoc,
      baseText: resolvedDocText,
      lines: replaced.split('\n'),
      path: resolvedDoc.path,
      note,
      // How the anchor was found: 'exact' | 'cleaned' | 'fuzzy' | 'whitespace'
      // | 'fuzzy_words'. The run loop asks for approval unless it is exact.
      matchKind: targetMatch.type,
      crossFile: redirected,
      oldText: baseText.slice(replacement.start, matchEnd),
      newText: replacement.newText,
      startLine,
      previousLineCount: resolvedDocText.split('\n').length,
    }
  }

  /**
   * Works out what an edit_file call would show and write, without writing
   * it. `oldText`/`newText` here are the resolved anchor actually matched in
   * the document (after fuzzy/whitespace-tolerant matching), not the model's
   * raw, possibly-imprecise quote — the run loop shows these to the user as
   * the approval diff, so the diff matches what execute() will really apply.
   */
  async checkEdit(args = {}, { projectId, userId } = {}) {
    const traversal = this._traversalError(args)
    if (traversal) return markErrorResult({ status: 'error', error: traversal })
    // Planning reads the project, so it needs the user the edit is for. Without
    // one, access cannot be checked and the edit is refused.
    if (!(await this._resolveValidUserId(userId))) {
      return markErrorResult({
        status: 'error',
        error: 'Project access could not be verified for this edit.',
      })
    }
    return runInProjectScope({ projectId, userId }, async () => {
      const plan = await this._planEdit(projectId, args)
      return this._checkEditResult(projectId, plan)
    })
  }

  /**
   * Refuses a write that adds a LaTeX reference outside the project or a
   * command-execution primitive. Pre-existing text is not judged.
   */
  async _latexEscapeRefusal(projectId, path, before, after) {
    const label =
      introducedLatexEscape(before, after, path) ??
      (await this._inputEscape(projectId, path, before, after))
    if (!label) return null
    logger.warn({ label, path }, '[AiAssist] write refused: LaTeX reference outside the project')
    return { status: 'error', error: LATEX_ESCAPE_MESSAGE }
  }

  /**
   * A Markdown or Python file is judged as such, but LaTeX runs all of it once a
   * document has an \input of it. So its whole text counts when a document
   * names it, whichever of the two is written last.
   */
  async _inputEscape(projectId, path, before, after) {
    if (isPartlyJudged(path)) {
      const label = introducedLatexEscape(before, after)
      if (!label) return null
      const { docs, docTexts } = await this._getSnapshot(projectId)
      const isNamed = docs.some(
        doc =>
          doc.path !== path &&
          (!isPartlyJudged(doc.path) || hasRChunks(doc.path)) &&
          namesFile(docTexts[doc.path] ?? '', path)
      )
      return isNamed ? label : null
    }
    const names = newlyNamedFiles(before, after)
    if (names.length === 0) return null
    const { docs, docTexts } = await this._getSnapshot(projectId)
    for (const doc of docs) {
      if (names.some(name => doc.path.toLowerCase().endsWith(name))) {
        const label = introducedLatexEscape('', docTexts[doc.path] ?? '')
        if (label) return label
      }
    }
    return null
  }

  /**
   * Whether the write changes code that runs when the project compiles: in the
   * file itself, or because a document of the project runs or reads the file.
   */
  async _runsCode(projectId, path, before, after) {
    if (changesRCode(path, before, after)) return true
    const format = formatOf(path)
    const isProgram = format === 'code' || format === 'text'
    // A Markdown file runs as LaTeX, code blocks and all, in a document with an
    // \input of it
    const isInput = isPartlyJudged(path) && changesRCode('', before, after)
    const isChild = changesChildCode(path, before, after)
    const names = isPartlyJudged(path) ? [] : newlyNamedFiles(before, after)
    if (
      before === after ||
      !(isProgram || isInput || isChild || names.length > 0)
    ) {
      return false
    }
    const { docs, docTexts } = await this._getSnapshot(projectId)
    return docs.some(doc => {
      if (doc.path === path) return false
      const text = docTexts[doc.path] ?? ''
      return (
        // The name of a child document can be put together by R
        (isChild &&
          hasRChunks(doc.path) &&
          (/child|knit|render/.test(text) || runsFile(doc.path, text, path))) ||
        (isProgram && runsFile(doc.path, text, path)) ||
        (isInput && namesFile(text, path)) ||
        (names.some(name => doc.path.toLowerCase().endsWith(name)) &&
          changesRCode('', '', text))
      )
    })
  }

  async _checkEditResult(projectId, plan) {
    if (plan.result) return markErrorResult(plan.result)
    const after = plan.lines.join('\n')
    const refusal = await this._latexEscapeRefusal(
      projectId,
      plan.path,
      plan.baseText,
      after
    )
    if (refusal) return markErrorResult(refusal)
    return {
      status: 'ok',
      path: plan.path,
      oldText: plan.oldText,
      newText: plan.newText,
      startLine: plan.startLine,
      // Line-range, full-file and append plans are exact by construction.
      matchKind: plan.matchKind ?? 'exact',
      crossFile: Boolean(plan.crossFile),
      // This code runs at the next compile, so the user approves a change to it
      runsCode: await this._runsCode(
        projectId,
        plan.path,
        plan.baseText,
        after
      ),
      // Passed back to execute() so a write that now lands somewhere else
      // (the file or text moved since review) is refused as 'drifted'.
      reviewAnchor: {
        path: plan.path,
        docId: String(plan.doc._id),
        baseDigest: digestContent(plan.baseText),
        resultDigest: digestContent(after),
        startLine: plan.startLine,
        matchedText: plan.oldText,
      },
    }
  }

  /**
   * Works out the tracked change an add_review call would save. Nobody approves
   * it first, so text that is not found exactly in the named file is refused
   * rather than guessed.
   */
  async _planReview(projectId, args) {
    const plan = await this._planEdit(projectId, args)
    if (plan.result) return plan
    const refuse = error => ({ result: { status: 'error', error } })
    const after = plan.lines.join('\n')
    const latexRefusal = await this._latexEscapeRefusal(
      projectId,
      plan.path,
      plan.baseText,
      after
    )
    if (latexRefusal) return { result: latexRefusal }
    if (plan.crossFile) {
      return refuse(
        `oldText is not in ${args.path}; it is in ${plan.path}. Pass that path if you meant that file.`
      )
    }
    if (plan.matchKind && !['exact', 'cleaned'].includes(plan.matchKind)) {
      return refuse(
        `oldText does not match ${plan.path} exactly. The closest text starts on line ${plan.startLine}: read those lines and copy them, or pass startLine and endLine without oldText.`
      )
    }
    if (isInstructionPath(plan.path)) {
      return refuse(
        `${plan.path} holds the project's instructions for you, so it takes no tracked changes. Use edit_file, which asks the user first.`
      )
    }
    // A tracked change is in the text at once, so the next compile runs it
    if (
      isProgramPath(plan.path) ||
      (await this._runsCode(projectId, plan.path, plan.baseText, after))
    ) {
      return refuse(
        `This change is to code that runs when the project compiles, so ${plan.path} takes no tracked change for it. Use edit_file, which asks the user first.`
      )
    }
    if (after === plan.baseText) {
      return refuse(
        `newText is what ${plan.path} already says, so there is nothing to suggest.`
      )
    }
    return plan
  }

  /** What checkEdit is to edit_file, for add_review. */
  async checkReview(args = {}, { projectId, userId } = {}) {
    return this._preflight(args, { projectId, userId }, async () =>
      this._checkEditResult(projectId, await this._planReview(projectId, args))
    )
  }

  /** What a comment call would act on, for the user to approve before it runs. */
  async checkComment(name, args = {}, { projectId, userId, timeZone } = {}) {
    return this._preflight(args, { projectId, userId }, async () =>
      markErrorResult(
        await previewCommentCall(
          name,
          await this._commentArgs(projectId, args),
          this._collaboratorContext(projectId, { timeZone })
        )
      )
    )
  }

  /** Whether a compile would run the new file, which a document can name already. */
  async checkCreate(args = {}, { projectId, userId } = {}) {
    return this._preflight(args, { projectId, userId }, async () => {
      const path = this._normalizePath(args.path)
      return {
        status: 'ok',
        runsCode:
          Boolean(path) &&
          (await this._runsCode(projectId, path, '', String(args.content ?? ''))),
      }
    })
  }

  /** What a rename, move or deletion would change, for the user to approve. */
  async checkFileChange(name, args = {}, { projectId, userId } = {}) {
    return this._preflight(args, { projectId, userId }, async () =>
      markErrorResult(
        await previewFileChange(this, name, { projectId, userId }, args)
      )
    )
  }

  async _preflight(args, { projectId, userId }, check) {
    const traversal = this._traversalError(args)
    if (traversal) return markErrorResult({ status: 'error', error: traversal })
    if (!(await this._resolveValidUserId(userId))) {
      return markErrorResult({
        status: 'error',
        error: 'Project access could not be verified for this call.',
      })
    }
    return runInProjectScope({ projectId, userId }, check)
  }

  /** The quoted text without the line numbers read_file puts before it. */
  async _commentArgs(projectId, args) {
    if (typeof args.oldText !== 'string') return args
    const doc = await this._resolveDoc(projectId, args.path)
    if (!doc) return args
    const docText = (await this._getLines(projectId, doc)).join('\n')
    if (docText.includes(args.oldText)) return args
    return { ...args, oldText: unnumberAnchor(docText, args.oldText) }
  }

  _collaboratorContext(projectId, { timeZone, signal, onCommit } = {}) {
    return {
      collaborator: this.collaborator,
      history: this.history,
      timeZone: timeZone || 'UTC',
      signal,
      commit: () => commitPoint(signal, onCommit),
      resolvePath: async path =>
        (await this._resolveDoc(projectId, path))?.path ?? null,
      isFile: async path =>
        [
          ...(await this._getDocPaths(projectId)),
          ...(await this._getFilesList(projectId)),
        ].some(file => file.path === path),
    }
  }

  /**
   * Writes a planned change with `write(version)`, unless the document is no
   * longer the one it was planned (or reviewed) on.
   */
  async _applyPlan(projectId, plan, { reviewAnchor, signal, onCommit, status }, write) {
    // The edit was reviewed against another target: write nothing.
    if (
      reviewAnchor &&
      (reviewAnchor.path !== plan.path ||
        reviewAnchor.docId !== String(plan.doc._id) ||
        reviewAnchor.baseDigest !== digestContent(plan.baseText) ||
        reviewAnchor.resultDigest !== digestContent(plan.lines.join('\n')) ||
        reviewAnchor.startLine !== plan.startLine ||
        reviewAnchor.matchedText !== plan.oldText)
    ) {
      return DRIFTED_EDIT_RESULT
    }
    // Read before the live version, which can only be newer after that
    const stored = await this._storedVersions(projectId)
    if (!stored) return UNKNOWN_STORAGE_RESULT
    // Compare text and pass the corresponding version to the updater,
    // which checks it under the same lock used to apply the edit.
    const fresh = await this.docUpdater.getDocument(projectId, plan.doc._id, -1)
    if (
      !Array.isArray(fresh?.lines) ||
      !Number.isSafeInteger(fresh.version) ||
      fresh.version < 0 ||
      fresh.lines.join('\n') !== plan.baseText
    ) {
      return DRIFTED_EDIT_RESULT
    }
    const outdated = outdatedRefusal(stored, {
      docId: plan.doc._id,
      path: plan.path,
      version: fresh.version,
    })
    if (outdated) return outdated
    commitPoint(signal, onCommit)
    let result
    try {
      result = await write(fresh.version)
    } catch (err) {
      this.invalidateSnapshot(projectId)
      if (!(await this._isWritten(projectId, plan))) throw err
      logger.warn({ err, projectId, path: plan.path }, '[AiAssist] edit made but not saved')
      throw new Error(
        `The change is in ${plan.path}, but the server could not save it to storage. Do not make it again. Stop changing this file, and tell the user that the last change is not saved yet.`
      )
    }
    if (result?.versionConflict) return DRIFTED_EDIT_RESULT
    this.invalidateSnapshot(projectId)
    const newLines = plan.newText ? plan.newText.split('\n').length : 1
    this._rememberEdit(
      projectId,
      plan.path,
      plan.startLine,
      plan.startLine + newLines - 1
    )
    return {
      status,
      path: plan.path,
      newText: plan.newText,
      oldText: plan.oldText,
      ...describeAppliedEdit(plan),
      ...(plan.note ? { note: plan.note } : {}),
      ...(result?.isTracked ? { isTracked: true } : {}),
    }
  }

  /** The stored version of each document, or null when it cannot be read. */
  async _storedVersions(projectId) {
    if (!this.docUpdater.getStoredVersions) return new Map()
    try {
      return await this.docUpdater.getStoredVersions(projectId)
    } catch (err) {
      if (err.code === 'accessRevoked') throw err
      logger.warn({ err, projectId }, '[AiAssist] stored versions not read')
      return null
    }
  }

  /**
   * Whether the live text is what the plan would make. The updater changes the
   * live text before it saves it, so a write that failed can be there.
   */
  async _isWritten(projectId, plan) {
    const text = plan.lines.join('\n')
    if (text === plan.baseText) return false
    try {
      const live = await this.docUpdater.getDocument(projectId, plan.doc._id, -1)
      return live?.lines?.join('\n') === text
    } catch {
      return false
    }
  }

  _traversalError(args) {
    for (const candidate of [args?.path, args?.newPath, args?.rootDocPath]) {
      if (candidate && typeof candidate === 'string') {
        if (this._normalizePath(candidate) === null) {
          return 'Path traversal forbidden: file path cannot reference parent directories.'
        }
      }
    }
    return null
  }

  /**
   * Records a compile as the project's last one and phrases it for the model,
   * whether the editor or the server ran it.
   */
  async _compileToolResult(projectId, outcome, clean) {
    const errors = Array.isArray(outcome.errors) ? outcome.errors : []
    const warnings = Array.isArray(outcome.warnings) ? outcome.warnings : []
    const build = compiledBuild(outcome)
    const pdfProduced = build.buildId !== null

    // What the build was made from, so a later view can tell whether the
    // project has changed since (BuildFingerprint.mjs).
    const fingerprint = pdfProduced
      ? await this._projectFingerprint(projectId).catch(() => null)
      : null
    const status = withErrorsStatus(
      outcome.status || 'failure',
      errors.length,
      pdfProduced
    )
    const previous = this.lastCompileResult.get(String(projectId))
    const previousErrors = previous?.errors || []
    // The build before this one, kept for diff_compiled_pdf
    const previousBuild = previous?.buildId
      ? {
          previousBuildId: previous.buildId,
          previousClsiServerId: previous.clsiServerId ?? null,
        }
      : {}

    this._rememberCompile(projectId, {
      status,
      errors,
      warnings,
      ...build,
      ...(build.buildId ? previousBuild : {}),
      at: Date.now(),
      ...(fingerprint ? { fingerprint } : {}),
    })

    const delta = computeErrorDelta(errors, previousErrors)
    const primaryError = errors.length > 0 ? errors[0] : null
    const cascadingErrorsCount = Math.max(0, errors.length - 1)

    let message
    if (status === 'skipped') {
      message =
        'No compile ran: another build was still in progress and did not finish in time. Try again.'
    } else if (status === 'still-building') {
      message =
        'Stopped waiting for the build. It may still be running; the result is not yet known. Check the editor later rather than starting another build or clearing the cache.'
    } else if (status === 'timedout') {
      message = 'The compiler reported a timeout. The build was not verified.'
    } else if (status === 'no-output') {
      message =
        'The compile produced no parsable output. Call compile_project with clean set to true to clear the cached build and rebuild from scratch.'
    } else if (errors.length === 0 && status !== 'success') {
      message = `The build ended as "${status}" with no errors in the log. Nothing was verified.`
    } else if (errors.length === 0) {
      message =
        warnings.length > 0
          ? `The project compiled with 0 errors and ${warnings.length} warning(s).`
          : 'The project compiled without errors.'
    } else if (status === 'success_with_errors') {
      message = `The project has ${errors.length} error(s), but a PDF was still written, so the pages can be viewed: parts after an error may be missing or misplaced. Fix the errors first, then compile again.`
    } else if (previous && delta.regressed) {
      message = `WARNING: Compilation worsened. Error count changed by ${delta.countDelta >= 0 ? `+${delta.countDelta}` : delta.countDelta} (${delta.newErrorsCount} new error(s) introduced, ${delta.resolvedErrorsCount} resolved). Recent edits likely introduced a syntax error. Focus on fixing the primary error first.`
    } else if (previous && delta.resolvedErrorsCount > 0) {
      message = `The project compiled with ${errors.length} error(s) (${delta.resolvedErrorsCount} error(s) resolved).`
    } else {
      message = `The project compiled with ${errors.length} error(s) and ${warnings.length} warning(s).`
    }

    const maxReported = 20
    return {
      status,
      clean,
      pdfProduced,
      buildId: build.buildId,
      errorCount: errors.length,
      warningCount: warnings.length,
      errorDelta: previous ? delta.countDelta : 0,
      newErrorsCount: previous ? delta.newErrorsCount : errors.length,
      resolvedErrorsCount: previous ? delta.resolvedErrorsCount : 0,
      regressed: previous ? delta.regressed : false,
      primaryError,
      cascadingErrorsCount,
      errors: errors.slice(0, maxReported),
      warnings: warnings.slice(0, maxReported),
      message,
      ...(build.buildId && errors.length === 0
        ? { visualCheck: this._visualCheckHint(projectId) }
        : {}),
    }
  }

  /**
   * What a clean build still leaves unchecked, and the call that checks it.
   * The log cannot see an overflowing table or overlapping arrows; the page
   * can, and naming the page of the last edit saves the model a lookup.
   */
  _visualCheckHint(projectId) {
    const edit = this._lastEdits.get(String(projectId))
    const check =
      'A PDF was built, but 0 errors does not mean it looks right. If your edits change what a page shows (tables, figures, drawings, math, page breaks), look before you reply: '
    if (!edit) {
      return `${check}view_compiled_pdf_page with page, or with path and line, for the page your change affects; view_compiled_pdf_overview with fromPage 1 for the layout across pages.`
    }
    return `${check}view_compiled_pdf_page with path "${edit.path}", line ${edit.line}, endLine ${edit.endLine} zooms on your last edit; view_compiled_pdf_overview shows how the pages break and where floats landed.`
  }

  /**
   * The checks the three PDF tools share, run before `run` looks at the
   * build. The last compile must have written a PDF, and the result says when
   * the project has changed since that build (stale) and when the model
   * cannot take the image (imageOmitted). A tool with no image passes no
   * `withImage`, and then gets neither flag from it. `run` gets the build's
   * ids and the last edit, and returns the tool's own fields.
   */
  async _withCompiledPdf(projectId, userId, { withImage }, run) {
    const key = String(projectId)
    const compile = this.lastCompileResult.get(key)
    if (!compile) {
      return {
        error:
          'No compile has run in this chat yet. Call compile_project, then look at the PDF.',
      }
    }
    if (!compile.buildId) {
      return {
        error: `The last compile produced no PDF (status "${compile.status}", ${compile.errors.length} error(s)). Fix the errors, call compile_project, then look at the PDF.`,
      }
    }

    const edit = this._lastEdits.get(key)
    let rootDocPath = null
    let buildStale = null
    try {
      const current = await this._projectFingerprint(projectId)
      rootDocPath = current.rootDocPath
      buildStale = diffFingerprints(compile.fingerprint, current)
    } catch {
      // log paths then resolve from the project root; without a fingerprint
      // the build is taken as current
    }
    const build = {
      projectId,
      userId,
      buildId: compile.buildId,
      clsiServerId: compile.clsiServerId,
      rootDocPath,
    }

    let result
    try {
      result = await run(build, edit)
    } catch (err) {
      if (err instanceof PdfPageError) {
        return { error: err.message, ...(err.details || {}) }
      }
      throw err
    }

    return {
      status: 'ok',
      ...result,
      // Edited since the build: the picture predates those edits.
      ...(edit && compile.at && edit.at > compile.at ? { stale: true } : {}),
      ...(buildStale ? { buildStale } : {}),
      ...(withImage === false ? { imageOmitted: true } : {}),
    }
  }

  /**
   * One page of the last compile's PDF, for the model to look at: the page
   * asked for, the page a source line is typeset on, or else the page of the
   * last edit. The image travels in the result and the run loop moves it onto
   * the provider message, so it is never stored with the transcript.
   */
  async _viewCompiledPdfPage(
    projectId,
    userId,
    args,
    { withImage, imageProvider = null }
  ) {
    const target = parsePdfPageArgs(args)
    if (target.error) return { error: target.error }

    return this._withCompiledPdf(projectId, userId, { withImage }, async (pdf, edit) => {
      let chosenBy = 'default'
      let where = { page: 1 }
      if (target.block !== null) {
        // A label from the margin: zoom on the source lines it typesets
        const block = resolveBlock({
          projectId: String(projectId),
          buildId: pdf.buildId,
          page: target.page,
          blockId: target.block,
        })
        if (!block) {
          throw new PdfPageError(
            'block_not_found',
            `No block ${target.block} on page ${target.page} of this build. View that page with its labels first, then use the label on it.`
          )
        }
        chosenBy = 'block'
        where = {
          path: block.path,
          line: block.line,
          endLine: block.endLine ?? block.line,
        }
      } else if (target.page !== null) {
        chosenBy = 'page'
        where = { page: target.page }
      } else if (target.path) {
        chosenBy = 'line'
        where = {
          path: target.path,
          line: target.line,
          ...(target.endLine !== null ? { endLine: target.endLine } : {}),
        }
      } else if (edit) {
        chosenBy = 'lastEdit'
        where = { path: edit.path, line: edit.line }
      }

      // region only when the model gave one: with endLine, the inspector
      // zooms on that block unless a region says otherwise.
      // Text pages go grayscale and small enough for the provider's own limit;
      // a figure or colour in the source keeps colour (AiAssistImagePolicy).
      const color = await this._pageNeedsColor(projectId, edit, where)
      const imageChoice = imagePolicyFor({
        type: imageProvider?.provider,
        model: imageProvider?.model,
        color,
      })
      const inspect = at =>
        this.pdfPageInspector.inspect({
          ...pdf,
          ...(target.region ? { region: target.region } : {}),
          withImage,
          ...inspectOptionsFor(imageChoice),
          ...(target.labels ? { labels: true } : {}),
          defects: true,
          ...at,
        })

      let inspected
      let note
      try {
        inspected = await inspect(where)
      } catch (err) {
        // A call without arguments should not fail because the last edit was
        // in the preamble, which typesets nothing: show the first page.
        if (
          chosenBy !== 'lastEdit' ||
          err?.code !== PDF_PAGE_ERRORS.LINE_NOT_IN_PDF
        ) {
          throw err
        }
        note = `Your last edit (${edit.path} line ${edit.line}) is not typeset on any page, so page 1 is shown.`
        chosenBy = 'default'
        inspected = await inspect({ page: 1 })
      }

      return {
        chosenBy,
        ...inspected,
        ...(note ? { note } : {}),
      }
    })
  }

  /**
   * Whether the source a page view shows is a figure, TikZ or coloured text:
   * the lines of a zoom, or else the start of the block the page is at.
   */
  async _pageNeedsColor(projectId, edit, where) {
    const path = where.path ?? edit?.path ?? null
    const line = where.line ?? edit?.line ?? null
    if (!path || !line) return false
    let docText = null
    try {
      docText = (await this._getSnapshot(projectId)).docTexts?.[path]
    } catch {
      return false
    }
    if (typeof docText !== 'string') return false
    const lines = docText.split('\n')
    const end = Math.max(line, where.endLine ?? line)
    return wantsColor(lines.slice(line - 1, end).join('\n'))
  }

  /** The source of one labelled block on a page the model has viewed. */
  async _resolvePdfBlock(projectId, args) {
    const blockId = typeof args.block === 'string' ? args.block.trim() : ''
    if (!/^B\d+$/i.test(blockId)) {
      return { error: 'block must be a label from the PDF view, such as "B3".' }
    }
    const page = optionalNumber(args.page)
    if (!isWholeNumberFrom(page, 1)) {
      return {
        error:
          'page must be the page the block label was shown on, a whole number from 1.',
      }
    }
    const compile = this.lastCompileResult.get(String(projectId))
    if (!compile?.buildId) {
      return {
        error: 'There is no compiled PDF to resolve a block in. Call compile_project first.',
      }
    }
    const where = resolveBlock({
      projectId: String(projectId),
      buildId: compile.buildId,
      page,
      blockId,
    })
    if (!where) {
      return {
        error: `No block ${blockId.toUpperCase()} on page ${page} of this build. View that page first, so its labels exist.`,
      }
    }
    return {
      status: 'ok',
      block: blockId.toUpperCase(),
      page,
      ...where,
    }
  }

  /**
   * What changed between the build before the last compile and the last
   * compile, page by page. The annotated after-picture goes to the model; the
   * highlights go on the result for the viewer to draw (PDF points).
   */
  async _diffCompiledPdf(projectId, userId, args) {
    const compile = this.lastCompileResult.get(String(projectId))
    if (!compile?.buildId) {
      return {
        error: 'There is no compiled PDF to compare. Call compile_project first.',
      }
    }
    if (!compile.previousBuildId) {
      return {
        error:
          'There is no earlier build to compare with yet. Make the change, compile, then compare.',
      }
    }
    const pages = Array.isArray(args.pages)
      ? args.pages
          .map(Number)
          .filter(page => Number.isInteger(page) && page >= 1)
          .slice(0, 20)
      : []
    let outcome
    try {
      outcome = await this.pdfVisualDiff.diff({
        projectId,
        userId,
        beforeBuildId: compile.previousBuildId,
        afterBuildId: compile.buildId,
        clsiServerId: compile.clsiServerId ?? undefined,
        beforeClsiServerId: compile.previousClsiServerId ?? undefined,
        ...(pages.length > 0 ? { pages } : {}),
      })
    } catch (err) {
      return { error: err.message || 'The two builds could not be compared.' }
    }
    if (!outcome?.ok) {
      return {
        error: outcome?.message || 'The two builds could not be compared.',
      }
    }
    const { image, ...rest } = outcome
    return {
      status: 'ok',
      ...rest,
      ...(image
        ? {
            image: {
              mediaType: image.mimeType,
              data: image.data,
              width: image.width,
              height: image.height,
              pages: image.pages,
            },
          }
        : {}),
    }
  }

  /**
   * The typographic style the compiled PDF actually produced, extracted from
   * output.pdf and output.log, and optionally compared against another build.
   */
  async _inspectCompiledStyle(projectId, userId, args) {
    const compile = this.lastCompileResult.get(String(projectId))
    if (!compile?.buildId) {
      return {
        error:
          'There is no compiled PDF to inspect style for. Call compile_project first.',
      }
    }
    // The model names an earlier build: its ids are used in a compile-service
    // path and cookie, so they must have the shape the compiler issues
    if (
      (args?.againstBuildId !== undefined &&
        !(typeof args.againstBuildId === 'string' && BUILD_ID_RE.test(args.againstBuildId))) ||
      (args?.againstClsiServerId !== undefined &&
        !(typeof args.againstClsiServerId === 'string' && CLSI_SERVER_ID_RE.test(args.againstClsiServerId)))
    ) {
      return { error: 'againstBuildId must be a build id from an earlier compile of this project.' }
    }

    let preambleText = ''
    let documentClass = null
    let typst = false
    try {
      const snapshot = await this._getSnapshot(projectId)
      typst = /\.typ$/i.test(snapshot.rootPath ?? '')
      const index = await this._getIndex(projectId)
      documentClass = index.outline?.documentClass ?? null
      if (snapshot.rootPath && snapshot.docTexts?.[snapshot.rootPath]) {
        const rootContent = snapshot.docTexts[snapshot.rootPath]
        const beginDocIdx = rootContent.indexOf('\\begin{document}')
        preambleText =
          beginDocIdx !== -1 ? rootContent.slice(0, beginDocIdx) : rootContent
      }
    } catch {
      // Best-effort extraction of preamble and documentClass
    }

    try {
      const inspect = this.pdfStyleInspector.inspect
      const outcome = await inspect({
        projectId,
        userId,
        buildId: compile.buildId,
        clsiServerId: compile.clsiServerId ?? undefined,
        preambleText,
        documentClass,
        ...(args?.againstBuildId
          ? {
              against: {
                buildId: args.againstBuildId,
                clsiServerId: args.againstClsiServerId ?? compile.clsiServerId,
              },
            }
          : {}),
      })
      return {
        status: 'ok',
        ...(typst ? { typst: true } : {}),
        ...outcome,
      }
    } catch (err) {
      return {
        error: err.message || 'Could not inspect compiled style.',
      }
    }
  }

  /**
   * Keeps the PDF of a finished build for a later diff_compiled_pdf. Runs in
   * the background; a failure only means the diff is unavailable for that
   * build.
   */
  _rememberBuildForDiff(projectId, userId, buildId, clsiServerId) {
    if (!buildId) return
    this.pdfVisualDiff.remember({
      projectId,
      userId,
      buildId,
      clsiServerId: clsiServerId ?? undefined,
    }).catch(() => {})
  }

  async _viewCompiledPdfOverview(projectId, userId, args, { withImage }) {
    const range = parsePdfPageRange(args)
    if (range.error) return { error: range.error }

    return this._withCompiledPdf(projectId, userId, { withImage }, async pdf =>
      this.pdfPageInspector.overview({
        ...pdf,
        fromPage: range.fromPage ?? 1,
        ...(range.toPage !== null ? { toPage: range.toPage } : {}),
        withImage,
      })
    )
  }

  async _searchCompiledPdf(projectId, userId, args) {
    // A bare number is a fine query ("2024"), so it is taken as its text.
    const raw =
      typeof args.query === 'number' && Number.isFinite(args.query)
        ? String(args.query)
        : args.query
    const query = typeof raw === 'string' ? raw.trim() : ''
    if (!query || query.length > MAX_PDF_QUERY_CHARS) {
      return {
        error: `query must be the text to find in the PDF, from 1 to ${MAX_PDF_QUERY_CHARS} characters. It is plain text, not a regular expression.`,
      }
    }
    const range = parsePdfPageRange(args)
    if (range.error) return { error: range.error }

    return this._withCompiledPdf(projectId, userId, {}, async pdf =>
      this.pdfPageInspector.search({
        ...pdf,
        query,
        ...(range.fromPage !== null ? { fromPage: range.fromPage } : {}),
        ...(range.toPage !== null ? { toPage: range.toPage } : {}),
      })
    )
  }

  /**
   * Points the user's viewer at a place: a source range, found through SyncTeX
   * in the last build, or boxes the model gives. The viewer draws the boxes
   * from the result's `highlights`, so the change is only on screen.
   */
  async _highlightInPdf(projectId, userId, args) {
    // A null boxes is no boxes: the model sent a source range
    if (args.boxes !== undefined && args.boxes !== null) {
      const boxes = parsePdfBoxes(args.boxes)
      if (!boxes) {
        return {
          error:
            'boxes must be a non-empty list of {page, h, v, width, height}.',
        }
      }
      return highlightResult(boxes)
    }
    const target = parsePdfSourceRange(args)
    if (target.error) return { error: target.error }

    return this._withCompiledPdf(projectId, userId, {}, async pdf => {
      const boxes = await this.pdfPageInspector.highlight({
        ...pdf,
        path: target.path,
        line: target.line,
        endLine: target.endLine,
      })
      return highlightResult(boxes)
    })
  }

  /**
   * Runs one tool call. Options: projectId, userId (the signed-in user; every
   * project access is checked for them), callId, compileInEditor, images,
   * imageProvider, `signal` (an AbortSignal: stops a long scan or compile
   * wait early), `reviewAnchor` (from checkEdit: an edit_file whose target
   * moved since review is refused as 'drifted'), `beforeChange` (saves what a
   * rename, move or deletion is about to change), and `timeZone` (the user's,
   * for the times of comments, tracked changes and history).
   */
  async execute(name, args = {}, options = {}) {
    const userId = await this._resolveValidUserId(options.userId)
    if (!userId) {
      return markErrorResult({
        error:
          'A valid authenticated user context is required to execute tools.',
      })
    }
    try {
      const result = await runInProjectScope(
        { projectId: options.projectId, userId },
        async () => {
          await checkProjectRead()
          return this._executeTool(name, args, { ...options, userId })
        }
      )
      return markErrorResult(result)
    } catch (err) {
      if (err?.code === 'accessRevoked') {
        return markErrorResult({
          error: 'You no longer have access to this project.',
        })
      }
      throw err
    }
  }

  async _executeTool(
    name,
    args = {},
    {
      projectId,
      userId: rawUserId,
      callId,
      compileInEditor,
      images = true,
      imageProvider = null,
      signal,
      onCommit,
      reviewAnchor = null,
      beforeChange,
      timeZone,
    }
  ) {
    const userId = await this._resolveValidUserId(rawUserId)

    // Path sanitization for file operations
    const traversal = this._traversalError(args)
    if (traversal) return { error: traversal }

    switch (name) {
      case 'read_file': {
        const doc = await this._resolveDoc(projectId, args.path)
        if (!doc) {
          const wanted = this._normalizePath(args.path) || ''
          const files = await this._getFilesList(projectId).catch(() => [])
          if (files.some(file => file.path === wanted)) {
            return {
              error: `${wanted} is a binary file and cannot be read as text.`,
            }
          }
          const baseName = wanted.split('/').pop()
          const candidates = (
            await this._getDocPaths(projectId).catch(() => [])
          )
            .map(d => d.path)
            .filter(
              path => path !== wanted && path.split('/').pop() === baseName
            )
          if (candidates.length > 1) {
            return {
              error: `File not found: ${args.path}. Did you mean ${candidates.join(' or ')}?`,
            }
          }
          return { error: `File not found: ${args.path}` }
        }
        // The live document, not the snapshot: the user may be typing.
        const lines = await this._getLines(projectId, doc)
        const totalLines = lines.length
        const hasRange = Number(args.from) > 0 || Number(args.to) > 0
        const windowSize = hasRange ? MAX_READ_LINES : DEFAULT_READ_LINES
        const start = Math.max(
          1,
          Math.min(Number(args.from) || 1, totalLines || 1)
        )
        if (
          Number(args.to) > 0 &&
          Number(args.from) > 0 &&
          Number(args.to) < Number(args.from)
        ) {
          return {
            error: `Invalid line range: 'to' (${args.to}) must be greater than or equal to 'from' (${args.from}).`,
          }
        }
        const requestedEnd = Math.min(Number(args.to) || totalLines, totalLines)
        const capped = lines.slice(start - 1, requestedEnd).slice(0, windowSize)
        const end = capped.length > 0 ? start + capped.length - 1 : start - 1
        const nextRange =
          end < totalLines
            ? { from: end + 1, to: Math.min(end + windowSize, totalLines) }
            : undefined
        return {
          path: doc.path || args.path,
          from: start,
          to: end,
          totalLines,
          content: capped.map((line, i) => `${start + i}: ${line}`).join('\n'),
          truncated: Boolean(nextRange),
          ...(nextRange ? { nextRange } : {}),
        }
      }

      case 'search_text':
      case 'search_project': {
        if (typeof args.query !== 'string' || args.query === '') {
          return { error: "Parameter 'query' is required for search_text." }
        }
        const snapshot = await this._getSnapshot(projectId)
        const pattern =
          typeof args.glob === 'string' && args.glob
            ? args.glob
            : typeof args.path === 'string' && args.path
              ? args.path
              : null
        const docs = pattern
          ? snapshot.docs.filter(doc => matchesGlob(doc.path, pattern))
          : snapshot.docs
        const contextLines = Number.isFinite(Number(args.contextLines))
          ? Math.min(
              MAX_SEARCH_CONTEXT_LINES,
              Math.max(0, Math.floor(Number(args.contextLines)))
            )
          : 1

        let found
        if (args.regexp) {
          try {
            found = await regexSearch({
              query: args.query,
              caseSensitive: Boolean(args.caseSensitive),
              docs,
              limit: MAX_SEARCH_HITS,
              signal,
            })
          } catch (err) {
            if (err.code === 'regexTimeout') return { error: err.message }
            if (err.code === 'aborted') throw err
            // A SyntaxError message already reads "Invalid regular expression: /(/i: …".
            return {
              error:
                err instanceof SyntaxError
                  ? err.message
                  : `Invalid regular expression: ${err.message}`,
            }
          }
        } else {
          const needle = args.caseSensitive
            ? args.query
            : args.query.toLowerCase()
          const hits = []
          let total = 0
          for (const doc of docs) {
            if (signal?.aborted) throw abortSignalError()
            const lines = doc.lines || []
            for (let i = 0; i < lines.length; i++) {
              const haystack = args.caseSensitive
                ? lines[i]
                : lines[i].toLowerCase()
              if (haystack.includes(needle)) {
                total++
                if (hits.length < MAX_SEARCH_HITS)
                  hits.push({ path: doc.path, line: i + 1 })
              }
            }
          }
          found = { hits, total, skippedDocs: 0 }
        }

        const byPath = new Map(docs.map(doc => [doc.path, doc.lines || []]))
        return {
          hits: found.hits.map(({ path, line }) => {
            const lines = byPath.get(path) || []
            return {
              path,
              line,
              text: truncateSearchLine(
                lines[line - 1] ?? '',
                MAX_SEARCH_HIT_CHARS
              ),
              ...(contextLines > 0
                ? {
                    before: lines
                      .slice(Math.max(0, line - 1 - contextLines), line - 1)
                      .map(text =>
                        truncateSearchLine(text, MAX_SEARCH_CONTEXT_CHARS)
                      ),
                    after: lines
                      .slice(line, line + contextLines)
                      .map(text =>
                        truncateSearchLine(text, MAX_SEARCH_CONTEXT_CHARS)
                      ),
                  }
                : {}),
            }
          }),
          total: found.total,
          truncated: found.total > found.hits.length,
          ...(found.skippedDocs
            ? {
                note: `${found.skippedDocs} file(s) were not searched: the project is too large to search in one pass. Narrow the search with glob.`,
              }
            : {}),
        }
      }

      case 'list_files':
      case 'project_map': {
        const snapshot = await this._getSnapshot(projectId)
        const collator = new Intl.Collator()
        const all = [
          ...snapshot.docs.map(doc => ({
            path: doc.path,
            type: 'doc',
            lines: (doc.lines || []).length,
          })),
          ...snapshot.files.map(file => ({ path: file.path, type: 'binary' })),
        ].sort((a, b) => collator.compare(a.path, b.path))
        const listed =
          typeof args.glob === 'string' && args.glob
            ? all.filter(file => matchesGlob(file.path, args.glob))
            : all
        const shown = listed.slice(0, MAX_FILE_ROWS)
        return {
          files: shown,
          total: listed.length,
          truncated: listed.length > shown.length,
        }
      }

      case 'edit_file': {
        const plan = await this._planEdit(projectId, args)
        if (plan.result) return plan.result
        const latexRefusal = await this._latexEscapeRefusal(
          projectId,
          plan.path,
          plan.baseText,
          plan.lines.join('\n')
        )
        if (latexRefusal) return latexRefusal
        return this._applyPlan(
          projectId,
          plan,
          { reviewAnchor, signal, onCommit, status: 'applied' },
          version =>
            this.docUpdater.setDocument(
              projectId,
              plan.doc._id,
              userId,
              plan.lines,
              'ai-assist',
              version
            )
        )
      }

      case 'add_review': {
        const plan = await this._planReview(projectId, args)
        if (plan.result) return plan.result
        try {
          return await this._applyPlan(
            projectId,
            plan,
            { reviewAnchor, signal, onCommit, status: 'suggested' },
            version =>
              this.collaborator.addReview({
                path: plan.path,
                docId: String(plan.doc._id),
                lines: plan.lines,
                version,
              })
          )
        } catch (err) {
          return collaboratorFailure(err)
        }
      }

      case 'list_comments':
      case 'add_comment':
      case 'reply_comment':
      case 'resolve_comment':
      case 'list_reviews':
      case 'list_history':
      case 'get_history_diff':
        return runCollaboratorTool(
          name,
          await this._commentArgs(projectId, args),
          this._collaboratorContext(projectId, { timeZone, signal, onCommit })
        )

      case 'create_file': {
        const lines = (args.content || '').split('\n')
        const normalizedPath = this._normalizePath(args.path)
        if (!normalizedPath) {
          return {
            status: 'error',
            error:
              normalizedPath === null
                ? 'Path traversal forbidden: file path cannot reference parent directories.'
                : "Parameter 'path' is required for create_file.",
          }
        }
        // A new file is all new text: the same refusal as an edit.
        const latexRefusal = await this._latexEscapeRefusal(
          projectId,
          normalizedPath,
          '',
          args.content || ''
        )
        if (latexRefusal) return latexRefusal
        // Creating never replaces: an upsert would silently wipe a document,
        // and a doc over a binary ref would change the file's type. Exact
        // paths only, read fresh (not the cached snapshot).
        const [existingDocs, existingFiles] = await Promise.all([
          this._getDocPaths(projectId),
          this._getFilesList(projectId),
        ])
        if (existingDocs.some(d => d.path === normalizedPath)) {
          return {
            status: 'error',
            error: `${normalizedPath} already exists. Use edit_file to change it, or create_file with a different name.`,
          }
        }
        if (existingFiles.some(f => f.path === normalizedPath)) {
          return {
            status: 'error',
            error: `${normalizedPath} already exists as a binary file, and create_file cannot replace it. Use a different name.`,
          }
        }
        const created = docId => {
          this._rememberEdit(projectId, normalizedPath, 1, lines.length)
          return {
            status: 'applied',
            path: normalizedPath,
            docId,
            newText: args.content,
            startLine: 1,
            endLine: lines.length,
          }
        }

        if (this.editorController?.promises?.upsertDocWithPath) {
          commitPoint(signal, onCommit)
          let result
          try {
            result = await this.editorController.promises.upsertDocWithPath(
              projectId,
              normalizedPath,
              lines,
              'ai-assist-create',
              userId
            )
          } catch (error) {
            if (error.code === 'AI_CREATE_EXISTS') {
              return {
                status: 'error',
                error: `${normalizedPath} already exists. Use a different name.`,
              }
            }
            throw error
          }
          this.invalidateSnapshot(projectId)
          return created(result?.doc?._id)
        }

        if (normalizedPath.includes('/')) {
          return {
            status: 'error',
            error: `Cannot create nested file '${normalizedPath}' without folder support.`,
          }
        }
        const rootFolderId =
          (await this._getRootFolderId(projectId)) || 'root-folder'
        commitPoint(signal, onCommit)
        return new Promise((resolve, reject) => {
          this.editorController.addDoc(
            projectId,
            rootFolderId,
            normalizedPath,
            lines,
            'ai-assist',
            userId,
            (err, newDoc) => {
              if (err) return reject(err)
              this.invalidateSnapshot(projectId)
              resolve(created(newDoc?._id))
            }
          )
        })
      }

      case 'rename_symbol':
      case 'move_file':
      case 'delete_file':
        return runFileChange(this, name, { projectId, userId }, args, {
          reviewAnchor,
          beforeChange,
          commit: () => commitPoint(signal, onCommit),
        })

      case 'search_library':
        return searchLibrary(this, projectId, args)

      case 'compile_project': {
        const clean = wantsCleanCompile(args)

        // With the project open in the editor, the editor compiles: it waits for
        // a build the user or auto-compile already started, shows progress in
        // the PDF pane, and never races a second CLSI compile for the same
        // project ("another compile is in progress"). Its outcome is null when
        // no editor is watching the run, and only then does the server compile.
        const editorOutcome = compileInEditor
          ? await compileInEditor({ id: callId, clean })
          : null
        if (editorOutcome) {
          const editorBuild = compiledBuild(editorOutcome)
          this._rememberBuildForDiff(
            projectId,
            userId,
            editorBuild.buildId,
            editorBuild.clsiServerId
          )
          return await this._compileToolResult(projectId, editorOutcome, clean)
        }

        if (clean && this.compileManager?.deleteAuxFiles) {
          // Clears the CLSI build directory, the clsi-cache entry, the
          // doc-updater project state and the pinned CLSI server, which is what
          // makes the next build a full one instead of an incremental one over
          // stale .aux/.fls files. Not worth abandoning the compile over: the
          // incremental build may still succeed.
          try {
            await this.compileManager.deleteAuxFiles(projectId, userId, null)
          } catch {
            // ignore, the compile below still runs
          }
        }

        // The server compile gets a deadline: a wedged CLSI must not hold the
        // run. The build itself keeps going on the server; only the wait ends.
        let result
        try {
          result = await withDeadline(
            // clientSignal aborts the CLSI request itself, not only the wait
            this.compileManager.compile(projectId, userId, { clientSignal: signal }),
            COMPILE_DEADLINE_MS,
            signal
          )
        } catch (err) {
          if (err.code === 'timedOut') {
            return await this._compileToolResult(projectId, { status: 'still-building', errors: [], warnings: [] }, clean)
          }
          throw err
        }
        let errors = []
        let warnings = []

        const logFile = (result.outputFiles || []).find(
          f => f.path === 'output.log' || f.path?.endsWith('.log')
        )
        if (
          logFile &&
          result.buildId &&
          this.clsiManager?.getOutputFileStream
        ) {
          try {
            const stream = await this.clsiManager.getOutputFileStream(
              projectId,
              userId,
              result.clsiServerId,
              result.buildId,
              logFile.path
            )
            const MAX_LOG_BYTES = 8 * 1024 * 1024
            const chunks = []
            let totalBytes = 0
            for await (const chunk of stream) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
              if (totalBytes + buf.length > MAX_LOG_BYTES) {
                chunks.push(buf.subarray(0, MAX_LOG_BYTES - totalBytes))
                stream.destroy?.()
                break
              }
              chunks.push(buf)
              totalBytes += buf.length
            }
            const rawLog = Buffer.concat(chunks).toString('utf8')
            const parsed = LatexLogParser.parse(rawLog, {
              ignoreDuplicates: true,
            })
            errors = (parsed.errors || []).map(e => {
              const summary = logEntry(e)
              const excerpt = errorExcerpt(e)
              if (excerpt) summary.excerpt = excerpt
              return summary
            })
            warnings = (parsed.warnings || []).map(logEntry)
            // R runs before LaTeX, so its errors come first
            const r = parseRLog(rawLog)
            errors = [
              ...r.errors.map(e => ({
                ...e,
                file:
                  e.file?.replace(/^\/compile\/|^\/compiles\/[^/]+\//, '') ?? null,
              })),
              ...withoutRErrors(errors, r.errors),
            ]
            warnings.push(...r.warnings)
            if (errors.length === 0) {
              const typst = parseTypstLog(rawLog)
              if (typst.errors.length || typst.warnings.length) {
                ;({ errors, warnings } = typst)
              }
            }
          } catch {
            // Log fetch failure is non-fatal
          }
        }

        const compileStatus =
          errors.length > 0
            ? 'failure'
            : result.status === 'success'
              ? 'success'
              : result.status
        const wrotePdf = (result.outputFiles || []).some(
          f => f.path === 'output.pdf'
        )
        if (wrotePdf) {
          this._rememberBuildForDiff(
            projectId,
            userId,
            result.buildId,
            result.clsiServerId
          )
        }
        return await this._compileToolResult(
          projectId,
          {
            status: compileStatus,
            errors,
            warnings,
            ...(wrotePdf
              ? { buildId: result.buildId, clsiServerId: result.clsiServerId }
              : {}),
          },
          clean
        )
      }

      case 'get_compile_result':
      case 'get_compile_log': {
        // Reads only. Compiling here would make a "read" slow, and reads can
        // run in parallel with each other.
        const compile = this.lastCompileResult.get(String(projectId))
        if (!compile) {
          return {
            status: 'none',
            message:
              'No compile has run in this chat yet. Call compile_project to build the project.',
          }
        }

        if (compile.status === 'still-building') {
          return { status: 'still-building', message: 'Stopped waiting; the build may still be running. Its result is not yet known. Check the editor later.' }
        }

        const severity = args.severity || 'all'
        const requestedLimit = Number(args.limit || args.maxEntries)
        const limit = requestedLimit > 0 ? Math.floor(requestedLimit) : 20
        const includeRaw =
          args.includeRaw !== false && args.includeRaw !== 'false'

        const errors = compile.errors.slice(0, limit).map(entry => {
          if (includeRaw || !entry.excerpt) return entry
          const copy = { ...entry }
          delete copy.excerpt
          return copy
        })
        const warnings = compile.warnings.slice(0, limit)

        const outcome = {
          status: compile.status,
          pdfProduced: compile.buildId != null,
          buildId: compile.buildId ?? null,
          errorCount: compile.errors.length,
          warningCount: compile.warnings.length,
          primaryError: errors.length > 0 ? errors[0] : null,
          cascadingErrorsCount: Math.max(0, compile.errors.length - 1),
          truncated:
            compile.errors.length > limit || compile.warnings.length > limit,
        }

        if (severity === 'all' || severity === 'errors') {
          outcome.errors = errors
        }
        if (severity === 'all' || severity === 'warnings') {
          outcome.warnings = warnings
        }

        return outcome
      }

      case 'view_compiled_pdf_page':
        return this._viewCompiledPdfPage(projectId, userId, args, {
          withImage: images !== false,
          imageProvider,
        })

      case 'view_compiled_pdf_overview':
        return this._viewCompiledPdfOverview(projectId, userId, args, {
          withImage: images !== false,
        })

      case 'search_compiled_pdf':
        return this._searchCompiledPdf(projectId, userId, args)

      case 'resolve_pdf_block':
        return this._resolvePdfBlock(projectId, args)

      case 'diff_compiled_pdf':
        return this._diffCompiledPdf(projectId, userId, args)

      case 'inspect_compiled_style':
        return this._inspectCompiledStyle(projectId, userId, args)

      case 'highlight_in_pdf':
        return this._highlightInPdf(projectId, userId, args)

      case 'get_outline': {
        const index = await this._getIndex(projectId)
        const section = typeof args.section === 'string' ? args.section : ''

        if (!section) {
          return capRowKinds(
            {
              documentClass: index.outline.documentClass,
              sections: index.outline.sections,
              includes: index.outline.includes,
              notes: index.outline.notes,
            },
            ['sections', 'includes'],
            MAX_OUTLINE_ROWS
          )
        }

        const match = matchSection(index.outline, section)
        if (match.kind === 'none') {
          return {
            error: `No section matches "${section}".`,
            candidates: index.outline.sections.map(s => s.title),
          }
        }
        if (match.kind === 'ambiguous') {
          return {
            error: `"${section}" matches more than one section. Pick one.`,
            candidates: match.candidates.map(c => ({
              title: c.title,
              path: c.path,
              line: c.line,
            })),
          }
        }
        const target = match.section
        const siblings = index.outline.sections
        const startIndex = siblings.indexOf(target)
        // One pass: the next section at this level or higher ends the subtree,
        // and the next one in the same file ends the range to read.
        let nextIndex = siblings.length
        let nextPeerInFile = null
        for (let i = startIndex + 1; i < siblings.length; i++) {
          const candidate = siblings[i]
          if (candidate.level > target.level) continue
          if (nextIndex === siblings.length) nextIndex = i
          if (candidate.path === target.path) {
            nextPeerInFile = candidate
            break
          }
        }
        const end = nextPeerInFile
          ? nextPeerInFile.line - 1
          : Number.MAX_SAFE_INTEGER
        return capRowKinds(
          {
            range: { from: target.line, to: end },
            sections: siblings.slice(startIndex, nextIndex),
            hint: `read_file with path=${target.path} from=${target.line} to=${
              end === Number.MAX_SAFE_INTEGER ? 'end' : end
            } for the body`,
          },
          ['sections'],
          MAX_OUTLINE_ROWS
        )
      }

      case 'get_packages': {
        const index = await this._getIndex(projectId)
        return {
          documentClass: index.outline.documentClass,
          packages: index.packages,
        }
      }

      case 'get_references': {
        const index = await this._getIndex(projectId)
        const refs = {
          ...index.references,
          ...unusedReferences(index.references),
        }
        const kind = typeof args.kind === 'string' ? args.kind : 'all'
        const pick =
          {
            labels: {
              labels: refs.labels,
              duplicateLabels: refs.duplicateLabels,
              unusedLabels: refs.unusedLabels,
            },
            refs: { refs: refs.refs },
            citations: {
              citations: refs.citations,
              bibKeys: refs.bibKeys,
              duplicateBibKeys: refs.duplicateBibKeys,
              incompleteBibEntries: refs.incompleteBibEntries,
              uncitedBibKeys: refs.uncitedBibKeys,
            },
            all: refs,
          }[kind] ?? refs

        if (!args.unresolvedOnly) {
          return capRowKinds(pick, REFERENCE_KINDS, MAX_REFERENCE_ROWS)
        }

        const filterUnresolved = uses => uses.filter(use => !use.resolved)
        return capRowKinds(
          {
            ...('refs' in pick ? { refs: filterUnresolved(pick.refs) } : {}),
            ...('citations' in pick
              ? { citations: filterUnresolved(pick.citations) }
              : {}),
            ...('labels' in pick
              ? { labels: pick.labels, duplicateLabels: pick.duplicateLabels }
              : {}),
            ...('bibKeys' in pick
              ? {
                  bibKeys: pick.bibKeys,
                  duplicateBibKeys: pick.duplicateBibKeys,
                  incompleteBibEntries: pick.incompleteBibEntries,
                }
              : {}),
          },
          REFERENCE_KINDS,
          MAX_REFERENCE_ROWS
        )
      }

      case 'get_project_settings': {
        const project = await this.projectGetter.getProject(projectId, {
          compiler: 1,
          imageName: 1,
          typstVersion: 1,
          rootDoc_id: 1,
          draft: 1,
          stopOnFirstError: 1,
          spellCheckLanguage: 1,
          name: 1,
          description: 1,
        })
        if (!project) return { error: 'Project not found' }

        let rootDocPath = null
        try {
          const allDocs = await this._getDocPaths(projectId)
          if (project.rootDoc_id) {
            const root = allDocs.find(
              d => String(d._id) === String(project.rootDoc_id)
            )
            if (root) rootDocPath = root.path
          }
        } catch {}

        let user = null
        if (userId) {
          try {
            user = await this.userModel.findById(userId).select('ace').exec()
          } catch {}
        }
        const ace = user?.ace || {}
        // Stored with the registry prefix, which the allowed images leave out
        const imageName = project.imageName
          ? Path.basename(project.imageName)
          : null

        return {
          status: 'ok',
          settings: {
            compiler: {
              compiler: project.compiler || 'pdflatex',
              imageName,
              imageDesc:
                this.settings?.allowedImageNames?.find(
                  img => img.imageName === imageName
                )?.imageDesc || null,
              ...(project.compiler === 'typst' && {
                typstVersion: getTypstVersion(project),
              }),
              rootDocId: project.rootDoc_id ? String(project.rootDoc_id) : null,
              rootDocPath,
              draft: Boolean(project.draft),
              stopOnFirstError: Boolean(project.stopOnFirstError),
            },
            appearance: {
              overallTheme:
                { '': 'dark', 'light-': 'light', system: 'system' }[
                  overallThemeOf(ace.overallTheme ?? 'system')
                ] ?? 'system',
              editorTheme: knownValue(EDITOR_THEMES, ace.theme, 'textmate'),
              editorLightTheme: knownValue(
                EDITOR_THEMES,
                ace.lightTheme,
                'textmate'
              ),
              editorDarkTheme: knownValue(
                EDITOR_THEMES,
                ace.darkTheme,
                'overleaf_dark'
              ),
              darkModePdf: ace.darkModePdf ?? false,
              fontSize: ace.fontSize != null ? Number(ace.fontSize) : 12,
              fontFamily: knownValue(FONT_FAMILIES, ace.fontFamily, null),
              lineHeight: knownValue(LINE_HEIGHTS, ace.lineHeight, null),
            },
            editor: {
              mode: knownValue(EDITOR_MODES, ace.mode, 'none'),
              autoComplete: ace.autoComplete ?? true,
              autoPairDelimiters: ace.autoPairDelimiters ?? true,
              syntaxValidation: ace.syntaxValidation ?? true,
              pdfViewer: knownValue(PDF_VIEWERS, ace.pdfViewer, 'pdfjs'),
              mathPreview: ace.mathPreview ?? true,
              breadcrumbs: ace.breadcrumbs ?? true,
              editorTabs: ace.editorTabs ?? true,
              spellCheckLanguage: knownValue(
                this._spellCheckLanguages(),
                ace.spellCheckLanguage || 'en',
                'en'
              ),
            },
            spelling: {
              spellCheckLanguage: project.spellCheckLanguage || null,
            },
            name: project.name || '',
            description: project.description || '',
          },
        }
      }

      case 'configure_appearance_settings': {
        if (!userId)
          return {
            error: 'User context is required to configure appearance settings.',
          }

        // Security guardrail: explicitly block account credentials and settings
        const providedKeys = Object.keys(args || {})
        const forbiddenFound = forbiddenAccountKeysIn(providedKeys)
        if (forbiddenFound.length > 0) {
          return {
            error: `Cannot modify account settings (${forbiddenFound.join(', ')}). Only appearance preferences may be changed.`,
          }
        }

        const validKeys = providedKeys.filter(
          k => ALLOWED_APPEARANCE_KEYS.has(k) && args[k] != null
        )
        if (validKeys.length === 0) {
          return {
            error: 'Supply at least one valid appearance setting to configure.',
          }
        }
        const overallTheme = overallThemeOf(args.overallTheme)
        const refusal = refuseUnknownValues(args, {
          overallTheme: overallTheme === undefined ? [] : [args.overallTheme],
          editorTheme: EDITOR_THEMES,
          editorLightTheme: EDITOR_THEMES,
          editorDarkTheme: EDITOR_THEMES,
          darkModePdf: ON_OFF,
          fontSize: FONT_SIZES,
          fontFamily: FONT_FAMILIES,
          lineHeight: LINE_HEIGHTS,
        })
        if (refusal) return refusal

        const user = await this._loadUserForAce(userId)
        if (!user) return { error: 'User not found' }

        user.ace = user.ace || {}
        const updated = {}

        if (args.overallTheme != null) {
          user.ace.overallTheme = overallTheme
          updated.overallTheme = overallTheme
        }
        if (args.editorTheme != null) {
          const themeName = args.editorTheme
          user.ace.theme = themeName
          updated.editorTheme = themeName
          if (args.editorDarkTheme == null && DARK_EDITOR_THEMES.has(themeName)) {
            user.ace.darkTheme = themeName
            updated.editorDarkTheme = themeName
          }
          if (args.editorLightTheme == null && LIGHT_EDITOR_THEMES.has(themeName)) {
            user.ace.lightTheme = themeName
            updated.editorLightTheme = themeName
          }
        }
        if (args.editorLightTheme != null) {
          user.ace.lightTheme = args.editorLightTheme
          updated.editorLightTheme = args.editorLightTheme
        }
        if (args.editorDarkTheme != null) {
          user.ace.darkTheme = args.editorDarkTheme
          updated.editorDarkTheme = args.editorDarkTheme
        }
        for (const key of ['darkModePdf', 'fontSize', 'fontFamily', 'lineHeight']) {
          if (args[key] == null) continue
          user.ace[key] = args[key]
          updated[key] = args[key]
        }

        commitPoint(signal, onCommit)
        await saveUser(user)

        return {
          status: 'applied',
          updatedSettings: updated,
          message: 'Appearance settings updated successfully.',
        }
      }

      case 'configure_compiler_settings': {
        const providedKeys = Object.keys(args || {})
        const validKeys = providedKeys.filter(k => ALLOWED_COMPILER_KEYS.has(k))
        if (validKeys.length === 0) {
          return { error: 'Supply at least one compiler setting to configure.' }
        }

        const project = await this.projectGetter.getProject(projectId, {
          _id: 1,
          owner_ref: 1,
          compiler: 1,
        })
        if (!project) return { error: 'Project not found' }

        // Validate every field before any change is made: a bad rootDocId must
        // not leave the compiler already switched.
        if (
          args.rootDocId != null &&
          (typeof args.rootDocId !== 'string' ||
            !OBJECT_ID_RE.test(args.rootDocId))
        ) {
          return { error: 'rootDocId must be a document id.' }
        }
        let effectiveRootDocId = args.rootDocId
        if (effectiveRootDocId != null) {
          const docs = await this._getDocPaths(projectId)
          if (!docs.some(d => String(d._id) === String(effectiveRootDocId))) {
            return {
              error: `Root document '${effectiveRootDocId}' was not found in this project.`,
            }
          }
        }
        if (!effectiveRootDocId && args.rootDocPath) {
          const doc = await this._resolveDoc(projectId, args.rootDocPath)
          if (!doc)
            return {
              error: `Root document not found at path: ${args.rootDocPath}`,
            }
          effectiveRootDocId = doc._id
        }
        const compiler =
          args.compiler != null ? String(args.compiler).toLowerCase() : null
        const imageName = args.imageName != null ? String(args.imageName) : null
        if (compiler !== null && !compiler.trim()) {
          return { error: 'compiler must not be empty.' }
        }
        if (
          compiler !== null &&
          Array.isArray(this.settings?.safeCompilers) &&
          !this.settings.safeCompilers.includes(compiler)
        ) {
          return {
            error: `Unsupported compiler '${compiler}'. Allowed: ${this.settings.safeCompilers.join(', ')}.`,
          }
        }
        if (
          compiler === 'phitex' &&
          !(await hasPhitexAccess(project.owner_ref))
        ) {
          return {
            error: 'PhiTeX is not available for this project.',
          }
        }
        if (compiler === 'typst' && !(await canUseTypst(project.owner_ref))) {
          return {
            error: 'Typst is turned off for the owner of this project.',
          }
        }
        if (imageName !== null && !imageName.trim()) {
          return { error: 'imageName must not be empty.' }
        }
        if (
          imageName !== null &&
          Array.isArray(this.settings?.allowedImageNames) &&
          this.settings.allowedImageNames.length > 0 &&
          !this.settings.allowedImageNames.some(
            img => (img?.imageName || img) === imageName
          )
        ) {
          return {
            error: `Unsupported imageName '${imageName}'.`,
          }
        }
        const { typstVersion } = args
        if (
          typstVersion != null &&
          !this.settings?.typstVersions?.includes(typstVersion)
        ) {
          return {
            error: `Unsupported typstVersion '${typstVersion}'. Allowed: ${(this.settings?.typstVersions || []).join(', ')}.`,
          }
        }

        // The draft and stopOnFirstError handlers are not in core. Reporting
        // them as applied would be a lie, so they are listed as unsupported.
        const unsupported = []
        if (args.draft !== undefined && !this.projectOptionsHandler?.setDraft) {
          unsupported.push('draft')
        }
        if (
          args.stopOnFirstError !== undefined &&
          !this.projectOptionsHandler?.setStopOnFirstError
        ) {
          unsupported.push('stopOnFirstError')
        }
        const applicable = validKeys.some(k => !unsupported.includes(k))
        if (!applicable && unsupported.length > 0) {
          return {
            error: `${unsupported.join(' and ')} cannot be changed by the agent. Change it in the project's Settings menu.`,
          }
        }

        // The first write is the commit point; the rest of the batch follows it
        commitPoint(signal, onCommit)
        const updated = {}

        // Before the compiler: a main document of another kind changes the
        // compiler
        if (effectiveRootDocId != null) {
          if (this.editorController?.promises?.setRootDoc) {
            await this.editorController.promises.setRootDoc(
              projectId,
              effectiveRootDocId
            )
          } else if (this.editorController?.setRootDoc) {
            await new Promise((resolve, reject) => {
              this.editorController.setRootDoc(
                projectId,
                effectiveRootDocId,
                err => (err ? reject(err) : resolve())
              )
            })
          }
          updated.rootDocId = String(effectiveRootDocId)
          if (args.rootDocPath) updated.rootDocPath = args.rootDocPath
          if (compiler === null) {
            const after = await this.projectGetter.getProject(projectId, {
              compiler: 1,
            })
            if (after?.compiler && after.compiler !== project.compiler) {
              updated.compiler = after.compiler
            }
          }
        }

        if (compiler !== null) {
          if (this.editorController?.promises?.setCompiler) {
            await this.editorController.promises.setCompiler(projectId, compiler)
          } else if (this.projectOptionsHandler?.setCompiler) {
            await this.projectOptionsHandler.setCompiler(projectId, compiler)
          } else {
            return { error: 'The compiler cannot be changed on this server.' }
          }
          updated.compiler = compiler
        }

        if (imageName !== null) {
          if (this.editorController?.promises?.setImageName) {
            await this.editorController.promises.setImageName(projectId, imageName)
          } else if (this.projectOptionsHandler?.setImageName) {
            await this.projectOptionsHandler.setImageName(projectId, imageName)
          } else {
            return { error: 'The image cannot be changed on this server.' }
          }
          updated.imageName = imageName
        }

        if (typstVersion != null) {
          await this.editorController.promises.setTypstVersion(
            projectId,
            typstVersion
          )
          updated.typstVersion = typstVersion
        }

        // Reached only when the handler exists (checked above).
        if (args.draft !== undefined && !unsupported.includes('draft')) {
          const draftVal = Boolean(args.draft)
          await this.projectOptionsHandler.setDraft(projectId, draftVal)
          updated.draft = draftVal
        }

        if (
          args.stopOnFirstError !== undefined &&
          !unsupported.includes('stopOnFirstError')
        ) {
          const stopVal = Boolean(args.stopOnFirstError)
          await this.projectOptionsHandler.setStopOnFirstError(projectId, stopVal)
          updated.stopOnFirstError = stopVal
        }

        this.invalidateSnapshot(projectId)
        return {
          status: 'applied',
          updatedSettings: updated,
          ...(unsupported.length > 0 ? { unsupported } : {}),
          message: 'Compiler settings updated successfully.',
        }
      }

      case 'configure_editor_settings': {
        if (!userId)
          return {
            error: 'User context is required to configure editor settings.',
          }

        // Security guardrail: explicitly block account credentials and settings
        const providedKeys = Object.keys(args || {})
        const forbiddenFound = forbiddenAccountKeysIn(providedKeys)
        if (forbiddenFound.length > 0) {
          return {
            error: `Cannot modify account settings (${forbiddenFound.join(', ')}). Only editor preferences may be changed by AI tools.`,
          }
        }

        const validKeys = providedKeys.filter(
          k => ALLOWED_EDITOR_KEYS.has(k) && args[k] != null
        )
        if (validKeys.length === 0) {
          return {
            error: 'Supply at least one valid editor setting to configure.',
          }
        }
        const refusal = refuseUnknownValues(args, {
          mode: EDITOR_MODES,
          autoComplete: ON_OFF,
          autoPairDelimiters: ON_OFF,
          syntaxValidation: ON_OFF,
          pdfViewer: PDF_VIEWERS,
          mathPreview: ON_OFF,
          breadcrumbs: ON_OFF,
          editorTabs: ON_OFF,
          // Empty is off
          spellCheckLanguage: ['', ...this._spellCheckLanguages()],
        })
        if (refusal) return refusal

        const user = await this._loadUserForAce(userId)
        if (!user) return { error: 'User not found' }

        user.ace = user.ace || {}
        const updated = {}

        for (const key of validKeys) {
          // The settings menu saves "default" when no keybindings are chosen
          const value = args[key] === 'none' ? 'default' : args[key]
          user.ace[key] = value
          updated[key] = value
        }

        commitPoint(signal, onCommit)
        await saveUser(user)

        return {
          status: 'applied',
          updatedSettings: updated,
          message: 'Editor settings updated successfully.',
        }
      }

      case 'list_available_settings': {
        let compilers = this.settings?.safeCompilers || [
          'pdflatex',
          'latex',
          'xelatex',
          'lualatex',
        ]
        if (compilers.includes('phitex') || compilers.includes('typst')) {
          const project = await this.projectGetter.getProject(projectId, {
            owner_ref: 1,
          })
          compilers = await getSafeCompilers(project?.owner_ref)
        }
        const imageNames = (this.settings?.allowedImageNames || []).map(
          img => ({
            imageName: img.imageName,
            imageDesc: img.imageDesc || img.imageName,
            default: Boolean(img.default),
          })
        )
        const spellCheckLanguages = (this.settings?.languages || []).map(
          lang => ({
            code: lang.code,
            name: lang.name,
          })
        )
        const fontFamilies = [
          { name: 'monaco', label: 'Monaco / Menlo / Consolas' },
          { name: 'lucida', label: 'Lucida / Source Code Pro' },
          { name: 'opendyslexicmono', label: 'OpenDyslexic Mono' },
        ]
        const editorThemes = [
          'cobalt',
          'dracula',
          'eclipse',
          'monokai',
          'overleaf',
          'overleaf_dark',
          'textmate',
          'ambiance',
          'chaos',
          'chrome',
          'clouds',
          'clouds_midnight',
          'crimson_editor',
          'dawn',
          'dreamweaver',
          'github',
          'gob',
          'gruvbox',
          'idle_fingers',
          'iplastic',
          'katzenmilch',
          'kr_theme',
          'kuroir',
          'merbivore',
          'merbivore_soft',
          'mono_industrial',
          'nord_dark',
          'pastel_on_dark',
          'solarized_dark',
          'solarized_light',
          'sqlserver',
          'terminal',
          'tomorrow',
          'tomorrow_night',
          'tomorrow_night_blue',
          'tomorrow_night_bright',
          'tomorrow_night_eighties',
          'twilight',
          'vibrant_ink',
          'xcode',
        ]

        return {
          status: 'ok',
          options: {
            compilers,
            ...(compilers.includes('typst') && {
              typstVersions: this.settings.typstVersions,
            }),
            imageNames:
              imageNames.length > 0
                ? imageNames
                : [
                    {
                      imageName: 'texlive-2024.1',
                      imageDesc: 'TeX Live 2024',
                      default: true,
                    },
                  ],
            spellCheckLanguages:
              spellCheckLanguages.length > 0
                ? spellCheckLanguages
                : [
                    { code: 'en', name: 'English' },
                    { code: 'fr', name: 'French' },
                    { code: 'de', name: 'German' },
                    { code: 'es', name: 'Spanish' },
                  ],
            editorModes: ['none', 'vim', 'emacs'],
            overallThemes: ['system', 'light', 'dark'],
            editorThemes,
            fontFamilies,
            lineHeights: LINE_HEIGHTS,
            fontSizes: FONT_SIZES,
            pdfViewers: PDF_VIEWERS,
          },
        }
      }

      default:
        return { error: `Unknown tool: ${name}` }
    }
  }

  getToolSpecs() {
    return [
      {
        name: 'get_outline',
        description:
          "The section tree of the document, each section with its file and line range, plus the \\input graph of which file pulls in which. In .typ files these are the = headings and the #include and #import graph, in Markdown the # headings and child documents. It reads the project index, so it is instant and needs no build. Use it to find where a part of the document lives before you read it: the line ranges it gives are what read_file takes. Pass section to get one section and its subsections only.",
        parameters: {
          type: 'object',
          properties: {
            section: {
              type: 'string',
              description: 'Return only this section and its subsections',
            },
          },
        },
      },
      {
        name: 'get_packages',
        description:
          'The document class and every \\usepackage, \\RequirePackage and Typst @preview import in the project, each with the file and line that loads it. Instant, from the project source. Check it before you rely on a package and before you add one: a package the class already provides, or one already loaded, needs no new line.',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'get_references',
        description:
          'Every \\label, \\ref and \\cite in the project, and in .typ files every <label>, @key, #ref and #cite, and in Markdown every {#id}, @key and \\@ref, each with its file, line and whether it resolves, plus any duplicated labels, the bibliography keys nothing cites (uncitedBibKeys) and the labels nothing refers to (unusedLabels). Use these two lists to say what is unused. Instant, from the project source. Pass kind to narrow to labels, refs or citations, or unresolvedOnly to see only what is broken. To rename a label, use rename_symbol, which changes its refs too.',
        parameters: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['labels', 'refs', 'citations', 'all'],
              description: 'Which kind to return. Defaults to all.',
            },
            unresolvedOnly: {
              type: 'boolean',
              description: 'Return only refs and citations that do not resolve',
            },
          },
        },
      },
      {
        name: 'list_files',
        description:
          "The project's files, each with its type and line count. Instant. Use it for exact paths before you read or edit a file, and to find the bibliography, figures and included chapters. Pass glob to narrow it, e.g. sections/*.tex.",
        parameters: {
          type: 'object',
          properties: {
            glob: {
              type: 'string',
              description: 'Pattern to narrow the listing, e.g. sections/*.tex',
            },
          },
        },
      },
      {
        name: 'read_file',
        description:
          'Read a text file, or a line range of it, as numbered lines; without from and to, the first 500 lines. The numbers are the ones edit_file and the PDF tools accept. When the result is truncated, it gives nextRange: call again with its from and to. Take ranges from get_outline or search_text rather than reading whole long files.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Project path of the file, e.g. chapters/intro.tex' },
            from: { type: 'number', description: 'First line, 1-indexed' },
            to: { type: 'number', description: 'Last line, inclusive' },
          },
          required: ['path'],
        },
      },
      {
        name: 'search_text',
        description:
          "Find a string across the project's text files, with surrounding lines; with regexp true, the query is a regular expression. It searches the .tex source, not the PDF (search_compiled_pdf does that). It returns at most 50 hits; total and truncated say whether there are more. A regular expression times out after 2 seconds, so narrow it or pass glob to search only matching files. Use it to find where text lives, then read_file for the exact lines.",
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'The text to find. With regexp true, a regular expression, e.g. \\\\label\\{fig:\\w+\\}',
            },
            glob: {
              type: 'string',
              description:
                'Only search files matching this glob, e.g. sections/*.tex',
            },
            contextLines: {
              type: 'number',
              description:
                'Lines of surrounding context per hit. Defaults to 1.',
            },
            caseSensitive: { type: 'boolean' },
            regexp: { type: 'boolean' },
          },
          required: ['query'],
        },
      },
      {
        name: 'search_library',
        description:
          "Search the user's own Library of references by author, title, journal, year or key; every word must match. Use it before the web when you need a citation. inProject tells whether the project already has the entry: if not, add it to the .bib file before you cite its key.",
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'e.g. Knuth 1986' },
            limit: {
              type: 'number',
              description: 'Defaults to 10, at most 20.',
            },
          },
          required: ['query'],
        },
      },
      {
        name: 'edit_file',
        description:
          'Propose or make an edit to a project file. Replace oldText with newText; for a block longer than a few lines, pass startLine and endLine without oldText to replace those lines. Pass oldText: "" to append newText to the end of the file, and newText: "" to delete. oldText must match the file exactly once: if its result says it did not match, read those lines again. The line numbers read_file shows are not part of the file. Each call is one change the user accepts or rejects in Manual mode. Refused in Plan mode.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Path to file' },
            oldText: {
              type: 'string',
              description:
                'The exact text to replace. Omit it when passing startLine and endLine. Pass an empty string "" to append content to the end of the file.',
            },
            newText: {
              type: 'string',
              description:
                'Replacement text (or text to append if oldText is empty). Pass an empty string "" to delete.',
            },
            startLine: {
              type: 'number',
              description:
                '1-based first line, as numbered by read_file. With endLine and no oldText, the lines to replace; with oldText, narrows where to look for it.',
            },
            endLine: {
              type: 'number',
              description: '1-based last line, inclusive. See startLine.',
            },
          },
          required: ['path', 'newText'],
        },
      },
      {
        name: 'create_file',
        description: 'Create a new project file with the given content. It fails when the path already exists; edit_file is the tool for changing an existing file.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Path for the new file' },
            content: { type: 'string', description: 'Initial file content' },
          },
          required: ['path', 'content'],
        },
      },
      {
        name: 'rename_symbol',
        description:
          'Rename a label, a citation key or a macro where it is defined and everywhere it is used, in all LaTeX, Typst and bibliography files at once. It does not change Markdown syntax such as [@key]: the result lists those lines, so update them with edit_file. It fails when the new name is taken. Prefer it to editing each use.',
        parameters: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['label', 'citation', 'macro'] },
            from: {
              type: 'string',
              description: 'The name now; a LaTeX macro with its backslash',
            },
            to: { type: 'string' },
            path: {
              type: 'string',
              description:
                'A file that uses the name; only when several files define it',
            },
          },
          required: ['kind', 'from', 'to'],
        },
      },
      {
        name: 'move_file',
        description:
          'Move or rename one file, not a folder. Missing folders are created and nothing is overwritten. It does not change the lines that name the file: the result lists them, so update them with edit_file.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            newPath: {
              type: 'string',
              description:
                'The whole new path, with the file name. A new name alone keeps the file in its folder; /name.tex is in the main folder',
            },
          },
          required: ['path', 'newPath'],
        },
      },
      {
        name: 'delete_file',
        description:
          'Delete one file, not a folder or the main document. The user always confirms it. The result lists the lines that still name the file.',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
      {
        name: 'compile_project',
        description:
          'Compile the project and return the errors and warnings from its log. It rebuilds, which takes a while; get_compile_result re-reads the last log without rebuilding. A build with errors can still write a PDF: status success_with_errors and pdfProduced true mean the pages can be viewed with the PDF tools. Set clean to rebuild from scratch, only after a build with no output, output that contradicts the source, or a change to the root document, bibliography or a package that caches state.',
        parameters: {
          type: 'object',
          properties: {
            clean: {
              type: 'boolean',
              description:
                'Clear cached build files first. Slower; use only when the incremental build is untrustworthy.',
            },
          },
        },
      },
      {
        name: 'get_compile_result',
        description:
          'The errors and warnings of the last compile_project in this chat, read from its log without rebuilding. Use it to re-read a result or to filter it, such as errors only. Run compile_project first if there is no build yet in this chat.',
        parameters: {
          type: 'object',
          properties: {
            severity: {
              type: 'string',
              enum: ['errors', 'warnings', 'all'],
              description: 'Which entries to return. Defaults to all.',
            },
            limit: {
              type: 'number',
              description: 'Cap per severity. Defaults to 20.',
            },
            includeRaw: {
              type: 'boolean',
              description:
                'Include the log lines of each error. Defaults to true.',
            },
          },
        },
      },
      {
        name: 'view_compiled_pdf_page',
        description: [
          'See one page of the last compiled PDF as an image, to check what a compile_project build actually looks like: LaTeX often builds with 0 errors while the page is visibly wrong.',
          'When: after a successful compile_project whose edits change what a page shows (tables, figures, equations, page breaks), before saying the result looks right. Pass page, or path and line for the page where that line is typeset; with neither, it shows the page of your last edit. Returns the image with a SyncTeX map and the boxes on the page. Example: { "path": "main.tex", "line": 42, "endLine": 60 } zooms on that block. An image is large: open a page when you need to see it, and use search_compiled_pdf to find text without one.',
        ].join('\n'),
        parameters: {
          type: 'object',
          properties: {
            page: {
              type: 'number',
              description:
                '1-based PDF page. Omit to choose the page with path and line, or to see the page of your last edit.',
            },
            path: {
              type: 'string',
              description:
                'Source file, e.g. chapters/results.tex. With line, shows the page where that line is typeset.',
            },
            line: {
              type: 'number',
              description: '1-based line in path, as numbered by read_file.',
            },
            endLine: {
              type: 'number',
              description:
                'With path and line: the last line of the block to zoom on, e.g. the \\end{tabular} or \\end{tikzpicture} line. The image then shows only where lines line to endLine are typeset, magnified.',
            },
            region: {
              type: 'string',
              enum: PDF_PAGE_REGIONS,
              description:
                'full shows the whole page (the default without endLine). top, middle or bottom zooms into that part at double resolution, to read small text, table cells and subscripts or see whether lines and arrows touch.',
            },
            labels: {
              type: 'boolean',
              description:
                'Draw block ids (B1, B2, ...) in the margin, for resolve_pdf_block.',
            },
          },
        },
      },
      {
        name: 'view_compiled_pdf_overview',
        description: [
          'See up to 12 pages of the last compiled PDF as thumbnails, with what measuring them found. Thumbnails are too small to read text: open a page with view_compiled_pdf_page for that.',
          'When: the user asks about the layout or the document as a whole, or after edits that move content across pages. Returns the image plus, per page, its source lines and any problem found (blank, ink past the margins, boxes, ?? markers). Open a flagged page with the page view to confirm it, since thumbnails are small. Example: { "fromPage": 1, "toPage": 12 }.',
        ].join('\n'),
        parameters: {
          type: 'object',
          properties: {
            fromPage: {
              type: 'number',
              description: 'First page, 1-based. Defaults to 1.',
            },
            toPage: {
              type: 'number',
              description:
                'Last page. At most 12 pages per call; defaults to fromPage + 11. A shorter range gives larger thumbnails.',
            },
          },
        },
      },
      {
        name: 'search_compiled_pdf',
        description: [
          "Find text in the compiled PDF as the reader sees it, after macros, numbering, \\ref, \\cite and the bibliography are resolved, and get each match's page, height on the page and the source file:line that typeset it. search_text searches the .tex source; this searches the output.",
          'Use it to: find ?? (undefined \\ref) and [?] (undefined \\cite) in the output; find the page of a caption, heading, equation number or bibliography entry; check what generated text came out as (a macro\'s output, numbering, contents and list entries); and get the page number for view_compiled_pdf_page.',
          'Matching ignores case, line breaks and hyphenation; ligatures match their letters. Returns up to 20 matches with the total count and every page that has one. It returns text, not an image, so use it to find the page before you open it.',
        ].join('\n'),
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                'Text as it appears in the PDF, e.g. "Figure 3", "??", "Smith et al.". Plain text, not a regular expression.',
            },
            fromPage: {
              type: 'number',
              description:
                'Only search from this page (1-based). Defaults to the whole PDF.',
            },
            toPage: {
              type: 'number',
              description:
                'Only search up to this page (1-based). Defaults to the whole PDF.',
            },
          },
          required: ['query'],
        },
      },
      {
        name: 'resolve_pdf_block',
        description:
          'Map a block label from a page view (B1, B2, ...) to the source lines that typeset it. Labels are drawn in the margin of view_compiled_pdf_page, for the page they are on. Use it to go from a block you see in the picture to the file and lines to edit. Labels come from the most recent view of that page, so view it again after a recompile.',
        parameters: {
          type: 'object',
          properties: {
            page: {
              type: 'number',
              description: 'The page the label was shown on (1-based).',
            },
            block: {
              type: 'string',
              description: 'The label, such as "B3".',
            },
          },
          required: ['page', 'block'],
        },
      },
      {
        name: 'diff_compiled_pdf',
        description:
          'After a recompile, compare the new build with the build before the last compile, page by page. Returns the changed regions per page and one annotated picture of the new build with the changed regions boxed. Use it to check that a change moved only what you meant to move. It needs two compiled builds to compare, and the picture is large: pages limits which pages are compared.',
        parameters: {
          type: 'object',
          properties: {
            pages: {
              type: 'array',
              items: { type: 'number' },
              description:
                'Only compare these pages of the new build (1-based). Defaults to every page.',
            },
          },
        },
      },
      {
        name: 'inspect_compiled_style',
        description:
          'Inspect the typographic style the compiled PDF actually produced: text area, margins, columns, fonts and sizes per role, line spacing, heading spacing, colors, table rules, and float placement, each linked to the controlling preamble line or package with confidence. It returns measurements, not a picture; pass againstBuildId to compare with an earlier build.',
        parameters: {
          type: 'object',
          properties: {
            againstBuildId: {
              type: 'string',
              description:
                'Optional buildId of an earlier build to compare this build\'s style against.',
            },
            againstClsiServerId: {
              type: 'string',
              description:
                'Optional clsiServerId for the againstBuildId.',
            },
          },
        },
      },
      {
        name: 'get_project_settings',
        description:
          'Read the current project settings and preferences: compiler, appearance, editor and spelling. Instant. Use it before a settings change to see the value now; list_available_settings gives the values each setting accepts.',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'configure_appearance_settings',
        description:
          'Change the appearance preferences: overall theme, editor syntax themes, font, font size, line spacing and dark-mode PDF. Only the options you pass change, and values must be ones list_available_settings lists. Account settings cannot be changed here.',
        parameters: {
          type: 'object',
          properties: {
            overallTheme: {
              type: 'string',
              enum: ['system', 'light', 'dark'],
              description: 'Overall UI theme',
            },
            editorTheme: {
              type: 'string',
              description:
                'Editor syntax theme name, e.g. "monokai". list_available_settings lists every theme.',
            },
            editorLightTheme: {
              type: 'string',
              description: 'Editor syntax theme for light mode',
            },
            editorDarkTheme: {
              type: 'string',
              description: 'Editor syntax theme for dark mode',
            },
            darkModePdf: {
              type: 'boolean',
              description: 'Toggle dark mode PDF preview',
            },
            fontSize: {
              type: 'number',
              description: 'Editor font size in pixels (e.g. 10 to 24)',
            },
            fontFamily: {
              type: 'string',
              enum: ['monaco', 'lucida', 'opendyslexicmono'],
              description:
                'Editor code font family: "monaco" (Monaco / Menlo / Consolas), "lucida" (Lucida / Source Code Pro), or "opendyslexicmono" (OpenDyslexic Mono)',
            },
            lineHeight: {
              type: 'string',
              enum: ['compact', 'normal', 'wide'],
              description: 'Editor line spacing',
            },
          },
        },
      },
      {
        name: 'configure_compiler_settings',
        description:
          'Change how the project compiles: the engine, the TeX Live version (imageName), the root document path, draft mode and stop on first error. Only the options you pass change. The engine decides how the source is read, so the preamble may need to change with it.',
        parameters: {
          type: 'object',
          properties: {
            compiler: {
              type: 'string',
              enum: this.settings?.safeCompilers || [
                'pdflatex',
                'latex',
                'xelatex',
                'lualatex',
              ],
              description: this.settings?.safeCompilers?.includes('typst')
                ? 'Compiler engine; typst is for .typ projects'
                : 'LaTeX compiler engine',
            },
            imageName: {
              type: 'string',
              description:
                'TeX Live version/image name (e.g. "texlive-2024.1")',
            },
            ...(this.settings?.safeCompilers?.includes('typst') && {
              typstVersion: {
                type: 'string',
                enum: this.settings.typstVersions,
                description: 'Typst version, for projects that compile with typst',
              },
            }),
            rootDocPath: {
              type: 'string',
              description: 'Path of the root document, e.g. main.tex or main.typ',
            },
            draft: {
              type: 'boolean',
              description:
                'Toggle draft mode compilation (faster builds by omitting images)',
            },
            stopOnFirstError: {
              type: 'boolean',
              description:
                'Toggle stopping compilation immediately on the first error',
            },
          },
        },
      },
      {
        name: 'configure_editor_settings',
        description:
          'Configure editor preferences (keybinding mode, auto-complete, bracket pairing, syntax validation, PDF viewer, math preview, breadcrumbs, editor tabs, spellcheck language). Account settings cannot be modified here.',
        parameters: {
          type: 'object',
          properties: {
            mode: {
              type: 'string',
              enum: ['none', 'vim', 'emacs'],
              description: 'Keybinding mode',
            },
            autoComplete: {
              type: 'boolean',
              description: 'Toggle auto-complete popup suggestions',
            },
            autoPairDelimiters: {
              type: 'boolean',
              description: 'Toggle auto-closing of brackets and quotes',
            },
            syntaxValidation: {
              type: 'boolean',
              description: 'Toggle LaTeX syntax validation',
            },
            pdfViewer: {
              type: 'string',
              enum: ['pdfjs', 'native'],
              description: 'PDF viewer mode',
            },
            mathPreview: {
              type: 'boolean',
              description: 'Toggle inline math preview tooltip',
            },
            breadcrumbs: {
              type: 'boolean',
              description: 'Toggle file breadcrumbs bar',
            },
            editorTabs: {
              type: 'boolean',
              description: 'Toggle editor tabs bar',
            },
            spellCheckLanguage: {
              type: 'string',
              description:
                'Default user spell-check language code (e.g. "en", "fr")',
            },
          },
        },
      },
      {
        name: 'list_available_settings',
        description:
          'Allowed values of every setting: compilers, TeX Live versions, spell-check languages, themes, fonts, line heights, font sizes and PDF viewers. Read it before changing a setting.',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
      PDF_HIGHLIGHT_SPEC,
      ...COLLABORATOR_TOOL_SPECS,
    ]
  }
}

export default new AiAssistTools()
