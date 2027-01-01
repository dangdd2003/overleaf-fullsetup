// The site admin's per-user switches live in one featuresOverrides entry with
// this note (written by the admin-user-management module).
export const ADMIN_OVERRIDE_NOTE = 'admin-panel'

// The switches for groups of AI chat and MCP tools. AiAssistModePolicy.mjs says
// which chat tool is in which group, McpRouter.mjs which MCP route.
export const TOOL_GROUP_KEYS = [
  'readingTools',
  'editingTools',
  'compileTools',
  'pdfTools',
  'settingsTools',
  'collaboratorTools',
  'webTools',
  'connectorTools',
  'projectTools',
  'tagTools',
]

/** The tool group switches a site admin set, for the pages that show them. */
export function toolGroupSwitches(overrides) {
  return Object.fromEntries(
    TOOL_GROUP_KEYS.filter(key => typeof overrides[key] === 'boolean').map(
      key => [key, overrides[key]]
    )
  )
}

// The switches for the sync integrations in the editor
const SYNC_KEYS = [
  'githubSync',
  'gitlabSync',
  'giteaSync',
  'dropboxSync',
  'nextcloudSync',
  'googleDrive',
]

/** The sync switches a site admin set, for the integration cards. */
export function syncSwitches(overrides) {
  return Object.fromEntries(
    SYNC_KEYS.filter(key => typeof overrides[key] === 'boolean').map(key => [
      key,
      overrides[key],
    ])
  )
}

/**
 * Everything a site admin set for an account, {} when nothing.
 *
 * @param {string|ObjectId} userId
 * @returns {Promise<Record<string, boolean|number>>}
 */
export async function getAdminFeatureOverrides(userId) {
  if (!userId || !/^[0-9a-f]{24}$/i.test(String(userId))) return {}
  // Loaded on first use: callers are imported by tests without a database
  const { db, ObjectId } = await import('../../infrastructure/mongodb.mjs')
  const user = await db.users.findOne(
    { _id: new ObjectId(String(userId)) },
    { projection: { featuresOverrides: 1 } }
  )
  return (
    user?.featuresOverrides?.find(entry => entry.note === ADMIN_OVERRIDE_NOTE)
      ?.features ?? {}
  )
}

/**
 * The value a site admin set for one feature of an account, or undefined when
 * the admin left it at the default.
 *
 * @param {string|ObjectId} userId
 * @param {string} key
 * @returns {Promise<boolean|number|undefined>}
 */
export async function getAdminFeatureOverride(userId, key) {
  return (await getAdminFeatureOverrides(userId))[key] ?? undefined
}
