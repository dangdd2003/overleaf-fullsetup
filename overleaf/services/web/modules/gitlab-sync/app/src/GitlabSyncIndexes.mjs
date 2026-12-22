import logger from '@overleaf/logger'
import {
  getCollectionInternal,
  waitForDb,
} from '../../../../app/src/infrastructure/mongodb.mjs'

// Core turns Mongoose's autoIndex off, so these are created from the module's
// startup while the feature is on. Names are distinct from upstream's.
const GITLAB_SYNC_INDEXES = {
  gitlabSyncUserCredentials: [
    { unique: true, key: { user_id: 1 }, name: 'user_id_1_unique' },
  ],
  gitlabSyncProjectStates: [
    { unique: true, key: { project_id: 1 }, name: 'project_id_1_unique' },
    { key: { user_id: 1 }, name: 'user_id_1_states' },
  ],
}

export async function ensureGitlabSyncIndexes() {
  await waitForDb()
  for (const [collectionName, indexes] of Object.entries(GITLAB_SYNC_INDEXES)) {
    const collection = await getCollectionInternal(collectionName)
    for (const { key, ...options } of indexes) {
      try {
        await collection.createIndex(key, options)
      } catch (err) {
        logger.error(
          { err, collectionName, index: options.name },
          '[GitLabSync] index not created'
        )
      }
    }
  }
}

export default { ensureGitlabSyncIndexes }
