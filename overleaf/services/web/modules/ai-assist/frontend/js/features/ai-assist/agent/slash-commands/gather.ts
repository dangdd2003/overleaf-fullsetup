import { formatOf } from '../../../../../../shared/file-format.mjs'
import { isTypstPath, scanTypst } from '../../../../../../shared/typst-scan.mjs'
import type { FileFormat } from '../../inline-context/editor-format'
import { escapeAttribute, neutraliseClosingTags } from '../context/escape'
import { renderCompileEntry } from '../context/compile-error'
import {
  PREAMBLE_MAX_LINES,
  numbered,
  renderPreamble,
  renderSourceWindow,
  windowFor,
} from '../context/fix-source'
import { LogEntrySummary, ProjectHandle } from '../project-handle'
import { getPackagesTool } from '../tools/get-packages'
import { SlashCommandDefinition, SlashCommandGatherer } from './types'

/**
 * The context a slash command reads at send time and freezes into its block.
 *
 * The point is to spare the model the tool round trips it would spend finding
 * the same things: the compile errors, the preamble, the section being edited,
 * the outline, the project's macros.
 * Each gatherer is best-effort. A failure leaves its block out and never the
 * turn, and every one is capped, because the block is paid for on every turn
 * the conversation carries it, and a large paper would otherwise bury the
 * request in context.
 *
 * Deterministic for the same project state: same lists, same order, same
 * truncation points, so rebuilding the block from the same state gives the
 * same bytes.
 */

/** Compile entries whose source windows are included; the rest are counted. */
const MAX_LOG_ENTRIES = 6
/** Lines of the window around the cursor or selection. */
const MAX_WINDOW_LINES = 40
/** Sections listed in the outline block. */
const MAX_OUTLINE_SECTIONS = 80
/** Macro definitions listed; a style file can define hundreds. */
const MAX_MACROS = 60
/** Files scanned for macro definitions. */
const MAX_MACRO_FILES = 40
/** Lines of the section around the cursor. Longer sections are cut and say so. */
const MAX_SECTION_LINES = 120
/** Lines of the main file. Its \input files are read by the model. */
const MAX_MAIN_FILE_LINES = 200
/** Names listed per group in the labels block before the rest are counted. */
const MAX_LABEL_NAMES = 40
/** Keys listed in the bib block; a bibliography can run to thousands. */
const MAX_BIB_KEYS = 100
/** Lines of get_packages output kept; a package list rarely needs more. */
const MAX_PACKAGE_LINES = 60

/** The selection as the handle reports it: 1-based inclusive line range. */
type GatherSelection = {
  path: string
  from: number
  to: number
  text: string
} | null

type Gatherer = (
  handle: ProjectHandle,
  selection: GatherSelection
) => Promise<string | null>

/**
 * One rendered block per gatherer that produced something, in the command's
 * own order. A gatherer that found nothing, failed, or was not applicable
 * contributes nothing.
 */
export async function gatherSlashContext({
  handle,
  command,
  selection,
}: {
  handle: ProjectHandle
  command: SlashCommandDefinition
  selection: GatherSelection
}): Promise<string[]> {
  const blocks = await Promise.all(
    command.gather.map(name => runGatherer(name, handle, selection))
  )
  const note = formatNote(handle, command, selection)
  return [note, ...blocks].filter((block): block is string => block !== null)
}

type FormatNotes = {
  /** Said for every command. */
  all: string
} & Partial<Record<SlashCommandDefinition['id'], string>>

/**
 * What the harness of a command says in LaTeX terms, for a target in another
 * format.
 */
const FORMAT_NOTES: Partial<Record<FileFormat, FormatNotes>> = {
  typst: {
    all: 'The target is a Typst file. Write Typst wherever <instructions> name LaTeX commands, environments or packages.',
    fix: 'A missing definition needs an #import, not a package. Typst stops at the first errors, so compile again after a fix.',
    layout:
      'Typst reports no overfull boxes: judge from the PDF pages. Fit with width: 100%, columns of 1fr, #figure(placement: auto) and #colbreak or #pagebreak(weak: true).',
    cite: 'Cite with @key or #cite(<key>). The entry goes in a file that #bibliography names.',
    figure:
      'A figure is #figure(image("path"), caption: [...]) <fig-name>, referred to as @fig-name. Draw with a package such as cetz, not TikZ.',
    table:
      'A table is #figure(table(columns: ...), caption: [...]) <tab-name>, referred to as @tab-name. A missing value gets // TODO.',
    equation:
      'Inline math is $x$, display math $ x $ with spaces, without backslash commands. A label follows the closing dollar; referring to it needs #set math.equation(numbering: "(1)").',
    preamble:
      'There is no \\usepackage: the preamble is the #import, #set and #show rules, in .typ files.',
    translate: 'Set the language with #set text(lang: "..."), not babel.',
  },
  markdown: {
    all: 'The target is a Markdown file (Pandoc, R Markdown). Write Markdown wherever <instructions> name LaTeX commands or environments, and keep the YAML header, code fences, links and citations.',
    cite: 'Cite with [@key], or @key in a sentence. The entry goes in the .bib file the YAML header names.',
    figure:
      'A figure is ![caption](path){#fig:name width=80%}. Do not draw with TikZ; a plot comes from an R chunk the user asks for.',
    table:
      'A table is a pipe table with a "Table: caption" line. A missing value gets <!-- TODO -->.',
    equation:
      'Inline math is $x$ with no space inside the dollars, display math $$ x $$ on its own lines. No amsmath numbering.',
    preamble:
      'There is no preamble in the file: LaTeX packages go under header-includes or extra_dependencies in the YAML header.',
    translate: 'Set the language with lang: in the YAML header, not babel.',
  },
  bib: {
    all: 'The target is a BibTeX file. Keep every entry valid: balanced braces, unique keys, a comma after each field.',
    translate: 'Do not translate titles or names: they are the record of the source.',
  },
  code: {
    all: 'The target is a code or configuration file, not a document. Keep its language, style and exact indentation; change prose only in comments and strings the user means. You cannot run it, so say a change is untested.',
    explain: 'Explain what the code does and show a fix in its own language, not as LaTeX.',
  },
  text: {
    all: 'The target is a plain text file: write no LaTeX or other markup in it.',
  },
}

/**
 * The harness texts are written for LaTeX and are the same for every project,
 * so a target in another format gets this beside them.
 */
function formatNote(
  handle: ProjectHandle,
  command: SlashCommandDefinition,
  selection: GatherSelection
): string | null {
  let path: string | null | undefined
  try {
    path = selection?.path ?? handle.openFile()?.path ?? handle.rootDocPath()
  } catch {
    // like a gatherer: no note rather than a failed turn
  }
  if (!path) return null
  const format: FileFormat = formatOf(path)
  const notes = FORMAT_NOTES[format]
  if (!notes) return null
  return [
    `<format name="${format}">`,
    ...[notes.all, notes[command.id]].filter(Boolean),
    '</format>',
  ].join('\n')
}

async function runGatherer(
  name: SlashCommandGatherer,
  handle: ProjectHandle,
  selection: GatherSelection
): Promise<string | null> {
  try {
    return await GATHERERS[name](handle, selection)
  } catch {
    return null
  }
}

const GATHERERS: Record<SlashCommandGatherer, Gatherer> = {
  compileErrors,
  layoutWarnings,
  preamble,
  mainFile,
  currentSection,
  cursorWindow,
  outline,
  bibKeys,
  labels,
  packages,
  macros,
}

function wrap(tag: string, body: string): string {
  return [`<${tag}>`, body, `</${tag}>`].join('\n')
}

/**
 * The source around a line, numbered, or null when there is nothing to show.
 * Used for one-off windows; a missing or unreadable file is not an error here.
 */
async function sourceWindow(
  handle: ProjectHandle,
  path: string,
  line: number
): Promise<string | null> {
  const range = windowFor(line)
  try {
    const { lines } = await handle.readFile(path, range)
    return renderSourceWindow({ path, from: range.from, lines, caret: line }) || null
  } catch {
    return null
  }
}

type LogEntry = { level: string; entry: LogEntrySummary }

/**
 * Compile entries with the source each points at, after one line that places
 * every entry, so the model can tell a root cause from its cascade.
 */
async function renderLogEntries(
  handle: ProjectHandle,
  tag: string,
  entries: LogEntry[],
  omittedNote: (count: number) => string,
  trailer: string | null = null
): Promise<string | null> {
  if (entries.length === 0) return null
  const locations = entries.map(({ entry }) =>
    entry.file ? (entry.line === null ? entry.file : `${entry.file}:${entry.line}`) : '?'
  )
  const blocks = [
    `${entries.length} in all: ${listed(locations, MAX_LABEL_NAMES)}`,
  ]
  const shown = entries.slice(0, MAX_LOG_ENTRIES)
  const windows = await Promise.all(
    shown.map(({ entry }) =>
      entry.file && entry.line !== null
        ? sourceWindow(handle, entry.file, entry.line)
        : Promise.resolve(null)
    )
  )
  for (let i = 0; i < shown.length; i++) {
    const { level, entry } = shown[i]
    blocks.push(
      renderCompileEntry({
        level,
        message: entry.message,
        raw: entry.excerpt ?? null,
        file: entry.file,
        line: entry.line,
      })
    )
    const block = windows[i]
    if (block) blocks.push(block)
  }

  const omitted = entries.length - MAX_LOG_ENTRIES
  if (omitted > 0) blocks.push(omittedNote(omitted))
  if (trailer) blocks.push(trailer)
  return wrap(tag, blocks.join('\n'))
}

/** The errors of the last compile. Warnings are only counted: /fix leaves them. */
async function compileErrors(handle: ProjectHandle): Promise<string | null> {
  const last = handle.lastCompile()
  if (!last || last.errors.length === 0) return null
  const trailer =
    last.warnings.length > 0
      ? `(${last.warnings.length} warnings not shown)`
      : null
  return renderLogEntries(
    handle,
    'compile-errors',
    last.errors.map(entry => ({ level: 'error', entry })),
    count => `(${count} more errors not shown; get_compile_result lists them all)`,
    trailer
  )
}

const LAYOUT_WARNING =
  /overfull|underfull|float too large|float specifier changed|contains only floats|unprocessed floats/i

/** Box, float and page warnings of the last compile. */
async function layoutWarnings(handle: ProjectHandle): Promise<string | null> {
  const last = handle.lastCompile()
  if (!last) return null
  return renderLogEntries(
    handle,
    'layout-warnings',
    [...last.errors, ...last.warnings]
      .filter(entry => LAYOUT_WARNING.test(entry.message))
      .map(entry => ({ level: 'warning', entry })),
    count =>
      `(${count} more layout warnings not shown; get_compile_result lists them all)`
  )
}

async function preamble(handle: ProjectHandle): Promise<string | null> {
  const rootPath = handle.rootDocPath()
  if (!rootPath) return null
  const { lines } = await handle.readFile(rootPath, {
    from: 1,
    to: PREAMBLE_MAX_LINES,
  })
  return renderPreamble({ path: rootPath, lines }) || null
}

/** The main file from \begin{document} on, so a whole-paper command has text to start from. */
async function mainFile(
  handle: ProjectHandle,
  selection: GatherSelection
): Promise<string | null> {
  const path = handle.rootDocPath()
  if (selection || !path) return null
  const { lines } = await handle.readFile(path)
  const body = lines.findIndex(line => line.includes('\\begin{document}'))
  const from = Math.max(body, 0) + 1
  const shown = lines.slice(from - 1, from - 1 + MAX_MAIN_FILE_LINES)
  if (shown.length === 0) return null
  const to = from + shown.length - 1
  return [
    `<main-file path="${escapeAttribute(path)}" lines="${from}-${to}">`,
    numbered(shown, from),
    '</main-file>',
    ...(to < lines.length
      ? [`(the file continues past line ${to}; read_file for the rest)`]
      : []),
  ].join('\n')
}

/**
 * The section holding the selection, or else the cursor line. The section is
 * the nearest heading at or above that line, and it runs to the next heading
 * of the same or a higher level, as get_outline reads it. Skipped when the
 * selection already covers the whole of it, since the model has that text.
 */
async function currentSection(
  handle: ProjectHandle,
  selection: GatherSelection
): Promise<string | null> {
  const target = selection
    ? { path: selection.path.replace(/^\//, ''), line: selection.from }
    : cursorTarget(handle)
  if (!target) return null

  const path = target.path
  const outline = (await handle.index()).outline
  const headings = outline.sections
    .filter(section => section.path === path)
    .sort((a, b) => a.line - b.line)
  const start = headings.filter(section => section.line <= target.line).at(-1)
  // A file with no heading above the target: the window around it instead
  if (!start) return cursorWindow(handle, selection)

  const next = headings.find(
    section => section.line > start.line && section.level <= start.level
  )
  const fileEntry = (await handle.listFiles()).find(file => file.path === path)
  const lastLine = next ? next.line - 1 : (fileEntry?.lines ?? null)
  if (lastLine === null) return null
  if (lastLine < start.line) return null

  if (
    selection &&
    selection.from <= start.line &&
    selection.to >= lastLine
  ) {
    return null
  }

  const to = Math.min(lastLine, start.line + MAX_SECTION_LINES - 1)
  const { lines } = await handle.readFile(path, { from: start.line, to })
  if (lines.length === 0) return null

  const entry =
    target.line >= start.line && target.line <= to
      ? ` entry-line="${target.line}"`
      : ''
  const body = [
    `<section path="${escapeAttribute(path)}" lines="${start.line}-${to}"${entry}>`,
    numbered(lines, start.line),
    '</section>',
  ]
  if (to < lastLine) {
    body.push(`(section continues past line ${to}; read_file for the rest)`)
  }
  return body.join('\n')
}

function cursorTarget(
  handle: ProjectHandle
): { path: string; line: number } | null {
  const open = handle.openFile()
  if (!open?.path || open.cursorLine === null) return null
  return { path: open.path.replace(/^\//, ''), line: open.cursorLine }
}

/**
 * The numbered lines around the selection, or else the cursor line: where an
 * insert command puts its result and the text it takes it from.
 */
async function cursorWindow(
  handle: ProjectHandle,
  selection: GatherSelection
): Promise<string | null> {
  const target = selection
    ? {
        path: selection.path.replace(/^\//, ''),
        line: selection.from,
        to: selection.to,
      }
    : cursorTarget(handle)
  if (!target) return null
  const path = target.path
  const around = windowFor(target.line)
  const end = 'to' in target ? Math.max(around.to, target.to + 6) : around.to
  const range = {
    from: around.from,
    to: Math.min(end, around.from + MAX_WINDOW_LINES - 1),
  }
  const { lines } = await handle.readFile(path, range)
  return (
    renderSourceWindow({ path, from: range.from, lines, caret: target.line }) ||
    null
  )
}

/**
 * The section tree, one line per heading with its file and line range, so a
 * command can read_file a section without asking get_outline first.
 */
async function outline(handle: ProjectHandle): Promise<string | null> {
  const { outline } = await handle.index()
  if (outline.sections.length === 0) return null
  const fileLines = new Map(
    (await handle.listFiles()).map(file => [file.path, file.lines])
  )

  const lines = [`documentclass: ${outline.documentClass ?? 'unknown'}`]
  const shown = outline.sections.slice(0, MAX_OUTLINE_SECTIONS)
  for (const section of shown) {
    const next = outline.sections.find(
      other =>
        other.path === section.path &&
        other.line > section.line &&
        other.level <= section.level
    )
    const end = next ? next.line - 1 : fileLines.get(section.path)
    const range = end ? `${section.line}-${end}` : `${section.line}`
    lines.push(
      `${'  '.repeat(Math.max(0, section.level))}${section.path}:${range} ${section.title}`
    )
  }
  if (outline.sections.length > shown.length) {
    lines.push(`+${outline.sections.length - shown.length} more sections; get_outline lists them`)
  }
  return wrap('outline', neutraliseClosingTags(lines.join('\n')))
}

async function bibKeys(handle: ProjectHandle): Promise<string | null> {
  const index = await handle.index()
  const { bibKeys: defined, citations } = index.references
  if (defined.length === 0 && citations.length === 0) return null

  const citedCount = new Map<string, number>()
  for (const use of citations) {
    citedCount.set(use.key, (citedCount.get(use.key) ?? 0) + 1)
  }

  const lines = [
    `${defined.length} defined, ${citedCount.size} distinct keys cited`,
  ]
  for (const entry of defined.slice(0, MAX_BIB_KEYS)) {
    const uses = citedCount.get(entry.key) ?? 0
    lines.push(
      `${entry.key}  ${entry.path}:${entry.line}  ${uses ? `cited ${uses}x` : 'uncited'}`
    )
  }
  if (defined.length > MAX_BIB_KEYS) {
    lines.push(`+${defined.length - MAX_BIB_KEYS} more keys not listed`)
  }

  // Typst full: true, nocite: "@*", or a citation the index cannot read
  if (citations.some(use => use.command === 'bibliography')) {
    lines.push(
      'every entry counts as cited: the document can print or cite any of them'
    )
  }

  // A document that hand-rolls its bibliography needs no .bib, so keys it
  // cites are not missing there.
  if (!index.hasThebibliography) {
    const definedKeys = new Set(defined.map(entry => entry.key))
    const missing = [
      ...new Set(
        citations
          .filter(use => !definedKeys.has(use.key))
          .map(use => use.key)
      ),
    ]
    if (missing.length > 0) {
      lines.push(`cited but not defined: ${listed(missing, MAX_LABEL_NAMES)}`)
    }
  }

  return wrap('bib-keys', neutraliseClosingTags(lines.join('\n')))
}

async function labels(handle: ProjectHandle): Promise<string | null> {
  const { labels: defined, refs, duplicateLabels } =
    (await handle.index()).references
  if (defined.length === 0 && refs.length === 0) return null

  const referenced = new Set(refs.map(use => use.key))
  const undefinedRefs = refs.filter(use => !use.resolved)
  const unused = defined
    .map(label => label.key)
    .filter(key => !referenced.has(key))
  const unique = [...new Set(defined.map(label => label.key))]

  const lines = [
    `defined (${unique.length}): ${listed(unique, MAX_LABEL_NAMES)}`,
    `${refs.length} references, ${undefinedRefs.length} undefined, ${unused.length} unused`,
  ]
  if (undefinedRefs.length > 0) {
    const shown = undefinedRefs
      .slice(0, MAX_LABEL_NAMES)
      .map(use => `${refSource(use)} ${use.path}:${use.line}`)
    lines.push('undefined:', ...shown)
    if (undefinedRefs.length > shown.length) {
      lines.push(`+${undefinedRefs.length - shown.length} more undefined`)
    }
  }
  if (unused.length > 0) {
    lines.push(`unused: ${listed(unused, MAX_LABEL_NAMES)}`)
  }
  if (duplicateLabels.length > 0) {
    lines.push(`duplicate: ${listed(duplicateLabels, MAX_LABEL_NAMES)}`)
  }

  return wrap('labels', neutraliseClosingTags(lines.join('\n')))
}

/** A reference the way its file writes it. */
function refSource({
  command,
  key,
  path,
}: {
  command: string
  key: string
  path: string
}): string {
  if (!isTypstPath(path)) return `\\${command}{${key}}`
  return command === '@' ? `@${key}` : `#${command}(<${key}>)`
}

async function packages(handle: ProjectHandle): Promise<string | null> {
  const result = await getPackagesTool.execute({}, handle)
  const text = getPackagesTool.render?.(result) ?? ''
  if (!text) return null

  const lines = text.split('\n')
  const shown = lines.slice(0, MAX_PACKAGE_LINES)
  if (lines.length > shown.length) {
    shown.push(`+${lines.length - shown.length} more lines not shown`)
  }
  return wrap('packages', neutraliseClosingTags(shown.join('\n')))
}

const MACRO_DEFINITION =
  /\\(?:(?:re)?newcommand\*?|providecommand\*?|DeclareMathOperator\*?|DeclarePairedDelimiter|NewDocumentCommand|newacronym|def)\s*\{?\\?[A-Za-z@]+/

/**
 * Macro and acronym definitions across the project's .tex, .sty and .cls
 * files, and the #let definitions of its .typ files, one line each, so notation is reused instead of reinvented.
 */
async function macros(handle: ProjectHandle): Promise<string | null> {
  const files = (await handle.listFiles())
    .filter(file => file.type === 'doc' && /\.(tex|sty|cls|typ)$/i.test(file.path))
    .slice(0, MAX_MACRO_FILES)

  const fileContents = await Promise.all(
    files.map(async file => {
      try {
        const { lines } = await handle.readFile(file.path)
        return { file, lines }
      } catch {
        return null
      }
    })
  )

  const found: string[] = []
  let total = 0
  for (const item of fileContents) {
    if (!item) continue
    const { file, lines } = item
    const add = (line: number, code: string) => {
      total += 1
      if (found.length < MAX_MACROS) {
        found.push(`${file.path}:${line}: ${code.slice(0, 160)}`)
      }
    }
    if (isTypstPath(file.path)) {
      for (const { line } of scanTypst(lines.join('\n')).definitions) {
        add(line, lines[line - 1].trim())
      }
      continue
    }
    lines.forEach((text, index) => {
      const code = text.replace(/(?<!\\)%.*$/, '').trim()
      if (MACRO_DEFINITION.test(code)) add(index + 1, code)
    })
  }
  if (found.length === 0) return null
  if (total > found.length) {
    found.push(`+${total - found.length} more definitions not listed`)
  }
  return wrap('macros', neutraliseClosingTags(found.join('\n')))
}

/** Comma-separated names, cut after `max` with the count of the rest. */
function listed(names: string[], max: number): string {
  const shown = names.slice(0, max).join(', ')
  return names.length > max ? `${shown}, +${names.length - max} more` : shown
}
