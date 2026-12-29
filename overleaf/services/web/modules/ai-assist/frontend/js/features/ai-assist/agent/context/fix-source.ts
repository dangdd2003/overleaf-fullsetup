import { formatOf } from '../../../../../../shared/file-format.mjs'
import { escapeAttribute, neutraliseClosingTags } from './escape'

/**
 * The code a fix run is handed up front.
 *
 * A compile entry points at one or two lines, not at a project. Sending those
 * lines with the entry — plus the preamble, because the single most common
 * LaTeX fix is a `\usepackage` that was never loaded — is what lets the usual
 * run answer without calling a tool at all. Every tool call it saves is a
 * whole provider round trip the user is sitting through.
 *
 * The window is deliberately small. Widening it buys context the model rarely
 * reads and costs tokens on every single fix.
 */

/** Lines of context kept above the entry: enough to see an opened environment. */
export const WINDOW_BEFORE = 8

/** Lines kept below it: enough to see the environment close. */
export const WINDOW_AFTER = 6

/** The preamble is only ever a prefix; this caps a pathological one. */
export const PREAMBLE_MAX_LINES = 40

/**
 * Renders `lines` with absolute line numbers, starting at `from`.
 * Note: Line number prefixes (e.g. "14: ") are for display and reference only.
 * They must not be included in edit_file oldText or newText.
 */
export function numbered(lines: string[], from: number): string {
  return lines
    .map((text, index) => `${from + index}: ${neutraliseClosingTags(text)}`)
    .join('\n')
}

/** The 1-based, clamped range to read around a line. */
export function windowFor(line: number): { from: number; to: number } {
  return {
    from: Math.max(1, line - WINDOW_BEFORE),
    to: line + WINDOW_AFTER,
  }
}

export function renderSourceWindow({
  path,
  from,
  lines,
  caret,
}: {
  path: string
  from: number
  lines: string[]
  caret: number | null
}): string {
  if (lines.length === 0) return ''
  const to = from + lines.length - 1
  const caretAttribute =
    caret !== null && caret >= from && caret <= to ? ` entry-line="${caret}"` : ''
  return [
    `<source file="${escapeAttribute(path)}" lines="${from}-${to}"${caretAttribute}>`,
    numbered(lines, from),
    '</source>',
  ].join('\n')
}

const TYPST_SETUP = /^\s*#(?:import|set|show|let)\b/

/** How many of the leading lines of a Typst file set it up. */
function typstSetupLength(lines: string[]): number {
  let depth = 0
  let length = 0
  for (const [index, line] of lines.entries()) {
    const code = line.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/\/\/.*$/, '')
    const blank = code.trim() === ''
    if (depth === 0 && !blank && !TYPST_SETUP.test(code) && !/^\s*\/\*/.test(code)) {
      break
    }
    depth += (code.match(/[([{]|\/\*/g)?.length ?? 0) - (code.match(/[)\]}]|\*\//g)?.length ?? 0)
    depth = Math.max(0, depth)
    if (!blank) length = index + 1
  }
  return length
}

/** The lines of a Markdown file up to the end of its YAML head and setup chunk. */
function markdownSetupLength(lines: string[]): number {
  let length = 0
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(line))
    length = close === -1 ? lines.length : close + 1
  }
  const setup = lines.findIndex(line => /^```+\s*\{r[ ,]+setup\b/.test(line))
  if (setup === -1) return length
  // Prose before the chunk makes it a chunk of the body, not of the setup
  if (lines.slice(length, setup).some(line => line.trim() !== '')) return length
  const end = lines.findIndex((line, i) => i > setup && /^```+\s*$/.test(line))
  return end === -1 ? lines.length : end + 1
}

/** The leading lines of the root file that set the document up. */
function preambleOf(path: string, lines: string[]): string[] {
  const format = formatOf(path)
  if (format === 'typst') return lines.slice(0, typstSetupLength(lines))
  if (format === 'markdown') return lines.slice(0, markdownSetupLength(lines))
  const end = lines.findIndex(line => line.includes('\\begin{document}'))
  return end === -1 ? lines : lines.slice(0, end + 1)
}

/**
 * Renders the preamble: up to \begin{document}, or what a Typst or Markdown
 * root has in its place.
 *
 * Everything after that line is body text the entry's own window already
 * covers, so carrying it here would be paying twice for the same tokens.
 */
export function renderPreamble({
  path,
  lines,
}: {
  path: string
  lines: string[]
}): string {
  const kept = preambleOf(path, lines).slice(0, PREAMBLE_MAX_LINES)
  if (kept.length === 0) return ''
  return [
    `<preamble file="${escapeAttribute(path)}" lines="1-${kept.length}">`,
    numbered(kept, 1),
    '</preamble>',
  ].join('\n')
}
