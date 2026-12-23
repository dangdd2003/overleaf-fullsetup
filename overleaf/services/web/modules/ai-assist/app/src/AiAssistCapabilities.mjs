import Settings from '@overleaf/settings'
import {
  FILE_EDIT_TOOLS,
  FIX_TOOLS,
  PROJECT_SETTINGS_TOOLS,
  REVIEWING_TOOLS,
  toolGroupOf,
} from './AiAssistModePolicy.mjs'

// What a run cannot do for a user with the Reviewer role
const EDITOR_ONLY_TOOLS = new Set([
  ...FILE_EDIT_TOOLS,
  ...PROJECT_SETTINGS_TOOLS,
  'compile_project',
])

export const TURNED_OFF_BY_ADMIN =
  'A site admin turned this tool off for this account. Do not retry; tell the user.'

/** Whether a site admin turned a tool off: with its group, or with all of AI. */
function turnedOffByAdmin(name, switches) {
  const group = toolGroupOf(name)
  return Boolean(group) && (switches.ai === false || switches[group] === false)
}

/**
 * Whether a run may use a tool at all, whatever its mode.
 *
 * `reviewOnly` is a run for a user with the Reviewer role. `switches` is what
 * the site admin set for the account (getAdminFeatureOverrides).
 */
export function runPermitsTool(
  name,
  { source, reviewOnly = false, switches = {} } = {}
) {
  if (source === 'suggest-fix' && !FIX_TOOLS.has(name)) return false
  if (reviewOnly && EDITOR_ONLY_TOOLS.has(name)) return false
  if (REVIEWING_TOOLS.has(name) && !Settings.enableCollaboration) return false
  return !turnedOffByAdmin(name, switches)
}

/** The result a call gets when runPermitsTool refuses it. */
export function toolRefusal(name, { source, switches = {} } = {}) {
  if (turnedOffByAdmin(name, switches)) {
    return { status: 'denied', error: TURNED_OFF_BY_ADMIN }
  }
  return {
    status: 'denied',
    error: `This tool is not available for ${source === 'suggest-fix' ? 'suggest-fix runs' : 'this run'}.`,
  }
}
