import { getAdminOverride } from '../../../admin-user-management/app/src/AdminUserFeatures.mjs'

/** On for every user; an admin can switch it off for one account. */
export async function hasAccess(userId) {
  if (!userId) return false
  const override = (await getAdminOverride(userId)).crossReferences
  return typeof override === 'boolean' ? override : true
}
