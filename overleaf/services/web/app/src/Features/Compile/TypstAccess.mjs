import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { getAdminFeatureOverride } from '../Subscription/AdminFeatureOverride.mjs'

/**
 * Typst for the projects of a user. Only the site switch and
 * a site admin's `typst` switch for the project owner turn it off.
 *
 * @param {string|ObjectId|null|undefined} ownerId
 * @returns {Promise<boolean>}
 */
export async function canUseTypst(ownerId) {
  if (!Settings.safeCompilers?.includes('typst')) return false
  try {
    return (await getAdminFeatureOverride(ownerId, 'typst')) !== false
  } catch (err) {
    logger.warn({ err, ownerId }, 'Typst off: could not check the admin switch')
    return false
  }
}

/**
 * The version that compiles a project: the first of the list when the project
 * has none, or one that is not on the list (ALL_TYPST_VERSIONS).
 *
 * @param {{ typstVersion?: string } | null | undefined} project
 * @returns {string}
 */
export function getTypstVersion(project) {
  const versions = Settings.typstVersions
  return versions.includes(project?.typstVersion)
    ? project.typstVersion
    : versions[0]
}
