// Headings and includes of Typst and Markdown documents, shaped like
// parseSections and parseIncludes. Linear time, since users choose the text.

// The module has no imports, and every build of this service ships web with it.
import { scanTypst } from '../../../web/modules/ai-assist/shared/typst-scan.mjs'
import { withEndLines } from './latexSectionParser.js'

const heading = (level, title, startLine) => ({
  level,
  name: 'heading',
  title,
  startLine,
  starred: false,
})

/** @param {string} text */
export function parseTypstOutline(text) {
  const source = String(text ?? '')
  const lines = source.split('\n')
  const { headings, includes } = scanTypst(source)
  // Each line is read once, however many paths are on it
  const includeLines = new Set()
  lines.forEach((text, i) => {
    if (/\binclude\b/.test(text)) includeLines.add(i + 1)
  })
  return {
    sections: withEndLines(
      headings.map(({ level, title, line }) => heading(level, title, line)),
      lines.length
    ),
    // the scan also lists #import, which adds no content to the document
    includes: includes
      .filter(({ line }) => includeLines.has(line))
      .map(({ path, line }) => ({ command: 'include', path, line })),
  }
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const ATX = /^ {0,3}(#{1,6})(?=[ \t]|$)/
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/
/** Lines that a setext underline cannot turn into a heading. */
const NOT_PARAGRAPH = /^(?: {4}|\t| {0,3}(?:[>|]|[-+*][ \t]|\d+[.)][ \t]))/

/** The heading text without its closing run of "#". */
function atxTitle(rest) {
  const title = rest.trim()
  let end = title.length
  while (end > 0 && title[end - 1] === '#') end--
  if (end === title.length) return title
  if (end > 0 && title[end - 1] !== ' ' && title[end - 1] !== '\t') return title
  return title.slice(0, end).trim()
}

/** The index of the first line after the YAML front matter, or 0. */
function bodyStart(lines) {
  if (lines[0]?.trimEnd() !== '---') return 0
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trimEnd()
    if (line === '---' || line === '...') return i + 1
  }
  return 0
}

/** @param {string} text */
export function parseMarkdownOutline(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const sections = []
  let fence = null
  let comment = false
  // the line a setext underline would make a heading of
  let paragraph = null
  for (let i = bodyStart(lines); i < lines.length; i++) {
    const line = lines[i]
    if (fence) {
      const close = FENCE.exec(line)?.[1]
      if (close?.startsWith(fence) && line.trim() === close) fence = null
      continue
    }
    if (comment) {
      comment = !line.includes('-->')
      continue
    }
    const open = FENCE.exec(line)?.[1]
    const atx = ATX.exec(line)
    if (open) {
      fence = open
      paragraph = null
    } else if (line.trimStart().startsWith('<!--')) {
      comment = !line.includes('-->')
      paragraph = null
    } else if (atx) {
      const title = atxTitle(line.slice(atx[0].length))
      sections.push(heading(atx[1].length, title, i + 1))
      paragraph = null
    } else if (paragraph && SETEXT.test(line)) {
      const level = line.includes('=') ? 1 : 2
      sections.push(heading(level, paragraph.title, paragraph.line))
      paragraph = null
    } else if (line.trim() && !NOT_PARAGRAPH.test(line)) {
      // a setext heading may run over several lines
      paragraph = paragraph
        ? { ...paragraph, title: `${paragraph.title} ${line.trim()}` }
        : { line: i + 1, title: line.trim() }
    } else {
      paragraph = null
    }
  }
  return { sections: withEndLines(sections, lines.length), includes: [] }
}
