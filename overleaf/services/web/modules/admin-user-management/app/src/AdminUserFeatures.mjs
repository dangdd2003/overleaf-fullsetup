import Settings from '@overleaf/settings'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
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

// Integration, import/export, Python runner, References and AI overrides are read by their own gates, not written to user.features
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
  ...REFERENCES_KEYS,
  'ai',
  'mcp',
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

export async function effectiveGithubSync(userId) {
  if (!Settings.enableGithubSync) return undefined
  const { default: GitHubCredentialsManager } = await import(
    '../../../github-sync/app/src/GitHubCredentialsManager.mjs'
  )
  return await GitHubCredentialsManager.promises.hasAccess(userId)
}

/** Effective integration access: on, unless an admin switched it off. */
export async function effectiveSyncFeatures(userId) {
  const enabled = {
    googleDrive: Settings.enableGoogleDriveSync,
    gitlabSync: Settings.enableGitlabSync,
    giteaSync: Settings.enableGiteaSync,
    dropboxSync: Settings.enableDropboxSync,
    nextcloudSync: Settings.enableNextcloudSync,
  }
  const keys = Object.keys(enabled).filter(key => enabled[key])
  if (!keys.length) return {}
  const overrides = await getAdminOverride(userId)
  return Object.fromEntries(keys.map(key => [key, overrides[key] !== false]))
}

/** Effective access to the import/export features and Python runner, when on site-wide. */
export async function effectiveImportExport(userId) {
  const features = {}
  if (Settings.enablePandocConversions) {
    const { hasAccess } = await import(
      '../../../pandoc-conversions/app/src/PandocAccess.mjs'
    )
    features.pandocConversions = await hasAccess(userId)
  }
  if (Settings.enableBulkImport) {
    const { hasAccess } = await import(
      '../../../bulk-import/app/src/BulkImportAccess.mjs'
    )
    features.bulkImport = await hasAccess(userId)
  }
  if (Settings.enablePythonRunner) {
    const { hasAccess } = await import(
      '../../../python-runner/app/src/PythonRunnerAccess.mjs'
    )
    features.pythonRunner = await hasAccess(userId)
  }
  return features
}

/** Effective access to each References feature, when on site-wide. */
export async function effectiveReferences(userId) {
  if (!Settings.enableReferences) return {}
  const { getAccess } = await import(
    '../../../references/app/src/ReferencesAccess.mjs'
  )
  const access = await getAccess(userId)
  return Object.fromEntries(REFERENCES_KEYS.map(key => [key, access[key]]))
}

/**
 * Effective Git bridge, MCP server, symbol palette and AI access: on, unless
 * an admin switched them off. Git bridge and MCP only when on site-wide.
 */
export async function effectiveAccessFeatures(userId) {
  const overrides = await getAdminOverride(userId)
  const features = {
    symbolPalette: overrides.symbolPalette !== false,
    // the user still opts in on their settings page
    ai: overrides.ai !== false,
  }
  if (Settings.enableGitBridge) features.gitBridge = overrides.gitBridge !== false
  if (Settings.enableMcp) features.mcp = overrides.mcp !== false
  return features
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
