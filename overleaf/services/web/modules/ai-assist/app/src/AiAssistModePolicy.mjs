import path from 'node:path'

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

export const FILE_EDIT_TOOLS = new Set(['edit_file', 'create_file'])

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

/** The tools a suggest-fix run may use */
export const FIX_TOOLS = new Set([
  'edit_file',
  'get_compile_result',
  'get_outline',
  'get_packages',
  'get_references',
  'list_files',
  'read_file',
  'search_text',
  'web_search',
  'web_fetch',
])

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
 * web_fetch reads a URL the model chose. It runs freely only when the URL or
 * its host already came up in this conversation (a search result, a link in
 * the project, a URL the user typed). Anything else asks.
 */
export function isKnownUrl(url, knownUrls) {
  if (typeof url !== 'string' || !url || !(knownUrls instanceof Set)) {
    return false
  }
  if (knownUrls.has(url)) return true
  try {
    const parsed = new URL(url)
    return knownUrls.has(parsed.origin)
  } catch {
    return false
  }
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
 * @param {{ permission?: ToolPermission, readOnly?: boolean, destructive?: boolean, path?: string }} [options]
 * @param {{ args?: object, knownUrls?: Set<string> }} [context] the call's
 *   arguments, and the URLs and hosts already seen in the conversation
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

  if (FILE_EDIT_TOOLS.has(toolName) || PROJECT_SETTINGS_TOOLS.has(toolName)) {
    if (normMode === 'plan') return 'deny'
    const path = options?.path ?? context?.args?.path
    if (FILE_EDIT_TOOLS.has(toolName) && isInstructionPath(path)) return 'ask'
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
