import Settings from '@overleaf/settings'
import { User } from '../../../../app/src/models/User.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import { expressify } from '@overleaf/promise-utils'

async function readAccount(userId) {
  const user = await User.findById(userId, {
    aiFeatures: 1,
    featuresOverrides: 1,
  })
    .lean()
    .exec()
  // An administrator can switch AI off for the account (admin-panel override)
  const adminOverride = user?.featuresOverrides?.find(
    override => override.note === 'admin-panel'
  )
  return {
    turnedOffByAdmin: adminOverride?.features?.ai === false,
    aiFeatures: user?.aiFeatures,
  }
}

// Read the account on every request or dispatch: another browser may have
// disabled AI since the session, editor page, or run was created.
export async function isAiEnabled(userId) {
  if (!userId) return false
  const { turnedOffByAdmin, aiFeatures } = await readAccount(userId)
  return !turnedOffByAdmin && aiFeatures?.enabled === true
}

/**
 * Why AI and MCP may not comment on or suggest changes to this user's
 * projects, or null when they may. The user switches it on in the AI settings.
 * Read on every use, like isAiEnabled.
 *
 * @returns {Promise<string | null>}
 */
export async function reviewToolsRefusal(userId) {
  if (!Settings.enableCollaboration) {
    return 'Comments and tracked changes are not enabled on this server.'
  }
  if (!userId) return 'A signed-in user is required.'
  const { turnedOffByAdmin, aiFeatures } = await readAccount(userId)
  if (turnedOffByAdmin) {
    return 'An administrator turned AI features off for this account.'
  }
  if (aiFeatures?.reviewTools !== true) {
    return 'AI comments and suggestions are off. The user can turn them on in Account settings, under AI features.'
  }
  return null
}

export const requireAiEnabled = expressify(async (req, res, next) => {
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (!userId) return res.sendStatus(401)
  if (!(await isAiEnabled(userId))) {
    return res.status(403).json({ code: 'aiFeaturesDisabled' })
  }
  next()
})
