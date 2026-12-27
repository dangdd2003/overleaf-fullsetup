// The space a user's uploaded templates take: the ZIPs uploaded on the
// template management page and the PDFs compiled from them. Templates
// published from a project do not count.
import { getAdminOverride } from '../../../../admin-user-management/app/src/AdminUserFeatures.mjs'
import { uploadsCol } from '../persistence/Collections.mjs'

export const MB = 1024 * 1024

/**
 * @param {import('mongodb').ObjectId} owner
 */
export async function getUsedBytes(owner) {
  const col = await uploadsCol()
  const docs = await col
    .find(
      { owner, sourceProjectId: { $exists: false } },
      { projection: { size: 1 } }
    )
    .toArray()
  return docs.reduce((total, doc) => total + (doc.size || 0), 0)
}

/**
 * The limit is the one an admin set for this user, in MB; without one there is
 * no limit and limitBytes is null.
 * @param {import('mongodb').ObjectId} owner
 */
export async function getStorage(owner) {
  const [usedBytes, override] = await Promise.all([
    getUsedBytes(owner),
    getAdminOverride(String(owner)),
  ])
  const { templateStorage } = override
  return {
    usedBytes,
    limitBytes: templateStorage ? templateStorage * MB : null,
  }
}

export default { getStorage, getUsedBytes }
