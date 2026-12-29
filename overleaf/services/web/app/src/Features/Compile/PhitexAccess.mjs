import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { getAdminFeatureOverride } from '../Subscription/AdminFeatureOverride.mjs'
import { canUseTypst } from './TypstAccess.mjs'

/**
 * PhiTeX for the projects of a user: every project when it is on site-wide,
 * unless a site admin switched it off for the account of the project owner.
 *
 * @param {string|ObjectId|null|undefined} ownerId
 * @returns {Promise<boolean>}
 */
export async function hasPhitexAccess(ownerId) {
  if (!Settings.safeCompilers?.includes('phitex')) return false
  try {
    return (await getAdminFeatureOverride(ownerId, 'phitex')) !== false
  } catch (err) {
    logger.warn({ err, ownerId }, 'PhiTeX off: could not check access')
    return false
  }
}

/**
 * The compilers for the projects of a user.
 *
 * @param {string|ObjectId|null|undefined} ownerId
 * @returns {Promise<string[]>}
 */
export async function getSafeCompilers(ownerId) {
  const phitex = await hasPhitexAccess(ownerId)
  const typst = await canUseTypst(ownerId)
  return Settings.safeCompilers.filter(
    compiler =>
      (compiler !== 'phitex' || phitex) && (compiler !== 'typst' || typst)
  )
}
