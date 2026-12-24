import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { getAdminFeatureOverride } from '../Subscription/AdminFeatureOverride.mjs'

/**
 * Whether a user may use fast compile: every logged-in user when it is on
 * site-wide, unless a site admin switched it off for the account.
 *
 * @param {string|ObjectId|null|undefined} userId
 * @returns {Promise<boolean>}
 */
export async function hasFastCompileAccess(userId) {
  if (!Settings.enableFastCompile || !userId) return false
  try {
    return (await getAdminFeatureOverride(userId, 'fastCompile')) !== false
  } catch (err) {
    logger.warn({ err, userId }, 'fast compile off: could not check access')
    return false
  }
}
