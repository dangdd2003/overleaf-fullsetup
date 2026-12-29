import { escapeRegex, groupReader, lineLookup } from './textEdit.js'

const SECTION_LEVELS = new Map([
  ['part', 0],
  ['chapter', 1],
  ['section', 2],
  ['subsection', 3],
  ['subsubsection', 4],
  ['paragraph', 5],
  ['subparagraph', 6],
])

const CITE_COMMANDS = [
  'cite',
  'citep',
  'citet',
  'citeauthor',
  'citeyear',
  'autocite',
  'parencite',
  'textcite',
  'footcite',
  'nocite',
]

const REF_COMMANDS = ['ref', 'eqref', 'autoref', 'cref', 'Cref', 'pageref', 'nameref']

const INCLUDE_COMMANDS = [
  'input',
  'include',
  'subfile',
  'includeonly',
  'bibliography',
  'addbibresource',
]

const DEFINE_COMMANDS = [
  'newcommand',
  'renewcommand',
  'providecommand',
  'DeclareMathOperator',
]

const TODO_COMMENT = /(?:^|\s)(TODO|FIXME|XXX|HACK|NOTE)\b[:\s-]*(.*)/

// Module-level patterns are only ever used through matchAll, which clones them,
// so their lastIndex never carries over between calls.
const SECTION_PATTERN = new RegExp(`\\\\(${[...SECTION_LEVELS.keys()].join('|')})(\\*)?`, 'g')
const INCLUDE_PATTERN = new RegExp(`\\\\(${INCLUDE_COMMANDS.join('|')})\\s*\\{`, 'g')
const CITE_PATTERN = new RegExp(`\\\\(${CITE_COMMANDS.join('|')})\\s*(?=[[{])`, 'g')
const LABEL_PATTERN = /\\label\s*\{/g
const REF_PATTERN = new RegExp(`\\\\(${REF_COMMANDS.join('|')})\\s*\\{`, 'g')
const DEFINE_PATTERN = new RegExp(`\\\\(${DEFINE_COMMANDS.join('|')})\\s*`, 'g')
const TODO_PATTERN = /\\(todo|TODO)\s*(?=[[{])/g
const ENV_LABEL = /\\label\s*\{/
const ENV_CAPTION = /\\caption\b/
// How many times over the text the bodies of nested environments may add up to
const MAX_NESTED_BODIES = 20
// Sticky, so a match is anchored at its lastIndex without copying the source.
const COMMAND_NAME = /\\[A-Za-z@]+\*?/y

/** The non-empty, trimmed items of a comma-separated argument. */
function listItems(content) {
  return content
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
}

/**
 * The commands that `pattern` finds, each with the index of the "{" after its
 * optional argument, or after all of them with `many`. A command in the optional
 * argument of another is part of it. What follows each "]" is read once, since
 * any number of unclosed "[" can come before it.
 */
function* commandsWithOptions(source, pattern, { many }) {
  const closes = []
  for (let i = source.indexOf(']'); i !== -1; i = source.indexOf(']', i + 1)) {
    closes.push(i)
  }
  const braces = []
  for (let k = closes.length - 1; k >= 0; k--) {
    let i = closes[k] + 1
    if (many && source[i] === '[') {
      braces[k] = braces[k + 1] ?? -1
      continue
    }
    while (i < source.length && /\s/.test(source[i])) i++
    braces[k] = source[i] === '{' ? i : -1
  }
  let k = 0
  let last = -1
  for (const match of source.matchAll(pattern)) {
    if (match.index < last) continue
    let brace = match.index + match[0].length
    if (source[brace] === '[') {
      while (k < closes.length && closes[k] < brace) k++
      brace = braces[k] ?? -1
    }
    if (brace === -1) continue
    last = brace
    yield { match, brace }
  }
}

/**
 * Remove LaTeX comments while preserving the line count, so every line number
 * this module reports still matches the document the user sees.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripComments(text) {
  return String(text ?? '')
    .split('\n')
    .map(line => {
      let out = ''
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (ch === '\\' && i + 1 < line.length) {
          out += ch + line[i + 1]
          i++
          continue
        }
        if (ch === '%') break
        out += ch
      }
      return out
    })
    .join('\n')
}

/**
 * List every sectioning command in document order.
 *
 * Each entry carries the line range of its body: from the heading itself up to
 * the line before the next section at the same or a higher level, or the end of
 * the document. The range is what a caller feeds straight back to a line-sliced
 * document read, so the outline alone is enough to fetch any section.
 *
 * @param {string} text
 * @returns {{ level: number, name: string, title: string, startLine: number, endLine: number, starred: boolean }[]}
 */
export function parseSections(text) {
  const source = stripComments(text)
  const lineOf = lineLookup(source)
  const { readGroup, skipOptional } = groupReader(source)
  const sections = []
  for (const match of source.matchAll(SECTION_PATTERN)) {
    const group = readGroup(skipOptional(match.index + match[0].length))
    if (!group) continue
    sections.push({
      level: SECTION_LEVELS.get(match[1]),
      name: match[1],
      title: group.content.trim(),
      startLine: lineOf(match.index),
      starred: Boolean(match[2]),
    })
  }

  // stripComments preserves line breaks, so line numbers agree with the source.
  return withEndLines(sections, source.split('\n').length)
}

/**
 * Give every heading, in document order, the last line of its body.
 *
 * One pass with a stack of open sections: a heading closes every open section
 * at its own level or deeper, which is the next section that ends each one.
 *
 * @template {{ level: number, startLine: number, endLine?: number }} T
 * @param {T[]} sections
 * @param {number} totalLines
 * @returns {T[]}
 */
export function withEndLines(sections, totalLines) {
  const open = []
  for (const section of sections) {
    while (open.length && open[open.length - 1].level >= section.level) {
      open.pop().endLine = section.startLine - 1
    }
    open.push(section)
  }
  for (const section of open) section.endLine = totalLines
  return sections
}

/**
 * List \input, \include and bibliography-resource commands.
 *
 * @param {string} text
 * @returns {{ command: string, path: string, line: number }[]}
 */
export function parseIncludes(text) {
  const source = stripComments(text)
  const lineOf = lineLookup(source)
  const { readGroup } = groupReader(source)
  const includes = []
  for (const match of source.matchAll(INCLUDE_PATTERN)) {
    const group = readGroup(match.index + match[0].length - 1)
    if (!group) continue
    for (const path of listItems(group.content)) {
      includes.push({
        command: match[1],
        path,
        line: lineOf(match.index),
      })
    }
  }
  return includes
}

/**
 * List every citation key, one entry per key in a multi-key citation.
 *
 * @param {string} text
 * @returns {{ key: string, command: string, line: number }[]}
 */
export function parseCitations(text) {
  const source = stripComments(text)
  const lineOf = lineLookup(source)
  const { readGroup } = groupReader(source)
  const citations = []
  const commands = commandsWithOptions(source, CITE_PATTERN, { many: true })
  for (const { match, brace } of commands) {
    const group = readGroup(brace)
    if (!group) continue
    for (const key of listItems(group.content)) {
      citations.push({
        key,
        command: match[1],
        line: lineOf(match.index),
      })
    }
  }
  return citations
}

/**
 * Collect \label definitions and the commands that reference them.
 *
 * @param {string} text
 * @returns {{ labels: { name: string, line: number }[], refs: { name: string, command: string, line: number }[] }}
 */
export function parseLabelsAndRefs(text) {
  const source = stripComments(text)
  const lineOf = lineLookup(source)
  const { readGroup } = groupReader(source)
  const labels = []
  const refs = []

  for (const match of source.matchAll(LABEL_PATTERN)) {
    const group = readGroup(match.index + match[0].length - 1)
    if (group) {
      labels.push({ name: group.content.trim(), line: lineOf(match.index) })
    }
  }

  for (const match of source.matchAll(REF_PATTERN)) {
    const group = readGroup(match.index + match[0].length - 1)
    if (!group) continue
    for (const name of listItems(group.content)) {
      refs.push({ name, command: match[1], line: lineOf(match.index) })
    }
  }

  return { labels, refs }
}

/**
 * Find each occurrence of the named environments, nesting-aware.
 *
 * @param {string} text
 * @param {string[]} names environment names, e.g. ['figure', 'table']
 * @returns {{ name: string, line: number, endLine: number, body: string, label: string|null, caption: string|null }[]}
 */
export function parseEnvironments(text, names) {
  const source = stripComments(text)
  const lineOf = lineLookup(source)
  const found = []
  // Nested bodies are read again by each environment around them
  let left = MAX_NESTED_BODIES * source.length

  for (const name of names) {
    const escaped = escapeRegex(name)
    const begin = new RegExp(`\\\\begin\\s*\\{${escaped}\\*?\\}`, 'g')
    const end = new RegExp(`\\\\end\\s*\\{${escaped}\\*?\\}`, 'g')

    const starts = [...source.matchAll(begin)].map(m => ({
      index: m.index,
      after: m.index + m[0].length,
    }))
    const ends = [...source.matchAll(end)].map(m => ({
      index: m.index,
      after: m.index + m[0].length,
    }))

    // Pair each \end with the nearest unmatched \begin before it.
    const open = []
    const pairs = []
    let s = 0
    for (const e of ends) {
      while (s < starts.length && starts[s].index < e.index) open.push(starts[s++])
      const start = open.pop()
      if (start) pairs.push({ start, end: e })
    }

    for (const { start, end: close } of pairs) {
      const body = source.slice(start.after, close.index)
      left -= body.length
      if (left < 0) break
      const { readGroup, skipOptional } = groupReader(body)
      const labelMatch = ENV_LABEL.exec(body)
      const labelStart = labelMatch ? labelMatch.index + labelMatch[0].length : 0
      const labelEnd = labelMatch ? body.indexOf('}', labelStart) : -1
      let caption = null
      const captionMatch = ENV_CAPTION.exec(body)
      if (captionMatch) {
        const afterCmd = captionMatch.index + captionMatch[0].length
        const group = readGroup(skipOptional(afterCmd))
        if (group) caption = group.content.trim()
      }
      found.push({
        name,
        line: lineOf(start.index),
        endLine: lineOf(close.after - 1),
        body,
        label: labelEnd === -1 ? null : body.slice(labelStart, labelEnd).trim(),
        caption,
      })
    }
  }

  return found.sort((a, b) => a.line - b.line)
}

/**
 * List user-defined commands and math operators.
 *
 * @param {string} text
 * @returns {{ command: string, name: string, arity: number, definition: string, line: number }[]}
 */
export function parseCustomCommands(text) {
  const source = stripComments(text)
  const lineOf = lineLookup(source)
  const { readGroup, skipOptional } = groupReader(source)
  const commands = []
  let close = 0

  for (const match of source.matchAll(DEFINE_PATTERN)) {
    let i = match.index + match[0].length
    let name

    if (source[i] === '{') {
      const group = readGroup(i)
      if (!group) continue
      name = group.content.trim()
      i = group.endIndex + 1
    } else {
      COMMAND_NAME.lastIndex = i
      const nameMatch = COMMAND_NAME.exec(source)
      if (!nameMatch) continue
      name = nameMatch[0]
      i += nameMatch[0].length
    }

    let arity = 0
    while (i < source.length && /\s/.test(source[i])) i++
    if (source[i] === '[') {
      // The next "]" serves every "[" before it
      if (close !== -1 && close < i) close = source.indexOf(']', i)
      if (close !== -1) {
        arity = parseInt(source.slice(i + 1, close), 10) || 0
        i = close + 1
      }
    }
    // A \newcommand may carry a second optional argument (a default value).
    i = skipOptional(i)

    const definition = readGroup(i)
    commands.push({
      command: match[1],
      name,
      arity,
      definition: definition ? definition.content : '',
      line: lineOf(match.index),
    })
  }

  return commands
}

/**
 * Find TODO-style notes, both in comments and in \todo macros.
 *
 * Runs on the raw text: stripping comments would discard most of them.
 *
 * @param {string} text
 * @returns {{ kind: string, text: string, line: number }[]}
 */
export function parseTodoNotes(text) {
  const raw = String(text ?? '')
  const lineOf = lineLookup(raw)
  const notes = []

  raw.split('\n').forEach((line, index) => {
    let commentIndex = -1
    for (let c = 0; c < line.length; c++) {
      if (line[c] === '\\' && c + 1 < line.length) {
        c++
        continue
      }
      if (line[c] === '%') {
        commentIndex = c
        break
      }
    }
    if (commentIndex !== -1) {
      const match = TODO_COMMENT.exec(line.slice(commentIndex + 1))
      if (match) {
        notes.push({ kind: match[1], text: match[2].trim(), line: index + 1 })
      }
    }
  })

  const { readGroup } = groupReader(raw)
  for (const { match, brace } of commandsWithOptions(raw, TODO_PATTERN, { many: false })) {
    const group = readGroup(brace)
    if (group) {
      notes.push({
        kind: match[1],
        text: group.content.trim(),
        line: lineOf(match.index),
      })
    }
  }

  return notes.sort((a, b) => a.line - b.line)
}
