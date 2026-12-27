import Features from '../../../../app/src/infrastructure/Features.mjs'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'

/**
 * The administrator's per-user Google Drive switch, or undefined when the
 * account has no override. Overrides are stored on the user document.
 *
 * @param {string|ObjectId} userId
 * @returns {Promise<boolean|undefined>}
 */
async function getGoogleDriveAdminOverride(userId) {
  const user = await db.users.findOne(
    { _id: typeof userId === 'string' ? new ObjectId(userId) : userId },
    { projection: { featuresOverrides: 1 } }
  )
  const override = user?.featuresOverrides?.find(
    entry => entry.note === 'admin-panel'
  )?.features?.googleDrive
  return typeof override === 'boolean' ? override : undefined
}

/**
 * Whether the account may use Google Drive sync. The site flag must be on; an
 * administrator override per user decides when set (true grants, false denies).
 *
 * @param {string|ObjectId} userId
 * @returns {Promise<boolean>}
 */
async function hasGoogleDriveAccess(userId) {
  if (!userId || !Features.hasFeature('google-drive-sync')) return false
  const override = await getGoogleDriveAdminOverride(userId)
  return typeof override === 'boolean' ? override : true
}

export { getGoogleDriveAdminOverride, hasGoogleDriveAccess }
export default { getGoogleDriveAdminOverride, hasGoogleDriveAccess }
