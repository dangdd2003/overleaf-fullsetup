import Settings from '@overleaf/settings'
import {
  COMMENT_TOOLS,
  FILE_EDIT_TOOLS,
  PROJECT_SETTINGS_TOOLS,
  REVIEWING_TOOLS,
  REVIEW_TOOL,
  toolGroupOf,
} from './AiAssistModePolicy.mjs'

// What a run cannot do for a user with the Reviewer role
const EDITOR_ONLY_TOOLS = new Set([...FILE_EDIT_TOOLS, ...PROJECT_SETTINGS_TOOLS])
// What a run cannot do either for a user who can only view the project
const REVIEWER_ONLY_TOOLS = new Set([...COMMENT_TOOLS, REVIEW_TOOL])
// The tools a suggest-fix run may use
export const FIX_TOOLS = new Set([
  'edit_file', 'get_compile_result', 'get_outline', 'get_packages',
  'get_references', 'list_files', 'read_file', 'search_text',
  'web_search', 'web_fetch',
])
export const TURNED_OFF_BY_ADMIN =
  'A site admin turned this tool off for this account. Do not retry; tell the user.'

/**
 * What a run may do. `reviewOnly` is a run for a user who cannot edit, and
 * `viewOnly` one for a user who, besides, cannot comment or suggest changes.
 * `switches` is what the site admin set for the account (getAdminFeatureOverrides).
 */
export function resolveRunCapabilities({ source, reviewOnly = false, viewOnly = false, switches = {} } = {}) {
  /** What refuses a tool: 'admin', 'run', or null when it is permitted. */
  function refusedBy(name) {
    if (source === 'suggest-fix' && !FIX_TOOLS.has(name)) return 'run'
    const group = toolGroupOf(name)
    if (group && (switches.ai === false || switches[group] === false)) return 'admin'
    if (reviewOnly && EDITOR_ONLY_TOOLS.has(name)) return 'run'
    if (viewOnly && REVIEWER_ONLY_TOOLS.has(name)) return 'run'
    if (REVIEWING_TOOLS.has(name) && !Settings.enableCollaboration) return 'run'
    return null
  }

  function promptLimits() {
    const limits = {}
    if (viewOnly) {
      limits.viewOnly = true
    } else if (reviewOnly) {
      limits.editFiles = false
      if (refusedBy(REVIEW_TOOL)) limits.trackedSuggestions = false
    } else if (refusedBy('edit_file')) {
      limits.fileEditing = false
    }
    if (source !== 'suggest-fix' && refusedBy('compile_project')) limits.compiling = false
    return Object.keys(limits).length > 0 ? limits : null
  }

  return {
    permitsTool: name => refusedBy(name) === null,
    /** The result a refused call gets. */
    toolRefusal(name) {
      if (refusedBy(name) === 'admin') return { status: 'denied', error: TURNED_OFF_BY_ADMIN }
      if (viewOnly) return { status: 'denied', error: 'The user can only view this project. Do not retry; tell the user.' }
      if (reviewOnly) return { status: 'denied', error: 'The user cannot edit this project directly. Do not retry; tell the user.' }
      return { status: 'denied', error: 'This tool is not available for this message.' }
    },
    promptLimits: promptLimits(),
    canCarryOutPlan: !viewOnly,
  }
}
