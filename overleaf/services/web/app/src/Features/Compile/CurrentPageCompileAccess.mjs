import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { getAdminFeatureOverride } from '../Subscription/AdminFeatureOverride.mjs'

/**
 * Whether a user may use current page compile: every logged-in user when it is
 * on site-wide, unless a site admin switched it off for the account.
 *
 * @param {string|ObjectId|null|undefined} userId
 * @returns {Promise<boolean>}
 */
export async function hasCurrentPageCompileAccess(userId) {
  if (!Settings.enableCurrentPageCompile || !userId) return false
  try {
    return (
      (await getAdminFeatureOverride(userId, 'currentPageCompile')) !== false
    )
  } catch (err) {
    logger.warn(
      { err, userId },
      'current page compile off: could not check access'
    )
    return false
  }
}
