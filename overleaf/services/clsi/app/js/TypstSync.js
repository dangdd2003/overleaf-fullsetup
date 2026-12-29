import Path from 'node:path'
import Errors from './Errors.js'
import LatexRunner from './LatexRunner.js'
import { readUntrusted, walk } from './UntrustedFiles.js'

// Typst has no SyncTeX. A copy of the project gets an invisible mark at the end
// of its lines of text, and Typst says where each mark ends up. That takes as
// long as a compile, so it is done at the first jump after one, and kept.

const MAX_PROJECTS = 100
const MAX_FILE_SIZE = 1024 * 1024
const MAX_LINES = 131000
// In points. A mark has the baseline of its line, or the top of what follows
const LINE_HEIGHT = 13
const BELOW_BASELINE = 3
const HEADING_HEIGHT = 12

const IDENTIFIER = /[\p{L}_][\p{L}\p{N}_-]*/uy
const FIELD = /\.[\p{L}_]/uy
const HEADING = /=+(?=[ \t]|$)/my
const STATEMENT = /^(let|set|show|import|include|if|for|while|return|context)$/
const BLOCK_STATEMENT = /^(if|for|while|context)$/

// compile name -> { mainFile, version, marks }, the last used at the end
const projects = new Map()

function matchAt(regex, text, index) {
  regex.lastIndex = index
  return regex.exec(text)?.[0]
}

/**
 * Where marks can go: after lines that end in text, as a mark in code is an
 * error. One pass, as users choose the text.
 *
 * @param {string} text
 * @param {boolean} inBlocks also in [content blocks]. A function that looks into
 *   its content can fail on a mark
 * @return {string} for each line "1", "h" for a heading, or "0" for no mark
 */
function findMarks(text, inBlocks) {
  let found = ''
  const stack = [{ type: 'markup', brackets: 0 }]
  let i = 0
  let isBlank = true
  let headingDepth = 0

  const top = () => stack[stack.length - 1]
  const closed = () => {
    if (top().block) top().done = true
  }
  // Goes to `end` over text that holds nothing
  const skipTo = end => {
    if (end === -1) end = text.length
    for (; i < end; i++) if (text[i] === '\n') found += '0'
  }
  const endLine = () => {
    const isText =
      top().type === 'markup' ||
      (top().type === 'chain' && stack[stack.length - 2].type === 'markup')
    while (top().type === 'chain' || top().type === 'line') stack.pop()
    const isHeading = headingDepth === stack.length
    const canMark =
      isText &&
      !isBlank &&
      (inBlocks || stack.length === 1) &&
      // a label belongs to what is before it, which must not be the mark
      !/^\s*</.test(text.slice(i + 1, i + 200))
    found += !canMark ? '0' : isHeading ? 'h' : '1'
    if (isHeading) headingDepth = 0
    isBlank = true
  }
  const skipComment = () => {
    if (text[i + 1] === '/') return skipTo(text.indexOf('\n', i))
    const tokens = /\/\*|\*\//g
    tokens.lastIndex = i
    let depth = 0
    let match
    while ((match = tokens.exec(text))) {
      depth += match[0] === '/*' ? 1 : -1
      if (depth === 0) return skipTo(tokens.lastIndex)
    }
    skipTo(-1)
  }
  const skipRaw = () => {
    const fence = matchAt(/`+/y, text, i)
    if (fence.length === 2) return skipTo(i + 2) // empty raw text
    const end = text.indexOf(fence, i + fence.length)
    skipTo(end === -1 ? -1 : end + fence.length)
  }
  const skipString = () => {
    let end = i + 1
    while (end < text.length && text[end] !== '"') {
      end += text[end] === '\\' ? 2 : 1
    }
    skipTo(Math.min(end + 1, text.length))
  }

  while (i < text.length) {
    const char = text[i]
    const frame = top()
    if (char === '\n') {
      if (frame.type === 'code' || frame.type === 'math') found += '0'
      else endLine()
      i++
      continue
    }
    if (/\s/.test(char)) {
      if (frame.type === 'chain') stack.pop()
      i++
      continue
    }
    // not the "//" of a link
    if (char === '/' && /[/*]/.test(text[i + 1]) && text[i - 1] !== ':') {
      skipComment()
      continue
    }
    const startsLine = isBlank
    isBlank = false
    if (char === '`') {
      skipRaw()
      continue
    }

    if (frame.type === 'markup' || frame.type === 'math') {
      if (char === '\\') {
        i += text[i + 1] === '\n' ? 1 : 2
      } else if (char === '#') {
        i++
        const word = matchAt(IDENTIFIER, text, i)
        if (word && STATEMENT.test(word)) {
          stack.push({ type: 'line', block: BLOCK_STATEMENT.test(word) })
          i += word.length
        } else if (word || text[i] === '(' || text[i] === '[') {
          stack.push({ type: 'chain' })
          i += word?.length ?? 0
        } else if (text[i] === '{') {
          stack.push({ type: 'code', close: '}' })
          i++
        } else if (text[i] === '"') {
          skipString()
        }
      } else if (char === '$') {
        if (frame.type === 'math') stack.pop()
        else stack.push({ type: 'math' })
        i++
      } else if (frame.type === 'math') {
        if (char === '"') skipString()
        else i++
      } else if (char === '[') {
        frame.brackets++
        i++
      } else if (char === ']') {
        if (frame.brackets > 0) {
          frame.brackets--
        } else if (stack.length > 1) {
          stack.pop()
          closed()
        }
        i++
      } else if (startsLine && char === '=' && matchAt(HEADING, text, i)) {
        headingDepth = stack.length
        i = HEADING.lastIndex
      } else {
        i++
      }
      continue
    }

    const word = matchAt(IDENTIFIER, text, i)
    if (frame.type === 'line' && frame.done) {
      // an #if or #for ends with its last block
      if (word !== 'else' && !'.[{'.includes(char)) {
        stack.pop()
        continue
      }
      frame.done = false
    }
    if (
      frame.type === 'chain' &&
      !'(['.includes(char) &&
      matchAt(FIELD, text, i) === undefined
    ) {
      stack.pop()
      continue
    }
    if (word) {
      i += word.length
    } else if (char === '"') {
      skipString()
    } else if (char === '(' || char === '{') {
      stack.push({ type: 'code', close: char === '(' ? ')' : '}' })
      i++
    } else if (char === '[') {
      stack.push({ type: 'markup', brackets: 0 })
      isBlank = true
      i++
    } else if (char === '$') {
      stack.push({ type: 'math' })
      i++
    } else if (frame.type === 'code' && char === frame.close) {
      stack.pop()
      if (char === '}') closed()
      i++
    } else if (frame.type === 'line' && (char === ';' || char === ']')) {
      // the "]" closes the content block around the statement
      stack.pop()
      if (char === ';') i++
    } else if (frame.type === 'chain') {
      i += 1 + matchAt(IDENTIFIER, text, i + 1).length
    } else {
      i++
    }
  }
  endLine()
  return found
}

// A mark is metadata with the number of the file and the line. It goes on a line
// of its own after a heading, whose text is also in the outline
const AWK = `
{
  printf "%s", $0
  kind = substr(marks, NR, 1)
  if (kind != "0") {
    before = kind == "h" ? "\\n" : $0 ~ /(\\\\|https?:\\/\\/[^ ]*)$/ ? " " : ""
    printf "%s#metadata((%d, %d))<__sync>", before, file, NR
  }
  printf "\\n"
}`

// For <folder> <Typst version> <awk program> <main file> and then <file> <marks>
// of each file. The copy has links in place of all other files.
const SCRIPT = [
  'cd "$0" || exit',
  'export TYPST_VERSION="$1"',
  LatexRunner.TYPST_SETUP,
  'copy=$(mktemp -d) || exit',
  'trap \'rm -rf "$copy"; [ -z "$!" ] || kill $!\' EXIT',
  'program=$2 main=$3 number=0',
  'shift 3',
  'while [ $# -gt 0 ]; do mkdir -p "$copy/$(dirname "./$1")" && ' +
    'awk -v file=$number -v marks="$2" "$program" "./$1" >"$copy/$1"; ' +
    'number=$((number + 1)); shift 2; done',
  'cp -rsn "$PWD/." "$copy/" 2>/dev/null',
  'printf %s "$main" >"$copy/output.sync.typ"',
  '"$typst" query --root "$copy" --font-path "$PWD" --field value -- "$copy/output.sync.typ" "<__sync-all>"',
  'exit 0',
].join('\n')

// Includes the document and collects where its marks are. Typst 0.8 has no way to
// return them
function mainSource(mainFile, version) {
  const path = mainFile.replace(/[\\"]/g, '\\$&')
  const [major, minor] = (version ?? '1.0').split('.').map(Number)
  const include = `#include "/${path}"\n`
  const collect = marks =>
    `${marks}.map(m => { let p = m.location().position(); (..m.value, p.page, p.x / 1pt, p.y / 1pt) })`
  return major === 0 && minor < 11
    ? `${include}#locate(loc => [#metadata(${collect('query(<__sync>, loc)')})<__sync-all>])`
    : `${include}#context [#metadata(${collect('query(<__sync>)')})<__sync-all>]`
}

async function readSources(directory) {
  const sources = []
  try {
    await walk(directory, async (file, entry, usePath) => {
      if (!entry.isFile() || !/\.typ$/i.test(entry.name)) return
      // not one that is too large, or not a file any more
      const content = await readUntrusted(usePath, MAX_FILE_SIZE).catch(
        () => null
      )
      if (!content) return
      const text = content.toString('utf8')
      // awk would leave the "\r" before the mark, which is a line break too
      if (text.includes('\r')) return
      // the marks, one for each line, have to fit in an argument: at most 128 KiB
      if (text.split('\n', MAX_LINES + 1).length > MAX_LINES) return
      sources.push({ file, text })
    })
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    throw new Errors.NotFoundError('the project was cleared')
  }
  return sources
}

async function locateMarks({ mainFile, version }, directory, run) {
  const sources = await readSources(directory)
  for (const inBlocks of [true, false]) {
    const kinds = sources.map(({ text }) => findMarks(text, inBlocks))
    const { stdout } = await run([
      ...['sh', '-c', SCRIPT, '$COMPILE_DIR', version ?? '', AWK],
      mainSource(mainFile, version),
      ...sources.flatMap(({ file }, i) => [file, kinds[i]]),
    ])
    let found
    try {
      found = JSON.parse(stdout)[0]
    } catch {
      // an error in the document, or one that the marks made
    }
    if (!found?.length) continue
    let column
    let previous
    return found.map(([number, line, page, x, y]) => {
      // Going up the page starts a column, or goes back from a footnote
      if (previous?.page !== page || y < previous.y - BELOW_BASELINE) {
        column = { left: x, right: x }
      }
      column.left = Math.min(column.left, x)
      column.right = Math.max(column.right, x)
      const isHeading = kinds[number][line - 1] === 'h'
      const { file } = sources[number]
      previous = { file, line, page, x, y, isHeading, column }
      return previous
    })
  }
  throw new Errors.NotFoundError('no positions in the Typst document')
}

/** Notes what a compile ran, for the jumps after it. */
function remember(compileName, { compiler, rootResourcePath, typstVersion }) {
  projects.delete(compileName)
  if (compiler !== 'typst') return
  projects.set(compileName, {
    mainFile: rootResourcePath,
    version: typstVersion,
  })
  if (projects.size > MAX_PROJECTS)
    projects.delete(projects.keys().next().value)
}

/** Whether the last compile of the project was with Typst. */
function has(compileName) {
  return projects.has(compileName)
}

async function getMarks(compileName, directory, run) {
  const project = projects.get(compileName)
  projects.delete(compileName)
  projects.set(compileName, project)
  // jumps at the same time share one run
  project.marks ??= locateMarks(project, directory, run)
  try {
    return await project.marks
  } catch (err) {
    project.marks = undefined
    throw err
  }
}

/** Where a line of code is in the PDF, in the form of SyncTeX. */
async function fromCode(compileName, directory, run, file, line) {
  const marks = await getMarks(compileName, directory, run)
  const path = Path.normalize(file)
  let index = -1
  marks.forEach((mark, i) => {
    if (mark.file !== path) return
    const best = marks[index]
    // The mark of this line, of the next one that has any, or the last one. The
    // text of an outline comes before the same text in the document
    if (
      !best ||
      (best.line < line && mark.line >= best.line) ||
      (mark.line >= line && mark.line <= best.line)
    ) {
      index = i
    }
  })
  if (index === -1) return []
  const { page, y, isHeading, column } = marks[index]
  const before = marks[index - 1]
  let top = y
  if (isHeading) {
    top -= HEADING_HEIGHT
  } else if (before?.column === column && before.y < y) {
    // from the line where the code before it ends
    top = Math.max(before.y, y - 10 * LINE_HEIGHT)
  }
  return [
    {
      page,
      h: column.left,
      v: top,
      width: Math.max(column.right - column.left, 150),
      height: isHeading ? LINE_HEIGHT : y - top + LINE_HEIGHT,
    },
  ]
}

/** Which line of code made a place in the PDF, in the form of SyncTeX. */
async function fromPdf(compileName, directory, run, page, h, v) {
  const marks = await getMarks(compileName, directory, run)
  let best
  for (const mark of marks) {
    if (mark.page !== page) continue
    const { x, y, isHeading, column } = mark
    // The nearest mark after the place, as a mark is at the end of its code
    if (y < v - (isHeading ? 0 : BELOW_BASELINE)) continue
    // Text to the right of a mark is from the code after it. Newer versions of
    // Typst put the mark at the end of a paragraph at the start of its last line
    if (y < v + LINE_HEIGHT - BELOW_BASELINE && x < h && x > column.left + 1) {
      continue
    }
    const aside = column.left > h + LINE_HEIGHT ? 1000 : (h - column.left) / 2
    const distance = y - v + aside
    if (!best || distance < best.distance) best = { distance, mark }
  }
  // What is below the last mark of a page goes on after it
  const mark =
    best?.mark ??
    marks.find(mark => mark.page > page) ??
    marks[marks.length - 1]
  return [{ file: mark.file, line: mark.line, column: 0 }]
}

export default {
  findMarks,
  fromCode,
  fromPdf,
  has,
  remember,
}
