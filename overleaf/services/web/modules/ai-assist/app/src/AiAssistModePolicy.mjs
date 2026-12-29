import path from 'node:path'
import { hasRChunks, isBuildScript } from '../../shared/file-format.mjs'
import { changesRCode } from './AiAssistLatexGuard.mjs'
import { normalizeProjectPath } from './AiAssistProjectPath.mjs'
import { requestAddress } from './web-fetch/urls.mjs'

export const MODES = ['manual', 'acceptEdits', 'plan']
export const DEFAULT_MODE = 'manual'

/** How each mode is named in the composer, so messages to the model match it. */
export const MODE_LABELS = {
  manual: 'Manual',
  acceptEdits: 'Accept edits',
  plan: 'Plan',
}

export function modeLabel(value) {
  return MODE_LABELS[normalizeMode(value)]
}

export function normalizeMode(value) {
  return typeof value === 'string' && MODES.includes(value) ? value : DEFAULT_MODE
}

/** Changes a name in every file that uses it. */
export const RENAME_TOOL = 'rename_symbol'

/** Change which files the project has, not their text. */
export const FILE_TREE_TOOLS = new Set(['move_file', 'delete_file'])

/** Planned before the user is asked, by checkFileChange in AiAssistTools. */
export const FILE_CHANGE_TOOLS = new Set([RENAME_TOOL, ...FILE_TREE_TOOLS])

export const FILE_EDIT_TOOLS = new Set([
  'edit_file',
  'create_file',
  ...FILE_CHANGE_TOOLS,
])

/** Reads the user's own Library of references, not the project. */
export const LIBRARY_TOOL = 'search_library'

/** Writes to a comment thread. The document's text does not change. */
export const COMMENT_TOOLS = new Set([
  'add_comment',
  'reply_comment',
  'resolve_comment',
])

/** Saves a tracked change, which people accept or reject in the review panel. */
export const REVIEW_TOOL = 'add_review'

/** Comments and tracked changes: only where the server has collaboration on. */
export const REVIEWING_TOOLS = new Set([
  'list_comments',
  ...COMMENT_TOOLS,
  'list_reviews',
  REVIEW_TOOL,
])

/** Who changed what, and when. */
export const HISTORY_TOOLS = new Set(['list_history', 'get_history_diff'])

export const COLLABORATOR_TOOLS = new Set([
  ...REVIEWING_TOOLS,
  ...HISTORY_TOOLS,
])

/**
 * Connector tools that are not themselves connector calls: loading a deferred
 * tool's schema, and paging through a long connector result. Both only read
 * the harness's own state, so every mode allows them.
 */
export const CONNECTOR_SEARCH_TOOL = 'search_connector_tools'
export const READ_CONNECTOR_RESULT_TOOL = 'read_connector_result'

export const READ_ONLY_TOOLS = new Set([
  'get_outline',
  'get_packages',
  'get_references',
  'list_files',
  'project_map',
  'read_file',
  'search_text',
  'search_project',
  LIBRARY_TOOL,
  'get_compile_result',
  'get_compile_log',
  'view_compiled_pdf_page',
  'view_compiled_pdf_overview',
  'search_compiled_pdf',
  'resolve_pdf_block',
  'diff_compiled_pdf',
  'inspect_compiled_style',
  // Moves the user's viewer only; the project is not changed
  'highlight_in_pdf',
  'get_project_settings',
  'list_available_settings',
  'list_comments',
  'list_reviews',
  ...HISTORY_TOOLS,
  'web_search',
  CONNECTOR_SEARCH_TOOL,
  READ_CONNECTOR_RESULT_TOOL,
])

/**
 * Settings that belong to this project and nothing else: the compiler engine,
 * the root document, draft mode. They are project state exactly like a file is,
 * so Accept edits mode applies them without asking.
 */
export const PROJECT_SETTINGS_TOOLS = new Set(['configure_compiler_settings'])

/**
 * Settings written to `user.ace` — the account's editor and appearance
 * preferences. They outlive the project and follow the user into every other
 * one, so they are confirmed in every mode, Accept edits included.
 */
export const ACCOUNT_SETTINGS_TOOLS = new Set([
  'configure_appearance_settings',
  'configure_editor_settings',
])

export const SETTINGS_TOOLS = new Set([
  ...PROJECT_SETTINGS_TOOLS,
  ...ACCOUNT_SETTINGS_TOOLS,
])

export const PLAN_TOOL = 'present_plan'

/** Tools that act on the PDF of the last compile. */
export const PDF_TOOLS = new Set([
  'view_compiled_pdf_page',
  'view_compiled_pdf_overview',
  'search_compiled_pdf',
  'resolve_pdf_block',
  'diff_compiled_pdf',
  'inspect_compiled_style',
  'highlight_in_pdf',
])

/** Same names as WEB_TOOL_NAMES in AiAssistWebTools.mjs, which imports this file */
export const WEB_TOOLS = new Set(['web_search', 'web_fetch'])

/**
 * The tools behind each per-user admin switch. Every name execute() accepts is
 * here, the older names of a tool included. Connector tools are matched by
 * name in toolGroupOf; present_plan has no switch, as it changes nothing.
 */
const TOOL_GROUPS = {
  readingTools: new Set([
    'get_outline',
    'get_packages',
    'get_references',
    'list_files',
    'project_map',
    'read_file',
    'search_text',
    'search_project',
    LIBRARY_TOOL,
  ]),
  editingTools: FILE_EDIT_TOOLS,
  compileTools: new Set([
    'compile_project',
    'get_compile_result',
    'get_compile_log',
  ]),
  pdfTools: PDF_TOOLS,
  settingsTools: new Set([
    'get_project_settings',
    'list_available_settings',
    ...SETTINGS_TOOLS,
  ]),
  collaboratorTools: COLLABORATOR_TOOLS,
  webTools: WEB_TOOLS,
}

/** The admin switch that covers a tool (see TOOL_GROUP_KEYS), or null. */
export function toolGroupOf(name) {
  if (isConnectorCallName(name)) return 'connectorTools'
  return (
    Object.keys(TOOL_GROUPS).find(group => TOOL_GROUPS[group].has(name)) ?? null
  )
}

export function isInstructionPath(filePath) {
  if (typeof filePath !== 'string') return false
  const cleaned = filePath.trim().replace(/\\/g, '/')
  if (!cleaned) return false
  const normalized = path.posix
    .normalize(cleaned)
    .replace(/^(?:\.\/|\/)+/, '')
    .replace(/\/+$/, '')
  if (!normalized || normalized === '.') return false
  // Only the root AGENTS.md is loaded as instructions
  return normalized.toLowerCase() === 'agents.md'
}

/**
 * Whether the compiler runs the whole file as a program: a latexmk
 * configuration, the R files that R loads by itself or a chunk sources (the
 * compile loads saved R data, and R runs promises in it), and Asymptote,
 * MetaPost and PostScript, whose programs read any file.
 */
export function isProgramPath(filePath) {
  const normalized = normalizeProjectPath(filePath)
  if (!normalized) return false
  return (
    isBuildScript(normalized) ||
    /(?:^|\/)\.r(?:profile|environ)$|\.(?:r|rdata|rda|rds|asy|mp|epsi?|ps|pro)$/i.test(
      normalized
    )
  )
}

/** A file that code already in a document can load by its name. */
export const isLoadedByName = filePath =>
  /\.(?:py|lua|sh)$/i.test(normalizeProjectPath(filePath) ?? '')

/**
 * Whether the write changes what the agent is told or what the next compile
 * runs as a program. `runsCode` is what the plan of an edit found; an edit of a
 * file with R code that comes without one is taken to change it.
 */
function needsApproval(toolName, filePath, runsCode, args) {
  if (isInstructionPath(filePath) || isProgramPath(filePath)) return true
  const normalized = normalizeProjectPath(filePath)
  if (toolName === 'create_file') {
    return (
      runsCode === true ||
      isLoadedByName(filePath) ||
      changesRCode(normalized ?? '', '', String(args?.content ?? ''))
    )
  }
  return runsCode ?? hasRChunks(normalized)
}

/**
 * web_fetch reads a URL the model chose. It runs freely only when the user's
 * saved links hold that URL (a search result, a link on a page it read, a URL
 * the user typed or approved) or its whole site (typed, or always allowed).
 * Anything else asks. `knownUrls` is a Set, or ownerLinks in cache-store.mjs.
 */
export function isKnownUrl(url, knownUrls) {
  const address = requestAddress(url)
  if (!address || typeof knownUrls?.has !== 'function') return false
  return knownUrls.has(address.href) || knownUrls.has(address.origin)
}

export function isConnectorTool(name) {
  return typeof name === 'string' && name.startsWith('mcp__')
}

/**
 * The connector tools, and the two the harness adds beside them: a
 * search_connector_tools call loads schemas, a read_connector_result call pages
 * through a long result. All of them run in the connector session.
 */
export function isConnectorCallName(name) {
  return (
    isConnectorTool(name) ||
    name === CONNECTOR_SEARCH_TOOL ||
    name === READ_CONNECTOR_RESULT_TOOL
  )
}

export const PRESENT_PLAN_SPEC = {
  name: 'present_plan',
  description:
    'Plan mode only. Presents your finished plan for the user\'s approval, once research is complete and you know exactly what to change. The user either approves it, which switches to an editing mode that carries the plan out, or sends feedback and you keep planning. It changes nothing by itself.',
  parameters: {
    type: 'object',
    properties: {
      plan: {
        type: 'string',
        description: 'The plan in Markdown: what will change, in which files, in what order.',
      },
    },
    required: ['plan'],
  },
}

/** @typedef {'manual'|'acceptEdits'|'plan'} Mode */
/** @typedef {'allow'|'ask'|'deny'} Decision */
/** @typedef {'allow'|'block'} ToolPermission */

/**
 * @param {Mode} mode
 * @param {string} toolName
 * @param {{ permission?: ToolPermission, readOnly?: boolean, destructive?: boolean, path?: string, runsCode?: boolean }} [options]
 * @param {{ args?: object, knownUrls?: { has(url: string): boolean } }} [context]
 *   the call's arguments, and the URLs and sites web_fetch may open freely
 * @returns {Decision}
 */
export function decide(mode, toolName, options = {}, context = {}) {
  const normMode = normalizeMode(mode)

  if (isConnectorTool(toolName)) {
    // The user's per-tool choice wins in every mode; plan mode additionally
    // refuses anything the server does not declare read-only. A connector
    // that does not say (no hints) counts as destructive and not read-only.
    if (options?.permission === 'block') return 'deny'
    if (normMode === 'plan' && options?.readOnly !== true) return 'deny'
    // A standing "allow" covers the tools that do not change anything. A
    // destructive one still asks each time, whatever the user chose before.
    if (options?.permission === 'allow' && options?.destructive === false) {
      return 'allow'
    }
    return 'ask'
  }

  if (toolName === 'web_fetch') {
    // Asks in plan mode too: a fetch is not a change, but it leaves the project.
    const url = context?.args?.url
    return isKnownUrl(url, context?.knownUrls) ? 'allow' : 'ask'
  }

  if (toolName === PLAN_TOOL) {
    return normMode === 'plan' ? 'ask' : 'deny'
  }

  if (READ_ONLY_TOOLS.has(toolName) || toolName === 'compile_project') {
    return 'allow'
  }

  if (FILE_CHANGE_TOOLS.has(toolName)) {
    if (normMode === 'plan') return 'deny'
    // A deletion is confirmed every time. The others are when their plan says
    // that they touch code or instructions, or when there is no plan.
    if (toolName === 'delete_file' || options?.runsCode !== false) return 'ask'
    return normMode === 'acceptEdits' ? 'allow' : 'ask'
  }

  if (FILE_EDIT_TOOLS.has(toolName) || PROJECT_SETTINGS_TOOLS.has(toolName)) {
    if (normMode === 'plan') return 'deny'
    const path = options?.path ?? context?.args?.path
    if (
      FILE_EDIT_TOOLS.has(toolName) &&
      needsApproval(toolName, path, options?.runsCode, context?.args)
    ) {
      return 'ask'
    }
    if (normMode === 'acceptEdits') return 'allow'
    return 'ask' // manual
  }

  if (COMMENT_TOOLS.has(toolName)) {
    if (normMode === 'plan') return 'deny'
    return normMode === 'acceptEdits' ? 'allow' : 'ask'
  }

  // Never asks: a tracked change is itself a proposal for people to decide on
  if (toolName === REVIEW_TOOL) return normMode === 'plan' ? 'deny' : 'allow'

  if (ACCOUNT_SETTINGS_TOOLS.has(toolName)) {
    if (normMode === 'plan') return 'deny'
    return 'ask' // manual & acceptEdits: these leave the project
  }

  // Unknown tools fail closed across every mode.
  return 'deny'
}

/**
 * The tools the model is offered: the same list, in the same order, in every
 * mode. Tool definitions are the first thing in a request, so a list that
 * changed with the mode would throw away the whole cached conversation on
 * every switch. Claude Code keeps its tools fixed for the same reason. The
 * mode is enforced when a call is made: `decide` refuses what it does not
 * allow, and the model is told why.
 */
export function toolSpecsFor(_mode, allSpecs = []) {
  return allSpecs.some(spec => spec.name === PLAN_TOOL)
    ? allSpecs
    : [...allSpecs, PRESENT_PLAN_SPEC]
}
