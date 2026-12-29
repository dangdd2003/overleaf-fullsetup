// What the assistant's project index reads of a Markdown, R Markdown or Quarto
// document, for the server and the browser: title, headings, labels, citations,
// bibliography files, child documents. Also what it must skip in knitr sources.
//
// The assistant may delete bibliography entries that are not cited, so whenever
// in doubt an entry counts as cited.
//
// One pass, and no regex that can backtrack for long: users choose the text.

import { formatOf } from './file-format.mjs'
import { resolveTypstPath } from './typst-scan.mjs'

const FENCE = /^[ \t>]*(`{3,}(?!`)|~{3,}(?!~))(.*)$/
const ATX = /^ {0,3}(#{1,6})(?=[ \t]|$)/
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/
// A line that is not the text of a paragraph, so no setext underline follows it
const NOT_PARAGRAPH = /^ {0,3}([-*+>|:<#\\]|\d+[.)][ \t])/
// A pandoc key: punctuation only between two letters or digits
const KEY =
  /[\p{L}\p{N}_](?:[\p{L}\p{N}_]|[:.#$%&\-+?<>~/](?=[\p{L}\p{N}_]))*/uy
const BRACED_KEY = /\{([^{}\s]+)\}/uy
const BOOKDOWN_REF = /@ref\(([\p{L}\p{N}_\-.:/]+)\)/uy
const BOOKDOWN_LABEL = /\(\\#([\p{L}\p{N}_\-.:/]+)\)/gu
const ATTRIBUTES = /\{([^{}]*)\}/g
const ID = /^#(\p{L}[\p{L}\p{N}_\-.:]*)$/u
const URL = /https?:\/\/[^\s\])<>"'`]*/g
const WORD_CHAR = /[\p{L}\p{N}_]/u
const QUOTED = /"([^"\\\n]*)"|'([^'\\\n]*)'/g
// A run of letters with "cite" in it, read once and not again from each "cite"
const CODE_CITE =
  /(?<![a-z])(?=[a-z]*cite)[a-z]+\*?(?:\[[^[\]\n]*\])*\{([^{}\n]*)\}/g
const CHILD = /child\s*=\s*(c\([^()]*\)|"[^"]*"|'[^']*')/
const CHUNK_OPTION_LABEL = /label\s*=\s*["']([^"'\n]*)["']/
const CHUNK_COMMENT_LABEL = /^\s*#\|\s*label:\s*([\p{L}\p{N}_\-.:]+)/u
const QUARTO_INCLUDE = /\{\{<\s*include\s+([^\s>]+)\s*>\}\}/
// Quarto's cross reference prefixes: "@fig-x" is a reference, not a citation
const CROSSREF = /^(fig|tbl|sec|eq|lst|thm|lem|cor|prp|cnj|def|exm|exr)-/
// The ids of CSL entries, in JSON or YAML
const CSL_ID =
  /(?:"id"[ \t]*:[ \t]*|^[ \t]*(?:-[ \t]+)?id:[ \t]+)("[^"\n]*"|'[^'\n]*'|[^\s,}\]]+)/gm
// Files that set a bibliography for every document of a Quarto or bookdown project
const PROJECT_SETTINGS = /(^|\/)_(quarto|metadata|bookdown|output)\.ya?ml$/
// Any command with "cite" in its name, and one argument of it
const ANY_CITE = /\\([A-Za-z]*[Cc]ite[A-Za-z]*)\*?/g
const CITE_ARGUMENT = /\s*(?:\[(?:[^[\]]|\[[^[\]]*\])*\]|\([^()]*\)|\{([^{}]*)\})/y

function unquote(value) {
  const text = value.trim()
  const quoted = text.length > 1 && (text[0] === '"' || text[0] === "'")
  return quoted && text.endsWith(text[0]) ? text.slice(1, -1) : text
}

/** The title, bibliography files and nocite of the YAML lines 1 to end - 1. */
function readFrontMatter(lines, end, scan, atSign) {
  let key = null
  for (let index = 1; index < end; index++) {
    const text = lines[index]
    const top = /^([A-Za-z][\w-]*):(.*)$/.exec(text)
    if (top) key = top[1]
    let value = (top ? top[2] : text).trim()
    if (!value) continue
    if (key === 'title') {
      if (!scan.title && !/^[|>][+-]?$/.test(value)) scan.title = unquote(value)
    } else if (key === 'bibliography') {
      if (!top) value = value.startsWith('- ') ? value.slice(2) : ''
      if (value.startsWith('[') && value.endsWith(']')) {
        value = value.slice(1, -1)
      }
      for (const file of value.split(',')) {
        const path = unquote(file)
        if (path) scan.bibliographies.push({ path, line: index + 1 })
      }
    }
    if (key === 'references') {
      scan.inlineReferences = true
      for (const [, id] of text.matchAll(CSL_ID)) {
        scan.entries.push({ key: unquote(id), line: index + 1 })
      }
    }
    atSign(value, index + 1, key !== 'nocite')
  }
}

/** @typedef {{ key: string, line: number }} Named */

export function scanMarkdown(text) {
  /**
   * @type {{
   *   title: string,
   *   headings: { line: number, level: number, title: string, numbered: boolean }[],
   *   labels: Named[],
   *   chunks: Named[],
   *   uses: { key: string, line: number, command: string, loose?: boolean }[],
   *   bibliographies: { path: string, line: number }[],
   *   includes: { path: string, line: number }[],
   *   entries: Named[],
   *   inlineReferences?: boolean,
   *   strings: { value: string, line: number }[],
   *   citesAll: number | null,
   *   prose: string,
   * }}
   */
  const scan = {
    title: '',
    headings: [],
    labels: [],
    chunks: [],
    uses: [],
    bibliographies: [],
    includes: [],
    // Bibliography entries written in the front matter
    entries: [],
    // Code strings that may be keys, as in citet("key") inside a chunk
    strings: [],
    // The line of the first thing that can print or cite any entry
    citesAll: null,
    // The text without its code and comments, line for line, for raw LaTeX
    prose: '',
  }
  const lines = text.split('\n').map(line => line.replace(/\r$/, ''))
  const prose = []

  const doubt = line => {
    scan.citesAll ??= line
  }

  /** Every "@" of a line. A loose use only counts if the key does exist. */
  const atSign = (value, line, loose) => {
    for (let i = value.indexOf('@'); i !== -1; i = value.indexOf('@', i + 1)) {
      const before = i > 0 ? value[i - 1] : ''
      KEY.lastIndex = BRACED_KEY.lastIndex = i + 1
      if (before === '\\') {
        BOOKDOWN_REF.lastIndex = i
        const ref = BOOKDOWN_REF.exec(value)
        if (ref) scan.uses.push({ key: ref[1], line, command: '\\@ref' })
        continue
      }
      const email = before !== '' && WORD_CHAR.test(before)
      if (value[i + 1] === '*') {
        if (!email) doubt(line)
        continue
      }
      const key = BRACED_KEY.exec(value)?.[1] ?? KEY.exec(value)?.[0]
      if (key) {
        scan.uses.push({ key, line, command: '@', loose: loose || email })
        // "_@key_" is emphasis, so the key may end before the underscores
        let end = key.length
        while (key[end - 1] === '_') end--
        if (end < key.length) {
          scan.uses.push({
            key: key.slice(0, end),
            line,
            command: '@',
            loose: true,
          })
        }
      }
    }
  }

  /** Code that runs can print a citation, so it protects the keys it names. */
  const runnable = (code, line) => {
    atSign(code, line, true)
    for (const [, double, single] of code.matchAll(QUOTED)) {
      scan.strings.push({ value: double ?? single, line })
    }
    for (const [, keys] of code.matchAll(CODE_CITE)) {
      for (const key of keys.split(',')) {
        scan.strings.push({ value: key.trim(), line })
      }
    }
  }

  let start = 0
  if (
    lines[0]?.replace(/^\uFEFF/, '').trimEnd() === '---' &&
    lines[1]?.trim()
  ) {
    let end = 1
    while (end < lines.length && !/^(---|\.\.\.)[ \t]*$/.test(lines[end])) end++
    if (end === lines.length) {
      doubt(1)
    } else {
      readFrontMatter(lines, end, scan, atSign)
      start = end + 1
      for (let i = 0; i < start; i++) prose.push('')
    }
  }

  let fence = null
  let comment = false
  // The last line, when a setext underline could make it a heading
  let paragraph = null

  const addChunkLabel = (key, line) => {
    if (key) scan.chunks.push({ key, line })
  }

  const openFence = (marker, info, line) => {
    const header = info.trim()
    fence = { marker, line, raw: /^\{=(la)?tex\}/.test(header), run: false }
    if (header[0] !== '{' || header[1] === '=' || header[1] === '.') return
    const inner = header.slice(1, header.lastIndexOf('}'))
    const engine = /^\s*[A-Za-z][\w.-]*/.exec(inner)
    if (!engine) return
    fence.run = true
    const options = inner.slice(engine[0].length)
    const first = options.replace(/^[\s,]+/, '').split(',')[0].trim()
    addChunkLabel(
      first && !first.includes('=')
        ? first
        : CHUNK_OPTION_LABEL.exec(options)?.[1],
      line
    )
    const child = CHILD.exec(options)
    if (child) {
      for (const [, double, single] of child[1].matchAll(QUOTED)) {
        scan.includes.push({ path: double ?? single, line })
      }
    }
    runnable(options, line)
  }

  /** The line without comments, as shown and also without its inline code. */
  const readInline = (raw, line) => {
    const tokens = [...raw.matchAll(/`+|<!--/g)]
    // for each run of backticks, the next run of the same length
    const closers = new Map()
    const seen = new Map()
    for (let k = tokens.length - 1; k >= 0; k--) {
      const token = tokens[k][0]
      if (token[0] !== '`') continue
      closers.set(k, seen.get(token.length))
      seen.set(token.length, tokens[k])
    }
    let shown = ''
    let bare = ''
    let from = 0
    if (comment) {
      const end = raw.indexOf('-->')
      if (end === -1) return { shown, bare }
      comment = false
      from = end + 3
    }
    for (let k = 0; k < tokens.length; k++) {
      const { 0: token, index } = tokens[k]
      if (index < from) continue
      const gap = raw.slice(from, index)
      if (token === '<!--') {
        shown += gap
        bare += gap
        const end = raw.indexOf('-->', index + 4)
        if (end === -1) {
          comment = line
          return { shown, bare }
        }
        from = end + 3
        continue
      }
      const closer = closers.get(k)
      if (!closer) continue
      const code = raw.slice(index + token.length, closer.index)
      if (/^\{?r[ \t},]/.test(code)) runnable(code, line)
      from = closer.index + token.length
      shown += gap + raw.slice(index, from)
      bare += gap + ' '
    }
    const rest = raw.slice(from)
    return { shown: shown + rest, bare: bare + rest }
  }

  for (let index = start; index < lines.length; index++) {
    const raw = lines[index]
    const line = index + 1
    const marker = comment ? null : FENCE.exec(raw)

    if (fence) {
      if (
        marker &&
        marker[1][0] === fence.marker[0] &&
        marker[1].length >= fence.marker.length &&
        !marker[2].trim()
      ) {
        fence = null
        prose.push('')
        continue
      }
      prose.push(fence.raw ? raw : '')
      if (fence.run) {
        addChunkLabel(CHUNK_COMMENT_LABEL.exec(raw)?.[1], line)
        runnable(raw, line)
      }
      continue
    }
    if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      openFence(marker[1], marker[2], line)
      paragraph = null
      prose.push('')
      continue
    }

    const { shown, bare } = readInline(raw, line)
    prose.push(bare)
    const visible = bare.replace(URL, ' ')

    const atx = ATX.exec(visible)
    const setext = paragraph && SETEXT.exec(visible)
    if (atx || setext) {
      let title = atx ? shown.slice(shown.indexOf(atx[1]) + atx[1].length) : ''
      title = atx ? title.trim() : paragraph.text
      let numbered = true
      if (title.endsWith('}')) {
        const open = title.lastIndexOf('{')
        if (open !== -1 && /^[#.-]/.test(title.slice(open + 1))) {
          numbered = !/(^|[{ ])(-|\.unnumbered)[ }]/.test(title.slice(open))
          title = title.slice(0, open).trim()
        }
      }
      // closing "#"s
      let end = title.length
      while (end > 0 && title[end - 1] === '#') end--
      if (end === 0 || title[end - 1] === ' ') title = title.slice(0, end).trim()
      scan.headings.push({
        line: atx ? line : paragraph.line,
        level: atx ? atx[1].length : setext[1][0] === '=' ? 1 : 2,
        title,
        numbered,
      })
      paragraph = null
    } else {
      paragraph =
        visible.trim() && !NOT_PARAGRAPH.test(visible)
          ? { line, text: shown.trim() }
          : null
    }

    atSign(visible, line, false)
    for (const [, key] of visible.matchAll(BOOKDOWN_LABEL)) {
      scan.labels.push({ key, line })
    }
    for (const [, attributes] of visible.matchAll(ATTRIBUTES)) {
      if (!/^[#. ]/.test(attributes)) continue
      for (const part of attributes.split(/\s+/)) {
        const id = ID.exec(part)
        if (id) scan.labels.push({ key: id[1], line })
      }
    }
    const include = QUARTO_INCLUDE.exec(visible)
    if (include) scan.includes.push({ path: include[1], line })
  }

  if (fence) doubt(fence.line)
  if (comment) doubt(comment)
  scan.prose = prose.join('\n')
  return scan
}

/**
 * Whether a Markdown file is part of the document, not a note beside it such as
 * a README.md: only then do its headings and "@name"s speak for the project.
 */
export function isDocumentMarkdown(path, docs, rootPath) {
  return (
    /\.(rmd|qmd)$/i.test(path) ||
    formatOf(rootPath) === 'markdown' ||
    !Object.keys(docs).some(name =>
      /\.(tex|ltx|latex|rnw|rtex|typ)$/i.test(name)
    )
  )
}

/**
 * A .Rnw or .Rtex source with the R code of its chunks left blank.
 *
 * @param {string} path
 * @param {string} content
 * @returns {string}
 */
export function stripKnitr(path, content) {
  const rtex = /\.rtex$/i.test(path)
  if (!rtex && !/\.rnw$/i.test(path)) return content
  const opens = rtex ? /^\s*%+\s*begin\.rcode/ : /^\s*<<.*>>=/
  const closes = rtex ? /^\s*%+\s*end\.rcode/ : /^\s*@(\s|$)/
  let inside = false
  return content
    .split('\n')
    .map(line => {
      if (inside) {
        inside = !closes.test(line)
        return ''
      }
      inside = opens.test(line)
      return inside ? '' : line
    })
    .join('\n')
}

/**
 * Counts, for entries that no citation was found for, the ones a command the
 * index does not know cites: \citeA, a key list over two lines, \nocite{*}.
 * It only ever adds to entries that would otherwise look unused.
 */
export function addMissedCitations(sources, bibKeys, rawCitations) {
  const uncited = new Set(bibKeys.map(entry => entry.key))
  for (const { key } of rawCitations) uncited.delete(key)
  if (uncited.size === 0) return
  // The first \nocite{*} counts for every entry, so more of them add nothing
  let isAllCounted = false

  for (const { path, source } of sources) {
    const lines = source.split('\n').map(line => line.replace(/(?<!\\)%.*/, ''))
    const text = lines.join('\n')
    let line = 1
    let counted = 0
    for (const match of text.matchAll(ANY_CITE)) {
      for (; counted < match.index; counted++) {
        if (text[counted] === '\n') line++
      }
      const command = match[1]
      let from = match.index + match[0].length
      for (;;) {
        CITE_ARGUMENT.lastIndex = from
        const argument = CITE_ARGUMENT.exec(text)
        if (!argument) break
        from = CITE_ARGUMENT.lastIndex
        for (const part of (argument[1] ?? '').split(',')) {
          const key = part.trim()
          const isAll = key === '*' && command === 'nocite'
          if (isAll && isAllCounted) continue
          isAllCounted ||= isAll
          const keys = isAll ? uncited : [key]
          for (const found of keys) {
            if (uncited.has(found)) {
              rawCitations.push({ key: found, path, line, command })
            }
          }
        }
      }
    }
    // knitr prints what R returns here, a citation included
    lines.forEach((text, index) => {
      if (!text.includes('\\Sexpr')) return
      for (const [, double, single] of text.matchAll(QUOTED)) {
        const key = double ?? single
        if (uncited.has(key)) {
          rawCitations.push({ key, path, line: index + 1, command: 'string' })
        }
      }
    })
  }
}

/**
 * Adds what the project's Markdown files define and use to the lists that the
 * LaTeX and Typst scans filled, and returns the bibliography files they name.
 *
 * "@name" is a cross reference or a bibliography key, so this needs both lists
 * complete.
 */
export function addMarkdownReferences({
  scans,
  docs,
  rootPath,
  labels,
  bibKeys,
  rawRefs,
  rawCitations,
  maxBytes,
}) {
  const bibFiles = []
  let citesAll = null
  let unknownBibliography = false

  const settings = Object.entries(docs)
    .filter(([path, content]) => PROJECT_SETTINGS.test(path) && content.length <= maxBytes)
    .map(([path, content]) => ({
      path,
      scan: scanMarkdown(`---\ntitle:\n${content}\n---`),
    }))
  scans = [...scans, ...settings]

  for (const { path, scan } of scans) {
    if (!scan) {
      citesAll ??= { path, line: 1 }
      continue
    }
    if (scan.citesAll) citesAll ??= { path, line: scan.citesAll }
    for (const { key, line } of scan.labels) labels.push({ key, path, line })
    for (const { key, line } of scan.chunks) {
      if (CROSSREF.test(key)) labels.push({ key, path, line })
    }
    for (const file of scan.bibliographies) {
      bibFiles.push(resolveTypstPath(path, file.path))
    }
    for (const { key, line } of scan.entries) bibKeys.push({ key, path, line })
    if (scan.inlineReferences && scan.entries.length === 0) {
      unknownBibliography = true
    }
  }

  // Pandoc also takes CSL and other formats. Where their ids cannot be read, a
  // key that no .bib file has is not known to be missing
  for (const file of new Set(bibFiles)) {
    if (formatOf(file) === 'bib') continue
    const content = Object.hasOwn(docs, file) ? docs[file] : ''
    const ids =
      /\.(json|ya?ml)$/i.test(file) && content.length <= maxBytes
        ? [...content.matchAll(CSL_ID)]
        : []
    if (ids.length === 0) unknownBibliography = true
    let line = 1
    let counted = 0
    for (const match of ids) {
      for (; counted < match.index; counted++) {
        if (content[counted] === '\n') line++
      }
      bibKeys.push({ key: unquote(match[1]), path: file, line })
    }
  }

  // bookdown refers to the chunk "x" as \@ref(fig:x) or \@ref(tab:x)
  const chunks = new Map()
  for (const { path, scan } of scans) {
    for (const { key, line } of scan?.chunks ?? []) {
      chunks.set(key, { path, line })
    }
  }
  const labelKeys = new Set(labels.map(label => label.key))
  for (const { scan } of scans) {
    for (const { key, command } of scan?.uses ?? []) {
      if (command !== '\\@ref' || labelKeys.has(key)) continue
      const chunk = chunks.get(key.replace(/^(fig|tab):/, ''))
      if (chunk) {
        labels.push({ key, ...chunk })
        labelKeys.add(key)
      }
    }
  }
  const bibKeySet = new Set(bibKeys.map(entry => entry.key))

  for (const { path, scan } of scans) {
    if (!scan) continue
    const ownDocument = isDocumentMarkdown(path, docs, rootPath)
    for (const { key, line, command, loose } of scan.uses) {
      const found = { key, path, line, command }
      if (command === '\\@ref') {
        rawRefs.push(found)
        continue
      }
      const isKey = bibKeySet.has(key)
      const isLabel = labelKeys.has(key)
      // an "@name" in a README is more likely a person than a key
      const unsure = loose || !ownDocument
      const reference = isLabel || (!isKey && !unsure && CROSSREF.test(key))
      if (reference) rawRefs.push(found)
      if (isKey || (!unsure && !reference && !unknownBibliography)) {
        rawCitations.push(found)
      }
    }
    for (const { value, line } of scan.strings) {
      if (bibKeySet.has(value)) {
        rawCitations.push({ key: value, path, line, command: 'string' })
      }
    }
  }

  if (citesAll) {
    for (const key of bibKeySet) {
      rawCitations.push({ key, ...citesAll, command: 'bibliography' })
    }
  }

  return [...new Set(bibFiles)]
}

// A sentence: a capital, six words or more, ending as one, and nothing of code
const SENTENCE = /^\p{Lu}[^=;{}[\]<>`]*[.!?]$/u
const CALL = /[\w.]\(/

/** The executable chunks: the line that opens and the one that closes each. */
function codeChunks(lines) {
  const chunks = []
  let fence = null
  for (const [index, line] of lines.entries()) {
    const marker = FENCE.exec(line)
    if (!marker) continue
    if (!fence) {
      fence = {
        marker: marker[1],
        open: index,
        run: /^\{(?![=.])/.test(marker[2].trim()),
      }
    } else if (
      marker[1][0] === fence.marker[0] &&
      marker[1].length >= fence.marker.length &&
      !marker[2].trim()
    ) {
      chunks.push({ open: fence.open, close: index, run: fence.run })
      fence = null
    }
  }
  return chunks
}

/**
 * Whether an edit of a Markdown file puts a new paragraph or heading inside a
 * code chunk: the line of the file as it is that closes that chunk, else null.
 * A "#" line in a chunk is a comment, so it is a heading only when it has two
 * or more "#", is set off by a blank line and no code follows it.
 */
export function proseInChunk(before, after) {
  const old = before.split('\n')
  const had = new Set(old.map(line => line.trim()))
  const lines = after.split('\n')
  const closes = codeChunks(old)
  for (const [position, chunk] of codeChunks(lines).entries()) {
    if (!chunk.run) continue
    let quotes = 0
    let lastText = chunk.close - 1
    while (lastText > chunk.open && !lines[lastText].trim()) lastText--
    for (let index = chunk.open + 1; index < chunk.close; index++) {
      const text = lines[index].trim()
      const inString = quotes % 2 === 1
      if (!text.startsWith('#')) quotes += text.match(/(?<!\\)["']/g)?.length ?? 0
      if (inString || had.has(text)) continue
      const isParagraph =
        SENTENCE.test(text) && text.split(/\s+/).length >= 6 && !CALL.test(text)
      const isHeading =
        /^#{2,6} \p{Lu}/u.test(text) &&
        !lines[index - 1].trim() &&
        index === lastText
      if (isParagraph || isHeading) {
        const close = closes[position]?.close
        return close === undefined ? null : { close: close + 1 }
      }
    }
  }
  return null
}

export function proseInChunkError(path, { close }) {
  return `That edit puts Markdown text inside a code chunk of ${path}. The chunk closes on line ${close}: insert the text after that closing fence, from line ${close + 1}, not before it.`
}

/**
 * The bibliography keys nothing cites and the labels nothing refers to, from
 * the lists of extractReferences. \nocite is already among the citations.
 */
export function unusedReferences({ labels, refs, citations, bibKeys }) {
  const unused = (defined, uses) => {
    const used = new Set(uses.map(use => use.key))
    return [...new Set(defined.map(entry => entry.key))].filter(
      key => !used.has(key)
    )
  }
  return {
    uncitedBibKeys: unused(bibKeys, citations),
    unusedLabels: unused(labels, refs),
  }
}
