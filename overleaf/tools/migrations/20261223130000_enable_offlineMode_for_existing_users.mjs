import { db } from './lib/mongodb.mjs'
import { batchedUpdate } from '@overleaf/mongo-utils/batchedUpdate.js'

// New users get offlineMode from defaultFeatures. Existing users have the old
// default stored on their account, so it is switched on here.
const tags = ['server-ce']

const migrate = async () => {
  await batchedUpdate(
    db.users,
    { 'features.offlineMode': { $ne: true } },
    { $set: { 'features.offlineMode': true } }
  )
}

// No rollback: the previous per-user value is not kept.
const rollback = async () => {}

export default {
  tags,
  migrate,
  rollback,
}
