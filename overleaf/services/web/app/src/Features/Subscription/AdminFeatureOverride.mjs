// The site admin's per-user switches live in one featuresOverrides entry with
// this note (written by the admin-user-management module).
export const ADMIN_OVERRIDE_NOTE = 'admin-panel'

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
 * the admin did not set it.
 *
 * @param {string|ObjectId} userId
 * @param {string} key
 * @returns {Promise<boolean|number|undefined>}
 */
export async function getAdminFeatureOverride(userId, key) {
  return (await getAdminFeatureOverrides(userId))[key] ?? undefined
}
