// What the assistant's project index reads of a Typst document, for the server
// and the browser: headings, labels, citations, bibliography files, includes.
//
// The assistant may delete bibliography entries that are not cited, so whenever
// in doubt an entry counts as cited.
//
// One pass, and no regex that can backtrack for long: users choose the text.

const IDENTIFIER = /[\p{L}_][\p{L}\p{N}_-]*/uy
const LABEL = /<([\p{L}\p{N}_\-.:]+)>/uy
const REFERENCE = /@([\p{L}\p{N}_\-.:]+)/uy
const LINK = /https?:\/\/[^\s\])<>"`]*/y
const HEADING = /=+(?=[ \t\r\n]|$)/y
const BACKTICKS = /`+/y
const WORD_CHAR = /[\p{L}\p{N}_]/u
const STATEMENT = /^(let|set|show|import|include|if|for|while|return|context)$/
const BLOCK_STATEMENT = /^(if|for|while|context)$/
const BIBLIOGRAPHY_CALL = /^(std\.)?bibliography(\.with)?$/
const BIBLIOGRAPHY_FILE = /\.(bib|ya?ml)$/i
// The key that cite() or ref() is given, when it can be read from the source
const STATIC_KEY =
  /\s*(?:<[\p{L}\p{N}_\-.:]+>|label\(\s*"(?:[^"\\\n]|\\.)*"\s*\))/uy
const FULL_FALSE = /\s*:\s*false(?![\p{L}\p{N}_-])/uy
const COLON = /\s*:/y
const PACKAGE = /^@([\w-]+)\/([\w-]+):([\w.+-]+)$/

function at(re, text, index) {
  re.lastIndex = index
  return re.exec(text)
}

/** A trailing "." or ":" is punctuation, not part of the name. */
function trimName(name) {
  let end = name.length
  while (end > 0 && (name[end - 1] === '.' || name[end - 1] === ':')) end--
  return name.slice(0, end)
}

export function scanTypst(text) {
  const headings = []
  const labels = []
  const uses = []
  const bibliographies = []
  const includes = []
  const definitions = []
  const packages = []
  let hasTitle = false
  // Code strings that may be keys, as in #citet("key") from a package
  const strings = []
  // The line of the first thing that can print or cite any entry
  let citesAll = null
  // A bibliography whose files cannot be read from the source
  let unknownBibliography = false

  const stack = [{ type: 'markup', brackets: 0 }]
  // Where the stack has its outermost #show, if that frame is one still
  let showAt = -1
  const length = text.length
  let i = 0
  let line = 1
  let lineStart = true
  let heading = null
  // In code: the name a "(" would call, and the keyword before it
  let name = null
  let nameEnd = -1
  let previousWord = null
  let wantsPath = false
  let unterminated = false
  let newline = text.indexOf('\n')

  const top = () => stack[stack.length - 1]
  const doubt = () => {
    citesAll ??= line
  }
  const use = (key, command, loose = false) => {
    if (key) uses.push({ key, line, command, loose })
  }

  /** Moves to `end` over text that holds nothing, counting its lines. */
  const skip = end => {
    // searched from where the last search ended, so that the pass stays linear
    if (newline !== -1 && newline < i) newline = text.indexOf('\n', i)
    while (newline !== -1 && newline < end) {
      line++
      newline = text.indexOf('\n', newline + 1)
    }
    i = end
  }

  const closeHeading = end => {
    if (!heading) return
    let title = (heading.title + text.slice(heading.from, end)).trim()
    const open = title.lastIndexOf('<')
    // without the trailing <label>
    if (
      title.endsWith('>') &&
      at(LABEL, title, open)?.[0] === title.slice(open)
    ) {
      title = title.slice(0, open).trim()
    }
    headings.push({ line: heading.line, level: heading.level, title })
    heading = null
  }

  const skipComment = () => {
    const start = i
    let end
    if (text[i + 1] === '/') {
      end = text.indexOf('\n', i)
      if (end === -1) end = length
    } else {
      let depth = 1
      end = i + 2
      while (end < length && depth > 0) {
        if (text[end] === '*' && text[end + 1] === '/') {
          depth--
          end += 2
        } else if (text[end] === '/' && text[end + 1] === '*') {
          depth++
          end += 2
        } else {
          end++
        }
      }
      if (depth > 0) unterminated = true
    }
    if (heading) {
      heading.title += text.slice(heading.from, start)
      heading.from = end
    }
    skip(end)
  }

  const skipRaw = () => {
    const fence = at(BACKTICKS, text, i)[0]
    // two backticks are empty raw text
    if (fence.length === 2) {
      i += 2
      return
    }
    const close = text.indexOf(fence, i + fence.length)
    if (close === -1) unterminated = true
    skip(close === -1 ? length : close + fence.length)
  }

  const readString = () => {
    let end = i + 1
    while (end < length && text[end] !== '"') {
      end += text[end] === '\\' ? 2 : 1
    }
    if (end >= length) unterminated = true
    const value = text.slice(i + 1, Math.min(end, length))
    skip(Math.min(end + 1, length))
    return value
  }

  const popLineFrames = () => {
    while (top().type === 'line' || top().type === 'chain') stack.pop()
  }

  /** After a "]" or "}": an #if or #for may end with this block. */
  const closed = () => {
    if (top().block) top().done = true
  }

  const hashExpression = () => {
    i++
    name = null
    previousWord = null
    const word = at(IDENTIFIER, text, i)?.[0]
    if (word && STATEMENT.test(word)) {
      if (word === 'show' && !stack[showAt]?.show) showAt = stack.length
      stack.push({
        type: 'line',
        block: BLOCK_STATEMENT.test(word),
        show: word === 'show',
      })
      if (word === 'let') definitions.push({ line })
    } else if (word || text[i] === '(' || text[i] === '[') {
      stack.push({ type: 'chain' })
    } else if (text[i] === '{') {
      stack.push({ type: 'code', close: '}' })
      i++
    }
  }

  const openCall = () => {
    const parent = top()
    const call = name !== null && nameEnd === i ? name : null
    const frame = {
      type: 'code',
      close: ')',
      call,
      parentCall: parent.call ?? null,
      // #label("x") in markup attaches a label
      definesLabel: parent.type === 'chain' && call === 'label',
      // a list of files inside bibliography(...)
      bibliography: call === null ? (parent.bibliography ?? null) : null,
    }
    const rule = previousWord === 'set' || previousWord === 'let'
    // where a "title:" argument titles the document
    frame.titles =
      (call === 'document' && previousWord === 'set') ||
      Boolean(call?.endsWith('.with') && stack[showAt]?.show)
    if (call !== null && BIBLIOGRAPHY_CALL.test(call)) {
      frame.bibliography = {
        line,
        files: 0,
        rule: rule || call.endsWith('.with'),
      }
    } else if ((call === 'cite' || call === 'ref') && !rule) {
      if (!at(STATIC_KEY, text, i + 1)) doubt()
    } else if (call === 'eval') {
      doubt()
    }
    stack.push(frame)
    name = null
    i++
  }

  while (i < length) {
    const char = text[i]
    const frame = top()

    if (char === '\n') {
      closeHeading(i)
      popLineFrames()
      line++
      i++
      lineStart = true
      continue
    }
    if (char === ' ' || char === '\t' || char === '\r') {
      // "#name (…)" is not a call: the parenthesis is prose
      if (frame.type === 'chain') stack.pop()
      i++
      continue
    }
    if (char === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      skipComment()
      continue
    }
    if (char === '`') {
      skipRaw()
      lineStart = false
      continue
    }

    if (frame.type === 'markup' || frame.type === 'math') {
      const startsLine = lineStart
      lineStart = false
      if (char === '\\') {
        i += text[i + 1] === '\n' ? 1 : 2
      } else if (char === '#') {
        hashExpression()
      } else if (char === '@') {
        const found = at(REFERENCE, text, i)
        if (found) {
          // a@b.com is an address, but it counts if "b.com" does exist
          const email = i > 0 && WORD_CHAR.test(text[i - 1])
          use(trimName(found[1]), '@', email || frame.type === 'math')
          i += found[0].length
        } else {
          i++
        }
      } else if (frame.type === 'math') {
        if (char === '$') stack.pop()
        if (char === '"') readString()
        else i++
      } else if (char === '<') {
        const found = at(LABEL, text, i)
        if (found) {
          labels.push({ key: found[1], line })
          i += found[0].length
        } else {
          i++
        }
      } else if (char === '$') {
        stack.push({ type: 'math' })
        i++
      } else if (char === 'h' && at(LINK, text, i)) {
        i = LINK.lastIndex
      } else if (char === '[') {
        frame.brackets++
        i++
      } else if (char === ']') {
        if (frame.brackets > 0) {
          frame.brackets--
        } else if (stack.length > 1) {
          closeHeading(i)
          stack.pop()
          closed()
        }
        i++
      } else if (
        char === '=' &&
        startsLine &&
        !heading &&
        at(HEADING, text, i)
      ) {
        const level = HEADING.lastIndex - i
        heading = { line, level, from: HEADING.lastIndex, title: '' }
        i = HEADING.lastIndex
      } else {
        i++
      }
      continue
    }

    // Code: a (…) or {…} frame, the rest of a #statement line, or a #name chain
    const word = at(IDENTIFIER, text, i)?.[0]
    if (frame.type === 'line' && frame.done) {
      if (word !== 'else' && !'.[{'.includes(char)) {
        stack.pop()
        continue
      }
      frame.done = false
    }
    if (
      frame.type === 'chain' &&
      !word &&
      char !== '(' &&
      char !== '[' &&
      !(char === '.' && nameEnd === i && at(IDENTIFIER, text, i + 1))
    ) {
      stack.pop()
      continue
    }

    if (word) {
      const dotted = text[i - 1] === '.' && nameEnd === i - 1 && name !== null
      previousWord = dotted ? previousWord : name
      name = dotted ? `${name}.${word}` : word
      i += word.length
      nameEnd = i
      wantsPath = word === 'include' || word === 'import'
      if (frame.bibliography && word === 'full' && at(COLON, text, i)) {
        if (!at(FULL_FALSE, text, i)) doubt()
      }
      if (frame.titles && word === 'title' && at(COLON, text, i)) {
        hasTitle = true
      }
      // keys.map(cite)
      if (word === 'cite' && frame.call?.endsWith('.map')) doubt()
      continue
    }

    const path = wantsPath
    wantsPath = false
    if (char === '"') {
      const startLine = line
      const value = readString()
      if (path && !value.startsWith('@')) {
        includes.push({ path: value, line: startLine })
      } else if (path && PACKAGE.test(value)) {
        const [, space, id, version] = PACKAGE.exec(value)
        const full = space === 'preview' ? id : `@${space}/${id}`
        packages.push({ name: full, version, line: startLine })
      } else if (frame.call === 'label') {
        const parent = frame.parentCall
        if (frame.definesLabel) labels.push({ key: value, line: startLine })
        else
          use(value, parent === 'cite' || parent === 'ref' ? parent : 'label')
      } else if (frame.bibliography && BIBLIOGRAPHY_FILE.test(value)) {
        frame.bibliography.files++
        bibliographies.push({ path: value, line: startLine })
      } else {
        strings.push({ value, line: startLine })
      }
    } else if (char === '<') {
      const found = at(LABEL, text, i)
      if (found) {
        const call = frame.call
        use(found[1], call === 'cite' || call === 'ref' ? call : 'label')
        i += found[0].length
      } else {
        i++
      }
    } else if (char === '@') {
      // not Typst code: most likely the text was read wrongly
      const found = at(REFERENCE, text, i)
      if (found) use(trimName(found[1]), '@', true)
      i += found ? found[0].length : 1
    } else if (char === '(') {
      openCall()
    } else if (char === '{') {
      stack.push({ type: 'code', close: '}' })
      i++
    } else if (char === '[') {
      stack.push({ type: 'markup', brackets: 0 })
      lineStart = true
      i++
    } else if (char === '$') {
      stack.push({ type: 'math' })
      i++
    } else if (frame.type === 'code' && char === frame.close) {
      stack.pop()
      if (char === '}') closed()
      const { bibliography } = frame
      if (frame.call !== null && bibliography && !bibliography.rule) {
        if (bibliography.files === 0) unknownBibliography = true
      }
      i++
    } else if (frame.type === 'line' && (char === ';' || char === ']')) {
      // the "]" closes the content block around the statement
      stack.pop()
      if (char === ';') i++
    } else if (char === '.' && text[i + 1] === '.') {
      if (frame.bibliography) doubt()
      i += 2
    } else {
      i++
    }
  }

  closeHeading(length)
  popLineFrames()
  if (unterminated || stack.length > 1) doubt()

  return {
    headings,
    labels,
    uses,
    bibliographies,
    includes,
    definitions,
    packages,
    hasTitle,
    strings,
    citesAll,
    unknownBibliography,
  }
}

export const isTypstPath = path => /\.typ$/i.test(path)

/** A path as Typst reads it: from the file's folder, or from the project root. */
export function resolveTypstPath(from, target) {
  const parts = target.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const part of target.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

/** The keys of a Hayagriva file: its top-level mapping keys. */
function hayagrivaKeys(content) {
  const keys = []
  content.split('\n').forEach((rawLine, index) => {
    const text = rawLine.trimEnd()
    if (!text.endsWith(':') || /^[\s#-]/.test(text)) return
    let key = text.slice(0, -1)
    if (key[0] === '"' || key[0] === "'") key = key.slice(1, -1)
    keys.push({ key, line: index + 1 })
  })
  return keys
}

/**
 * Adds what the project's .typ files define and use to the lists that the LaTeX
 * scan filled, and returns the bibliography files they name.
 *
 * "@name" is a label or a bibliography key, so this needs both lists complete.
 * `read` scans one file; a caller that remembers scans passes its own.
 */
export function addTypstReferences({
  docs,
  maxBytes,
  labels,
  bibKeys,
  rawRefs,
  rawCitations,
  read = scanTypst,
}) {
  const scans = []
  const bibFiles = new Set()
  let citesAll = null
  let unknownBibliography = false

  for (const [path, content] of Object.entries(docs)) {
    if (!isTypstPath(path)) continue
    if (content.length > maxBytes) {
      citesAll ??= { path, line: 1 }
      unknownBibliography = true
      continue
    }
    const scan = read(content)
    scans.push({ path, scan })
    if (scan.citesAll) citesAll ??= { path, line: scan.citesAll }
    unknownBibliography ||= scan.unknownBibliography
    for (const { key, line } of scan.labels) labels.push({ key, path, line })
    for (const file of scan.bibliographies) {
      bibFiles.add(resolveTypstPath(path, file.path))
    }
  }

  for (const file of bibFiles) {
    const content = Object.hasOwn(docs, file) ? docs[file] : null
    if (content === null || content.length > maxBytes) {
      unknownBibliography = true
    } else if (!file.endsWith('.bib')) {
      for (const { key, line } of hayagrivaKeys(content)) {
        bibKeys.push({ key, path: file, line })
      }
    }
  }

  const labelKeys = new Set(labels.map(label => label.key))
  const bibKeySet = new Set(bibKeys.map(entry => entry.key))

  for (const { path, scan } of scans) {
    for (const { key, line, command, loose } of scan.uses) {
      const found = { key, path, line, command }
      const isKey = bibKeySet.has(key)
      const isLabel = labelKeys.has(key)
      if (command === 'cite' || isKey) rawCitations.push(found)
      if (command === 'cite') continue
      const missing =
        !isKey &&
        !loose &&
        (command === 'ref' || (command === '@' && !unknownBibliography))
      if (isLabel || missing) rawRefs.push(found)
    }
    // A package may take keys as plain strings, also several in one. This only
    // protects entries: nothing is added for text that is not a known key
    for (const { value, line } of scan.strings) {
      for (const key of new Set([value, ...value.split(/[,\s]+/)])) {
        if (bibKeySet.has(key)) {
          rawCitations.push({ key, path, line, command: 'string' })
        }
      }
    }
    // A label cannot share its name with an entry: count it, in case the
    // "<name>" was in code that was read as markup
    for (const { key, line } of scan.labels) {
      if (bibKeySet.has(key)) {
        rawCitations.push({ key, path, line, command: 'label' })
      }
    }
  }

  if (citesAll) {
    for (const key of bibKeySet) {
      rawCitations.push({ key, ...citesAll, command: 'bibliography' })
    }
  }

  return [...bibFiles]
}
