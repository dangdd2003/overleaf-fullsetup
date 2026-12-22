import { configCol } from '../persistence/Collections.mjs'

// Admin setting, stored in the config collection:
//   allowUserSubmissions  off by default. When on, users who are not admins
//                         can submit templates from their projects; an admin
//                         approves each one before it is listed. Admins can
//                         always publish.
const DOC_ID = 'publishSettings'
const CACHE_MS = 30_000

let cached = null

/**
 * @returns {Promise<{ allowUserSubmissions: boolean }>}
 */
export async function get() {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value
  const col = await configCol()
  const doc = await col.findOne({ _id: DOC_ID })
  const value = { allowUserSubmissions: doc?.allowUserSubmissions === true }
  cached = { at: Date.now(), value }
  return value
}

/**
 * Saves the given settings; omitted ones are kept. Throws code
 * 'invalid_allow_user_submissions' for a bad value.
 */
export async function save({ allowUserSubmissions } = {}) {
  const set = {}
  if (allowUserSubmissions !== undefined) {
    if (typeof allowUserSubmissions !== 'boolean') {
      const err = new Error('allowUserSubmissions must be true or false')
      err.code = 'invalid_allow_user_submissions'
      throw err
    }
    set.allowUserSubmissions = allowUserSubmissions
  }
  const col = await configCol()
  await col.updateOne(
    { _id: DOC_ID },
    { $set: { ...set, updatedAt: new Date() } },
    { upsert: true }
  )
  cached = null
  return get()
}

export function resetForTests() {
  cached = null
}

export default { get, save, resetForTests }
