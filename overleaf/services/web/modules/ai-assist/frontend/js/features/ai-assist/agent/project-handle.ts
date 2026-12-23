import { ProjectIndex } from './context/project-index'
import type { PdfViewerSnapshot } from './context/types'
import type { HighlightRequest, HighlightResult } from '../pdf/highlight'
import type { AgentMode } from './agent-mode'

export type ProjectFile = {
  path: string
  type: 'doc' | 'binary'
  size: number
  /** Line count for docs; undefined for binaries. Models pick ranges by line. */
  lines?: number
}

export type LogEntrySummary = {
  message: string
  file: string | null
  line: number | null
  /** Raw TeX log snippet around the error line (e.g. `l.12 \badmacro`). */
  excerpt?: string
}

/** One change of a proposed edit, in whole lines, as the server numbers them. */
export type EditChange = {
  id: string
  /** 1-based line of the first old line; an insertion (no old lines) goes before it. */
  startLine: number
  oldLines: string[]
  newLines: string[]
}

export type EditRequest = {
  path: string
  oldText: string
  newText: string
  startLine?: number
  endLine?: number
  action?: 'create' | 'append' | 'delete' | 'edit'
  toolName?: string
  /** What the user accepts or rejects one by one; absent for a new file. */
  changes?: EditChange[]
}

/** Present when the user decided the changes one by one. */
export type DecidedChange = { startLine: number; oldText: string; newText: string }

export type EditOutcome =
  | {
      status: 'applied'
      path?: string
      startLine?: number
      endLine?: number
      newText?: string
      oldText?: string
      mode?: AgentMode
      acceptedChanges?: DecidedChange[]
      rejectedChanges?: DecidedChange[]
    }
  | { status: 'rejected'; note?: string; revise?: boolean }
  | { status: 'noMatch'; message?: string }
  | { status: 'ambiguous'; matches: number; message?: string }
  | { status: 'drifted'; message?: string }
  | { status: 'timeout'; message?: string }
  | { status: 'error'; message?: string }

export type SearchHit = { path: string; line: number; text: string }

export type CompileOutcome = {
  status: string
  errors: LogEntrySummary[]
  warnings: LogEntrySummary[]
  /**
   * The build this compile wrote a PDF to, and the CLSI server holding it.
   * Absent when it wrote none, so view_compiled_pdf_page never shows a PDF
   * from an earlier compile as this one's.
   */
  buildId?: string | null
  clsiServerId?: string | null
  /**
   * Whether this compile wrote a PDF, even one with errors in it. Present only
   * when compile results report PDF status, so it is absent otherwise.
   */
  pdfProduced?: boolean
}

/**
 * How to run a compile.
 *
 * `clean` clears the CLSI build directory and cached output first, which is
 * what the "Recompile from scratch" menu item does. Incremental compiles reuse
 * .aux/.fls/.fdb_latexmk from the previous build; when that state is stale or
 * corrupt the build produces no usable output, and only a clean rebuild gets
 * the project going again.
 */
export type CompileOptions = {
  clean?: boolean
  signal?: AbortSignal
}

/** The last compile, including the raw log `get_compile_log` excerpts from. */
export type LastCompile = CompileOutcome & { rawLog: string | null }

export type AppearanceSettings = {
  overallTheme?: string
  editorTheme?: string
  editorLightTheme?: string
  editorDarkTheme?: string
  darkModePdf?: boolean
  fontSize?: number
  fontFamily?: string | null
  lineHeight?: string | null
}

export type CompilerSettings = {
  compiler?: string
  imageName?: string | null
  rootDocPath?: string | null
  rootDocId?: string | null
  draft?: boolean
  stopOnFirstError?: boolean
}

export type EditorSettings = {
  mode?: string
  autoComplete?: boolean
  autoPairDelimiters?: boolean
  syntaxValidation?: boolean
  pdfViewer?: string
  mathPreview?: boolean
  breadcrumbs?: boolean
  editorTabs?: boolean
  spellCheckLanguage?: string
}

export type ProjectSettingsSummary = {
  compiler: CompilerSettings
  appearance: AppearanceSettings
  editor: EditorSettings
  spelling: {
    spellCheckLanguage?: string | null
  }
  name?: string
  description?: string
}

export type AvailableSettingsOptions = {
  compilers: string[]
  imageNames?: Array<{
    imageName: string
    imageDesc?: string
    default?: boolean
  }>
  spellCheckLanguages: Array<{ code: string; name: string }>
  editorModes: string[]
  overallThemes: string[]
  editorThemes?: Array<{ name: string; label?: string; dark: boolean }>
  fontFamilies?: Array<{ name: string; label: string }>
  lineHeights: string[]
  fontSizes: number[]
  pdfViewers: string[]
}

/**
 * Everything the agent is allowed to do to a project.
 *
 * Tools depend on this and nothing else, which is what keeps them testable
 * without React, a DOM, or a network.
 */
export interface ProjectHandle {
  rootDocPath(): string | null
  listFiles(): Promise<ProjectFile[]>
  readFile(
    path: string,
    range?: { from: number; to: number }
  ): Promise<{ lines: string[]; truncated: boolean }>
  search(
    query: string,
    options?: {
      caseSensitive?: boolean
      regexp?: boolean
      glob?: string
    }
  ): Promise<SearchHit[]>
  currentSelection(): {
    path: string
    from: number
    to: number
    text: string
    ranges?: Array<{
      from: number
      to: number
      text: string
    }>
  } | null
  /** Mount the reviewed document before a server edit arrives over realtime. */
  prepareFileForServerEdit?(path: string): Promise<boolean>
  proposeEdit(edit: EditRequest, signal?: AbortSignal): Promise<EditOutcome>
  compile(options?: CompileOptions): Promise<CompileOutcome>
  /** The document the user is looking at, if any. */
  openFile(): { path: string; cursorLine: number | null } | null
  /** The last compile result, without triggering a new one. */
  lastCompile(): LastCompile | null
  /** What the PDF viewer shows right now, or null when no PDF is on screen. */
  pdfViewer?(): PdfViewerSnapshot | null
  /**
   * Shows boxes in the PDF viewer, or the PDF location of a source line range,
   * and scrolls to the first. Only offered when highlighting is enabled.
   */
  highlightPdf?(request: HighlightRequest): Promise<HighlightResult>
  /**
   * The structural index over every document file: section tree, reference
   * resolution, environment inventory. Built in the browser from the project
   * snapshot; referentially stable while nothing changes.
   */
  index(): Promise<ProjectIndex>
  /** Create a file that does not exist yet, behind the same approval card. */
  createFile(request: { path: string; content: string }, signal?: AbortSignal): Promise<EditOutcome>
  /** Read current project settings summary across compiler, appearance, editor, and spelling. */
  getProjectSettings(): Promise<ProjectSettingsSummary>
  /** Update appearance preferences (overall theme, editor theme, dark mode PDF, font size, etc.). */
  configureAppearanceSettings(settings: Partial<AppearanceSettings>): Promise<{
    status: 'applied'
    updatedSettings: Partial<AppearanceSettings>
    message?: string
  }>
  /** Update compiler settings (engine, TeX Live version, root doc, draft, stop-on-first-error). */
  configureCompilerSettings(settings: Partial<CompilerSettings>): Promise<{
    status: 'applied'
    updatedSettings: Partial<CompilerSettings>
    message?: string
  }>
  /** Update editor preferences (keybindings, auto-complete, bracket pairing, PDF viewer, etc.). */
  configureEditorSettings(settings: Partial<EditorSettings>): Promise<{
    status: 'applied'
    updatedSettings: Partial<EditorSettings>
    message?: string
  }>
  /** List valid options and enums for project and editor settings. */
  listAvailableSettings(): Promise<AvailableSettingsOptions>
}

export const MAX_READ_LINES = 1000
export const MAX_SEARCH_HITS = 50
