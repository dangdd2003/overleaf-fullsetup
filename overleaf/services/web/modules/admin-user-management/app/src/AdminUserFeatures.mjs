import Settings from '@overleaf/settings'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { TOOL_GROUP_KEYS } from '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'
import UserFeaturesUpdater from '../../../../app/src/Features/Subscription/UserFeaturesUpdater.mjs'

// What an admin sets for one account lives in one featuresOverrides entry with
// this note. Core's refreshFeatures rewrites user.features from its own
// overrides, and merging only raises a value, so the admin's core values are
// also written last on every refresh (installAdminFeaturesOnRefresh).
export const ADMIN_OVERRIDE_NOTE = 'admin-panel'

// Keys core computes; the admin override applies these last on refresh
export const CORE_FEATURE_KEYS = [
  'collaborators',
  'compileTimeout',
  'trackChanges',
  'versioning',
  'symbolPalette',
  'offlineMode',
  'gitBridge',
]

export const REFERENCES_KEYS = [
  'accountLinking',
  'library',
  'librarySync',
  'linkedBibFiles',
  'citeAutocomplete',
  'referencePicker',
  'liveReferenceSearch',
  'visualBibEditor',
]

// Integration, import/export, Python runner, Current page compile, PhiTeX, Typst, template, References and AI overrides are read by their own gates, not written to user.features
export const FEATURE_KEYS = [
  ...CORE_FEATURE_KEYS,
  'googleDrive',
  'githubSync',
  'gitlabSync',
  'giteaSync',
  'dropboxSync',
  'nextcloudSync',
  'pandocConversions',
  'bulkImport',
  'pythonRunner',
  'crossReferences', // read by its own gate, not written to user.features
  'currentPageCompile',
  'phitex',
  'typst',
  'templatePublishing',
  'templateStorage',
  ...REFERENCES_KEYS,
  'ai',
  'autoVersionLabels',
  'mcp',
  ...TOOL_GROUP_KEYS,
]

function isUserDoc(value) {
  return Boolean(value) && typeof value === 'object' && !(value instanceof ObjectId)
}

/**
 * The features the admin set for an account, {} when none. Takes a user id or
 * a user document that has featuresOverrides.
 */
export async function getAdminOverride(userIdOrUserDoc) {
  const user = isUserDoc(userIdOrUserDoc)
    ? userIdOrUserDoc
    : await db.users.findOne(
        { _id: new ObjectId(String(userIdOrUserDoc)) },
        { projection: { featuresOverrides: 1 } }
      )
  const entry = user?.featuresOverrides?.find(
    override => override.note === ADMIN_OVERRIDE_NOTE
  )
  return entry?.features ?? {}
}

/** True when an admin switched this feature off for the account. */
export async function isTurnedOff(userId, key) {
  return (await getAdminOverride(userId))[key] === false
}

/**
 * Sets (value) or removes (null) admin override keys on the account. The
 * native driver is used because a Mongoose sub-schema would drop googleDrive
 * and ai.
 */
export async function saveAdminOverride(userId, changes) {
  const _id = new ObjectId(String(userId))
  const set = {}
  const unset = {}
  const added = {}
  for (const [key, value] of Object.entries(changes)) {
    const path = `featuresOverrides.$.features.${key}`
    if (value === null) {
      unset[path] = ''
    } else {
      set[path] = value
      added[key] = value
    }
  }

  const update = {}
  if (Object.keys(set).length) update.$set = set
  if (Object.keys(unset).length) update.$unset = unset
  if (Object.keys(update).length) {
    const { matchedCount } = await db.users.updateOne(
      { _id, 'featuresOverrides.note': ADMIN_OVERRIDE_NOTE },
      update
    )
    if (matchedCount === 0 && Object.keys(added).length) {
      await db.users.updateOne(
        { _id },
        {
          $push: {
            featuresOverrides: {
              createdAt: new Date(),
              note: ADMIN_OVERRIDE_NOTE,
              features: added,
            },
          },
        }
      )
    }
  }
}

/**
 * The features an account really has, as their gates decide it: on, unless the
 * admin switched them off. Only what is on site-wide. The gates read the
 * override on every call; here it is read once.
 *
 * @param {string} userId
 * @param {Record<string, any>} overrides from getAdminOverride
 */
export async function effectiveFeatures(userId, overrides) {
  const aiOnSite = Boolean(Settings.aiAssist?.enabled)
  const mcpOnSite = Boolean(Settings.enableMcp)
  const ai = aiOnSite && overrides.ai !== false
  const mcp = mcpOnSite && overrides.mcp !== false
  // A tool group in the AI chat and MCP is on where either offers it
  const toolGroup = [aiOnSite || mcpOnSite, ai || mcp]
  // [key, on site-wide, without an admin switch]
  const gates = [
    ['githubSync', Settings.enableGithubSync],
    ['googleDrive', Settings.enableGoogleDriveSync],
    ['gitlabSync', Settings.enableGitlabSync],
    ['giteaSync', Settings.enableGiteaSync],
    ['dropboxSync', Settings.enableDropboxSync],
    ['nextcloudSync', Settings.enableNextcloudSync],
    ['pandocConversions', Settings.enablePandocConversions],
    ['bulkImport', Settings.enableBulkImport],
    ['pythonRunner', Settings.enablePythonRunner],
    // always on site-wide
    ['crossReferences', true],
    ['currentPageCompile', Settings.enableCurrentPageCompile],
    // for the projects that the user owns
    ['phitex', Settings.safeCompilers?.includes('phitex')],
    ['typst', Settings.safeCompilers?.includes('typst')],
    ['templatePublishing', Settings.enableTemplateGallery],
    ['symbolPalette', true],
    // the user still opts in on their settings page
    ['ai', true],
    ['autoVersionLabels', aiOnSite],
    ['gitBridge', Settings.enableGitBridge],
    ['mcp', Settings.enableMcp],
    // groups of AI chat and MCP tools
    ['readingTools', ...toolGroup],
    ['editingTools', ...toolGroup],
    ['compileTools', ...toolGroup],
    ['pdfTools', ...toolGroup],
    ['settingsTools', ...toolGroup],
    ['collaboratorTools', ...toolGroup],
    ['webTools', aiOnSite && Settings.aiAssist.webToolsEnabled, ai],
    ['connectorTools', aiOnSite, ai],
    ['projectTools', mcpOnSite, mcp],
    ['tagTools', mcpOnSite, mcp],
  ]
  const features = await effectiveReferences(userId)
  for (const [key, enabled, fallback = true] of gates) {
    if (!enabled) continue
    features[key] =
      typeof overrides[key] === 'boolean' ? overrides[key] : fallback
  }
  // As in the editor, the switch wins over the stored value, which a migration
  // can have set since
  if (typeof overrides.offlineMode === 'boolean') {
    features.offlineMode = overrides.offlineMode
  }
  // No template storage limit unless an admin set one, in MB
  if (Settings.enableTemplateGallery && typeof overrides.templateStorage === 'number') {
    features.templateStorage = overrides.templateStorage
  }
  return features
}

/** Effective access to each References feature, when on site-wide. */
async function effectiveReferences(userId) {
  if (!Settings.enableReferences) return {}
  const { getAccess } = await import(
    '../../../references/app/src/ReferencesAccess.mjs'
  )
  const access = await getAccess(userId)
  return Object.fromEntries(REFERENCES_KEYS.map(key => [key, access[key]]))
}

let installed = false

/**
 * Runtime wrapper on UserFeaturesUpdater.promises.updateFeatures, which
 * refreshFeatures calls through the object. The admin's core values replace the
 * computed ones; every other argument is passed on as it was.
 */
export function installAdminFeaturesOnRefresh() {
  if (installed) return
  installed = true
  const { updateFeatures } = UserFeaturesUpdater.promises
  UserFeaturesUpdater.promises.updateFeatures = async (
    userId,
    features,
    ...rest
  ) => {
    const adminOverride = await getAdminOverride(userId)
    const coreOverride = Object.fromEntries(
      Object.entries(adminOverride).filter(([key]) =>
        CORE_FEATURE_KEYS.includes(key)
      )
    )
    return await updateFeatures(userId, { ...features, ...coreOverride }, ...rest)
  }
}
