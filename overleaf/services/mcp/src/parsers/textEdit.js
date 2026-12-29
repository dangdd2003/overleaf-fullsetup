import { CODES, OverleafApiError } from '../errors.js'

// The nearest-text search scores every window of the document, so its cost is
// lines x needle lines. Past this budget the hint is skipped rather than
// stalling the event loop on a large document.
const MAX_NEAREST_WORK = 20000
const MAX_NEAREST_NEEDLE_LINES = 200
// The same limit for documents with very long lines, in characters
const MAX_NEAREST_CHARS = 5_000_000
const NEAREST_MIN_SIMILARITY = 0.4

/**
 * A lookup from character offset to 1-based line number for one text. The
 * newline offsets are indexed once, so a parser that resolves many offsets pays
 * a binary search for each instead of a scan from the start of the document.
 *
 * @param {string} text
 * @returns {(index: number) => number}
 */
export function lineLookup(text) {
  const breaks = []
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    breaks.push(i)
  }
  return index => {
    // Each newline strictly before index starts a line after the first.
    let lo = 0
    let hi = breaks.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (breaks[mid] < index) lo = mid + 1
      else hi = mid
    }
    return lo + 1
  }
}

/** closers[i] for an opener the whole-text walk never reaches, because it is escaped. */
const UNREACHED = -2
/** Returned as the index when no closer matches. */
const NEVER_CLOSED = -1
/** The last text indexed per opener character, see findCloser. */
const closerTables = new Map()

/** Scan from an opener for its matching closer, following backslash escapes. */
function scanCloser(text, openIndex, open, close) {
  let depth = 0
  let i = openIndex
  for (; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === open) depth++
    else if (ch === close) {
      depth--
      if (depth === 0) return { index: i, end: i }
    }
  }
  return { index: NEVER_CLOSED, end: i }
}

/**
 * Pair every opener in text with its closer in one walk. Each pairing is the
 * one scanCloser finds from that opener, since the walk and the scan agree on
 * escapes wherever the walk is not inside one.
 */
function indexClosers(text, open, close) {
  const closers = new Int32Array(text.length).fill(UNREACHED)
  const pending = []
  let i = 0
  for (; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === open) {
      closers[i] = NEVER_CLOSED
      pending.push(i)
    } else if (ch === close && pending.length > 0) {
      closers[pending.pop()] = i
    }
  }
  return { closers, end: i }
}

/**
 * Find the closer matching the opener at openIndex. Returns { index, end }:
 * index is the closer's position, or NEVER_CLOSED with end set to where the
 * scan stopped. An unclosed opener scans to the end of the text, so the first
 * failure on a text indexes every opener in it; later lookups are O(1).
 */
export function findCloser(text, openIndex, open, close) {
  const cached = closerTables.get(open)
  if (cached?.text === text) {
    // An equal text in a new string is kept, so later lookups compare by
    // identity instead of by content
    cached.text = text
    const at = cached.closers[openIndex]
    if (at === NEVER_CLOSED) return { index: NEVER_CLOSED, end: cached.end }
    if (at !== UNREACHED) return { index: at, end: at }
    return scanCloser(text, openIndex, open, close)
  }
  const found = scanCloser(text, openIndex, open, close)
  if (found.index === NEVER_CLOSED) {
    closerTables.set(open, { text, ...indexClosers(text, open, close) })
  }
  return found
}

/**
 * Read a balanced {...} group starting at openIndex.
 *
 * @returns {{ content: string, endIndex: number }|null}
 */
export function readBraceGroup(text, openIndex) {
  if (text[openIndex] !== '{') return null
  const { index } = findCloser(text, openIndex, '{', '}')
  if (index === NEVER_CLOSED) return null
  return { content: text.slice(openIndex + 1, index), endIndex: index }
}

// How many times over one parse may read its text inside nested groups. Real
// documents nest a few deep; in text made of nested groups the time and the
// output would grow with the square of its length.
const MAX_NESTED_READS = 20

/**
 * readBraceGroup and skipOptional for a parser that reads many commands of one
 * text. After MAX_NESTED_READS they find nothing more.
 */
export function groupReader(text) {
  let left = MAX_NESTED_READS * text.length
  return {
    readGroup(index) {
      const group = left > 0 ? readBraceGroup(text, index) : null
      if (group) left -= group.content.length
      return group
    },
    /** Skip whitespace and an optional [..] argument, returning the next index. */
    skipOptional(index) {
      if (left <= 0) return text.length
      let i = index
      while (i < text.length && /\s/.test(text[i])) i++
      if (text[i] === '[') {
        const found = findCloser(text, i, '[', ']')
        // An unclosed one is looked up, not read
        if (found.index === NEVER_CLOSED) return found.end
        i = found.index + 1
        while (i < text.length && /\s/.test(text[i])) i++
      }
      left -= i - index
      return i
    },
  }
}

/**
 * Split text into lines. A single trailing newline ends the last line rather
 * than starting an empty one, so "drop me\n" is one line.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function splitLines(text) {
  if (text === '') return []
  const lines = String(text).split('\n')
  if (text.endsWith('\n')) lines.pop()
  return lines
}

/**
 * Render lines with their 1-based numbers, `N<TAB>text`, the form read_file
 * returns. The number and tab are presentation only, never part of the file.
 *
 * @param {string[]} lines
 * @param {number} startLine the number of the first line
 */
export function numberLines(lines, startLine) {
  return lines.map((line, i) => `${startLine + i}\t${line}`).join('\n')
}

function squash(text) {
  return String(text).replace(/\s+/g, ' ').trim()
}

export function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Above this, String.indexOf can take the product of both lengths on repetitive
// text, so the search keeps what it has matched (Knuth-Morris-Pratt).
const MAX_INDEX_OF_NEEDLE = 200

function findLong(text, needle) {
  // borders[i]: the longest start of needle that also ends needle[0..i]
  const borders = new Int32Array(needle.length)
  for (let i = 1, k = 0; i < needle.length; i++) {
    while (k > 0 && needle[i] !== needle[k]) k = borders[k - 1]
    if (needle[i] === needle[k]) k++
    borders[i] = k
  }
  const spans = []
  for (let i = 0, k = 0; i < text.length; i++) {
    while (k > 0 && text[i] !== needle[k]) k = borders[k - 1]
    if (text[i] === needle[k]) k++
    if (k === needle.length) {
      spans.push({ index: i + 1 - k, length: k })
      k = 0
    }
  }
  return spans
}

/** Non-overlapping exact occurrences of needle, as { index, length }. */
export function findExact(text, needle) {
  if (!needle) return []
  if (needle.length > MAX_INDEX_OF_NEEDLE) return findLong(text, needle)
  const spans = []
  let at = text.indexOf(needle)
  while (at !== -1) {
    spans.push({ index: at, length: needle.length })
    at = text.indexOf(needle, at + needle.length)
  }
  return spans
}

/**
 * Occurrences of needle where any run of whitespace in the file matches any
 * run of whitespace in the needle. Catches indentation and line-break drift.
 */
export function findLoose(text, needle) {
  const wanted = squash(needle ?? '')
  if (!wanted) return []
  // Both with single spaces; every position is then moved back to the text
  const words = []
  let at = 0
  for (const { 0: word, index } of text.matchAll(/\S+/g)) {
    words.push({ word, at, index })
    at += word.length + 1
  }
  let w = 0
  const inText = position => {
    while (w + 1 < words.length && words[w + 1].at <= position) w++
    return words[w].index + position - words[w].at
  }
  return findExact(words.map(({ word }) => word).join(' '), wanted).map(span => {
    const index = inText(span.index)
    return { index, length: inText(span.index + span.length - 1) + 1 - index }
  })
}

function bigrams(text) {
  const counts = new Map()
  for (let i = 0; i < text.length - 1; i++) {
    const pair = text.slice(i, i + 2)
    counts.set(pair, (counts.get(pair) ?? 0) + 1)
  }
  return counts
}

function dice(a, b) {
  let sizeA = 0
  let sizeB = 0
  for (const count of a.values()) sizeA += count
  for (const count of b.values()) sizeB += count
  if (sizeA + sizeB === 0) return 0
  let shared = 0
  for (const [pair, count] of a) shared += Math.min(count, b.get(pair) ?? 0)
  return (2 * shared) / (sizeA + sizeB)
}

/**
 * The window of lines most similar to needle, for "did you mean" guidance on a
 * failed match. Returns null for very large documents, where scanning every
 * window would cost more than the hint is worth.
 *
 * @returns {{ startLine: number, endLine: number, similarity: number, text: string } | null}
 */
export function nearestWindow(text, needle) {
  const size = Math.max(1, String(needle).split('\n').length)
  // Cost is roughly windows x window size, so an oversized oldString gets no hint.
  if (size > MAX_NEAREST_NEEDLE_LINES) return null
  const lines = text.split('\n')
  const want = squash(needle)
  if (!want || lines.length * size > MAX_NEAREST_WORK) return null
  if (text.length * size + want.length > MAX_NEAREST_CHARS) return null
  const target = bigrams(want)
  let best = null
  for (let start = 0; start < lines.length; start++) {
    const end = Math.min(lines.length, start + size)
    const score = dice(target, bigrams(squash(lines.slice(start, end).join('\n'))))
    if (!best || score > best.score) best = { start, end, score }
  }
  return {
    startLine: best.start + 1,
    endLine: best.end,
    similarity: Math.round(best.score * 100) / 100,
    text: numberLines(lines.slice(best.start, best.end), best.start + 1),
  }
}

/** The full line of text that contains index, trimmed. */
function lineTextAt(text, index) {
  const start = text.lastIndexOf('\n', index - 1) + 1
  const end = text.indexOf('\n', index)
  return text.slice(start, end === -1 ? text.length : end).trim()
}

/**
 * A compact `- removed` / `+ added` rendering of one replacement.
 *
 * @param {string} before the text that was replaced ('' for none)
 * @param {string} after the text that replaced it ('' for none)
 */
export function diffText(before, after) {
  const removed = splitLines(before)
  const added = splitLines(after)
  return [...removed.map(line => `- ${line}`), ...added.map(line => `+ ${line}`)].join('\n')
}

/**
 * Build the function that moves a position once replacements have been made.
 * `spans` are the replaced ranges in the text before the change, in ascending
 * order and non-overlapping; `lengths` are their new lengths.
 *
 * Prefix sums and a binary search make each lookup O(log n), so a replaceAll
 * over thousands of occurrences stays linear rather than quadratic.
 */
function remapper(spans, lengths) {
  // shift[i] is how far the first i spans have moved everything after them.
  const shift = [0]
  spans.forEach((span, i) => shift.push(shift[i] + lengths[i] - span.length))
  return pos => {
    // The spans ending at or before pos form a prefix, so search for its end.
    let lo = 0
    let hi = spans.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (spans[mid].index + spans[mid].length <= pos) lo = mid + 1
      else hi = mid
    }
    return pos + shift[lo]
  }
}

function notFoundError(current, path, editIndex, total, oldString) {
  const nearest = nearestWindow(current, oldString)
  const label = total > 1 ? `edit ${editIndex + 1} of ${total}` : 'oldString'
  const details = { editIndex }
  let hint =
    'Copy oldString exactly as read_file printed it (without the line-number prefix), or use edit_lines with a line range.'
  if (nearest && nearest.similarity >= NEAREST_MIN_SIMILARITY) {
    details.nearest = nearest
    hint =
      `The closest text is at lines ${nearest.startLine}-${nearest.endLine} (details.nearest). ` +
      'Copy it exactly into oldString, or use edit_lines with those line numbers.'
  }
  return new OverleafApiError(
    CODES.VALIDATION_ERROR,
    `${label} was not found in ${path}; nothing was changed`,
    400,
    { hint, details }
  )
}

function ambiguousError(current, path, editIndex, total, spans) {
  const lineAt = lineLookup(current)
  const shown = spans.slice(0, 10).map(span => ({
    line: lineAt(span.index),
    preview: lineTextAt(current, span.index),
  }))
  const label = total > 1 ? `edit ${editIndex + 1} of ${total}` : 'oldString'
  return new OverleafApiError(
    CODES.VALIDATION_ERROR,
    `${label} matches ${spans.length} places in ${path}; nothing was changed`,
    400,
    {
      hint:
        `Add surrounding lines to oldString so it matches once, or set replaceAll: true ` +
        `to change all ${spans.length} occurrences.`,
      details: { editIndex, count: spans.length, matches: shown },
    }
  )
}

/**
 * Apply edits in order to a document, all or nothing.
 *
 * Each edit sees the result of the edits before it. An edit matches exactly
 * first; only when that finds nothing does it retry ignoring whitespace
 * differences, and only a unique loose match is taken.
 *
 * @param {string} text the document as stored
 * @param {{ oldString: string, newString: string, replaceAll?: boolean }[]} edits
 * @param {{ path: string }} options
 * @returns {{ text: string, replacements: number, changes: object[], warnings: string[] }}
 * @throws {OverleafApiError} validation_error naming the failing edit, with nearest
 *   or candidate matches in details; the document is not changed
 */
export function applyEdits(text, edits, { path }) {
  let current = text
  const regions = []
  let replacements = 0
  const warnings = []

  edits.forEach((edit, editIndex) => {
    const { oldString, newString, replaceAll } = edit
    let spans = findExact(current, oldString)
    let matchedBy = 'exact'
    if (spans.length === 0) {
      spans = findLoose(current, oldString)
      matchedBy = 'whitespace-insensitive'
    }
    if (spans.length === 0) {
      throw notFoundError(current, path, editIndex, edits.length, oldString)
    }
    if (spans.length > 1 && !replaceAll) {
      throw ambiguousError(current, path, editIndex, edits.length, spans)
    }
    if (matchedBy !== 'exact') {
      warnings.push(
        `edit ${editIndex + 1} matched ignoring whitespace differences; check the result`
      )
    }

    const targets = replaceAll ? spans : spans.slice(0, 1)
    const lengths = targets.map(() => newString.length)
    let next = ''
    let cursor = 0
    for (const span of targets) {
      next += current.slice(cursor, span.index) + newString
      cursor = span.index + span.length
    }
    next += current.slice(cursor)

    const moved = remapper(targets, lengths)
    for (const region of regions) region.start = moved(region.start)
    targets.forEach(span => {
      regions.push({
        start: moved(span.index),
        before: current.slice(span.index, span.index + span.length),
        after: newString,
        editIndex,
      })
    })
    replacements += targets.length
    current = next
  })

  if (current === text) {
    warnings.push('the edits left the document unchanged')
  }

  // Regions are in document order, so one forward scan yields every start line;
  // calling lineOf per region would rescan the document from the top each time.
  let line = 1
  let scanned = 0
  const changes = regions
    .sort((a, b) => a.start - b.start)
    .map(region => {
      for (; scanned < region.start && scanned < current.length; scanned++) {
        if (current[scanned] === '\n') line++
      }
      const startLine = line
      const newLineCount = splitLines(region.after).length
      return {
        editIndex: region.editIndex,
        startLine,
        endLine: newLineCount > 0 ? startLine + newLineCount - 1 : startLine,
        diff: diffText(region.before, region.after),
      }
    })

  return {
    text: current,
    replacements,
    changes,
    warnings,
  }
}
