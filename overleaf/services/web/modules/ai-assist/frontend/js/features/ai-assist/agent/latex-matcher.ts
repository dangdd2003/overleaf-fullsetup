/**
 * Frontend LaTeX tokenization, double-backslash normalization, and anchor matching.
 *
 * Note: Frontend and Backend have separate build pipelines in Overleaf. This module
 * is the TypeScript twin of matching functions in `modules/ai-assist/app/src/AiAssistTools.mjs`.
 * Any logic changes here must be mirrored in `AiAssistTools.mjs`.
 */

export type CodeToken = {
  text: string
  start: number
  end: number
}

export type MatchResult = {
  type: 'exact' | 'cleaned' | 'fuzzy' | 'whitespace' | 'fuzzy_words'
  anchor: string
  charStart?: number
  charEnd?: number
  score?: number
}

type AnchorOptions = {
  /** The document is LaTeX. Defaults to true. */
  latex?: boolean
  /** The document, when the text searched is only a part of it. */
  wholeText?: string
}

function normalizeLines(str: string): string {
  return (str || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/**
 * Strips line numbers (e.g. "14: " or "14| ") from the start of lines. For hints
 * only: it also takes off numbers that belong to the text.
 */
export function cleanLineNumbers(text: string): string {
  return (text || '').replace(/^[^\S\n]*\d+[:|]\s?/gm, '')
}

const NUMBER_PREFIX = /^\s*\d+[:|]/

/**
 * Text in which every line carries the number read_file puts before it, counted
 * on without a gap: the first number and the lines without theirs. Else null.
 */
function numberedLines(
  text: string
): { first: number; lines: string[]; text: string } | null {
  const lines = normalizeLines(text).split('\n')
  const ending =
    lines.length > 1 && lines[lines.length - 1] === '' ? lines.splice(-1) : []
  const first = parseInt(lines[0], 10)
  const bare: string[] = []
  for (const [index, line] of lines.entries()) {
    const match = /^([1-9]\d*)[:|](?: (.*))?$/.exec(line)
    if (!match || Number(match[1]) !== first + index) return null
    bare.push(match[2] ?? '')
  }
  return { first, lines: bare, text: [...bare, ...ending].join('\n') }
}

/**
 * The quoted text without read_file's line numbers. They are taken off only when
 * the document has these lines at these numbers and none starts with a number of
 * its own: "8080: web" may be the text itself.
 */
export function unnumberAnchor(docText: string, anchor: string): string {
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
function quotesLine(match: RegExpExecArray, docLines: string[]) {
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
const linesAround = (docLines: string[], startLine: number, endLine: number) =>
  docLines.slice(Math.max(0, startLine - 2), endLine + 1)

/**
 * newText without read_file's line numbers. They are taken off when they count
 * on from the first line replaced, or when the document's own lines show that
 * they are its numbers. Never when a line there starts with a number of its own.
 */
export function cleanLineNumberPrefixes(
  text: string,
  docText: string,
  startLine: number,
  endLine: number
): string {
  const docLines = normalizeLines(docText).split('\n')
  if (linesAround(docLines, startLine, endLine).some(l => NUMBER_PREFIX.test(l))) {
    return text
  }
  const numbered = numberedLines(text)
  if (numbered?.first === startLine) return numbered.text

  const lines = normalizeLines(text).split('\n')
  const matches = lines.map(line => NUMBERED_LINE.exec(line))
  const found = matches.filter(match => match !== null)
  const proven = found.filter(match => quotesLine(match!, docLines))
  if (proven.length === 0) return text
  // Lines quoted from nowhere are taken too when every line is numbered, upwards
  const isNumberedThroughout = lines.every(
    (line, index) => !line.trim() || matches[index]
  ) && found.every((match, index) => !index || Number(match![1]) > Number(found[index - 1]![1]))
  if (proven.length !== found.length && !isNumberedThroughout) return text
  return lines
    .map((line, index) => (matches[index] ? (matches[index]![2] ?? '') : line))
    .join('\n')
}

/**
 * The first line of newText that still carries a line number of the context,
 * where the text it replaces has none. `prose` is a LaTeX, Typst or Markdown
 * file, where a line does not start with "12: " by itself.
 */
export function strayLineNumber(
  text: string,
  docText: string,
  startLine: number,
  endLine: number,
  prose: boolean
): string | null {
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
export const lineNumberError = (line: string) =>
  `newText still has the line numbers of the context (the line "${line.slice(0, 80)}"). The "N: " before a line is not part of the file: send the text again without them.`

const indentationOf = (line: string) => /^[ \t]*/.exec(line)![0]

/**
 * What an edit replaces and what goes there, for a match at start..end. A match
 * that is not exact begins at its first word, or at a line that newText does not
 * indent as the document does, so the whole line is replaced and newText is
 * moved to the document's indentation.
 */
export function fitReplacement(
  docText: string,
  start: number,
  end: number,
  oldText: string,
  newText: string,
  isExact: boolean
): { start: number; newText: string } {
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

  const isFilled = (line: string) => line.trim() !== ''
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
    indentationOf(quotedLines[quotedLines.length - 1]) ===
      indentationOf(lastLine)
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

// Models double the backslash of a command in JSON, e.g. \\centering -> \centering
function unescapeCommands(text: string): string {
  return text.replace(/\\\\([a-zA-Z@]+)/g, '\\$1')
}

/**
 * Strips every line-number prefix and doubled backslash. For hints only: a
 * number at the start of a line can belong to the text.
 */
export function cleanOldText(text: string): string {
  return unescapeCommands(cleanLineNumbers(text))
}

/**
 * Tokenizes LaTeX code into commands, braces, words, and backslashes.
 */
export function tokenizeCode(str: string): CodeToken[] {
  const tokens: CodeToken[] = []
  const re = /\\[a-zA-Z@]+|[^\s\\{}]+|[\\{}]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(str)) !== null) {
    tokens.push({
      text: m[0],
      start: m.index,
      end: m.index + m[0].length,
    })
  }
  return tokens
}

/**
 * Counts occurrences of needle in haystack with exact and trimmed-line fallbacks.
 */
export function countOccurrences(haystack: string, needle: string): number {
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

  // Fallback: trimmed lines (ignore trailing whitespace differences)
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

// A text of one repeated word or line would hold up the page
const MAX_RUN_COMPARISONS = 20_000_000

/** Where `run` occurs in `items`, when it does so exactly once. Else -1. */
function uniqueRunIndex(items: string[], run: string[]): number {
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

/**
 * Matches needle against haystack across whitespace variations using token stream comparison.
 */
export function findWhitespaceAgnosticAnchor(
  haystack: string,
  needle: string
): { matchedText: string; charStart: number; charEnd: number } | null {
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
 * Line-by-line fuzzy matching ignoring leading/trailing whitespace.
 */
export function findFuzzyUniqueAnchor(
  haystack: string,
  needle: string
): { anchor: string; charStart: number; charEnd: number } | null {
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

/**
 * The quoted text as given, then without line numbers and, in a LaTeX file,
 * without doubled backslashes. `wholeText` is the document when docText is only
 * a part of it: line numbers count from its start.
 */
export function anchorForms(
  anchor: string,
  { latex = true, wholeText }: { latex?: boolean; wholeText: string }
): string[] {
  const bare = unnumberAnchor(wholeText, anchor)
  return Array.from(
    new Set([anchor, bare, latex ? unescapeCommands(bare) : bare])
  )
}

/**
 * Whether the text is in the document exactly once, as it is. countOccurrences
 * also counts text that differs in the spaces at the end of a line.
 */
function occursOnce(docText: string, text: string): boolean {
  const doc = normalizeLines(docText)
  const quote = normalizeLines(text)
  const at = quote ? doc.indexOf(quote) : -1
  return at !== -1 && doc.indexOf(quote, at + 1) === -1
}

/**
 * Four-tier anchor locator mirroring backend locateAnchorInText:
 * 1. Exact match
 * 2. Cleaned backslashes / line numbers
 * 3. Fuzzy anchor matching
 * 4. Whitespace-agnostic token matching
 */
export function locateAnchorInText(
  docText: string,
  anchor: string,
  { latex, wholeText = docText }: AnchorOptions = {}
): MatchResult | null {
  if (!docText || !anchor) return null
  const forms = anchorForms(anchor, { latex, wholeText })

  // 1. Exact match, 2. cleaned backslashes / line numbers
  for (const form of forms) {
    if (occursOnce(docText, form)) {
      return { type: form === anchor ? 'exact' : 'cleaned', anchor: form }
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

function cleanWord(w: string): string {
  return (w || '').toLowerCase().replace(/[^a-z0-9\\]/g, '')
}

// The window search below is O(words x window) and would hold up the page
const MAX_FUZZY_WORDS = 20_000
const MAX_FUZZY_HITS = 200
const MAX_FUZZY_NEEDLE_WORDS = 1000

/**
 * Matches a passage against the document by word sequence alignment.
 * Handles paragraphs with differing line-wrapping, LaTeX quotes ('' vs "),
 * escaped symbols (\\% vs %), tildes (~ vs space), and minor punctuation differences.
 */
export function findFuzzyWordWindow(
  docText: string,
  needleText: string,
  threshold = 0.75
): {
  anchor: string
  charStart: number
  charEnd: number
  score: number
} | null {
  if (!docText || !needleText) return null

  // Words with character offsets. Signs alone ("- ", "}") are not compared
  type Word = { raw: string; clean: string; start: number; end: number }
  const wordsOf = (text: string) => {
    const all: Word[] = []
    const wordRe = /\S+/g
    let m: RegExpExecArray | null
    while ((m = wordRe.exec(text)) !== null) {
      const clean = cleanWord(m[0])
      all.push({ raw: m[0], clean, start: m.index, end: m.index + m[0].length })
    }
    return { all, words: all.filter(word => word.clean) }
  }
  const { all: docAll, words: docWords } = wordsOf(docText)
  if (docAll.length > MAX_FUZZY_WORDS) return null
  const { all: needleAll, words } = wordsOf(needleText)
  const needleWords = words.map(word => word.clean)

  if (needleWords.length < 3 || docWords.length < 3) return null
  const nLen = needleWords.length
  if (nLen > MAX_FUZZY_NEEDLE_WORDS) return null

  const hits: Array<{ startIdx: number; endIdx: number; score: number }> = []
  const minW = Math.max(3, nLen - 4)
  const maxW = Math.min(docWords.length, nLen + 4)

  // Candidate filtering: the anchor must align near the start with one of the first 3 needle words
  const headWords = new Set<string>()
  for (let k = 0; k < Math.min(3, nLen); k++) {
    headWords.add(needleWords[k])
  }

  const candidateStarts = new Set<number>()
  for (let p = 0; p < docWords.length; p++) {
    if (headWords.has(docWords[p].clean)) {
      const from = Math.max(0, p - 2)
      for (let i = from; i <= p; i++) {
        if (i <= docWords.length - minW) {
          candidateStarts.add(i)
        }
      }
    }
  }

  const scanStarts = (starts: Iterable<number>) => {
    for (const i of starts) {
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
          // Not one place in the document
          if (hits.length >= MAX_FUZZY_HITS) return
        }
      }
    }
  }

  scanStarts(candidateStarts)
  // The head-word filter can miss a window whose first words are all corrupted
  // in the document; when it finds nothing, every start is tried, as before.
  if (hits.length === 0) {
    const allStarts = function* () {
      for (let i = 0; i <= docWords.length - minW; i++) yield i
    }
    scanStarts(allStarts())
  }

  if (hits.length === 0 || hits.length >= MAX_FUZZY_HITS) return null

  // Cluster overlapping hits (overlapping index ranges correspond to the same document occurrence)
  hits.sort((a, b) => b.score - a.score)
  const clusters: Array<{
    best: { startIdx: number; endIdx: number; score: number }
  }> = []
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
    for (
      let n = needleAll.indexOf(words[words.length - 1]) + 1;
      n < needleAll.length;
      n++
    ) {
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

/**
 * Formats rich preview snippets around occurrences of an ambiguous anchor.
 */
export function formatAmbiguousOccurrences(
  docText: string,
  lineNumbers: number[],
  maxOccurrences = 4
): string {
  const lines = docText.split('\n')
  const shown = lineNumbers.slice(0, maxOccurrences)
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

/**
 * Returns up to 5 1-based candidate line numbers where the anchor (or its first non-empty line)
 * occurs in the haystack. Used for diagnostic error messages.
 */
export function findMatchingLines(haystack: string, needle: string): number[] {
  if (!needle || !haystack) return []
  const hLines = normalizeLines(haystack).split('\n')
  for (const text of [needle, cleanOldText(normalizeLines(needle))]) {
    const targetLine = normalizeLines(text)
      .split('\n')
      .map(l => l.trim())
      .find(Boolean)
    if (!targetLine) continue

    const results: number[] = []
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

/**
 * The nearest existing lines to an anchor that did not match.
 * Gives the model actionable lines to copy from, turning a dead-end noMatch into a productive edit.
 */
export function nearestLines(
  text: string,
  oldText: string,
  limit = 5
): Array<{ line: number; text: string }> {
  const cleaned = cleanOldText(oldText || '')
  const probes = cleaned
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length >= 4)
  if (probes.length === 0) return []

  const lines = normalizeLines(text).split('\n')
  const scored: Array<{ line: number; text: string; score: number }> = []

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
