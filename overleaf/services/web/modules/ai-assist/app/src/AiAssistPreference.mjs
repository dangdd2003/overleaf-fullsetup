import { User } from '../../../../app/src/models/User.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import { expressify } from '@overleaf/promise-utils'

// Read the account on every request or dispatch: another browser may have
// disabled AI since the session, editor page, or run was created.
export async function isAiEnabled(userId) {
  if (!userId) return false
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
  if (adminOverride?.features?.ai === false) return false
  return user?.aiFeatures?.enabled === true
}

export const requireAiEnabled = expressify(async (req, res, next) => {
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (!userId) return res.sendStatus(401)
  if (!(await isAiEnabled(userId))) {
    return res.status(403).json({ code: 'aiFeaturesDisabled' })
  }
  next()
})
