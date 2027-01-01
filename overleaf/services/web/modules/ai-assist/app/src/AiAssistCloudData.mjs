import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { promiseMapWithLimit } from '@overleaf/promise-utils'
import Settings from '@overleaf/settings'
import { openDataFiles } from '../../../../app/src/infrastructure/DataFiles.mjs'
import { getCollectionInternal } from '../../../../app/src/infrastructure/mongodb.mjs'

// Where the assistant's data is when it is not kept in local files, which is
// when Settings.aiConversationFiles is set: the contents of chats and checkpoints in S3,
// everything that is listed, counted, searched or small in MongoDB. The stores
// import this only then.

export const files = openDataFiles(Settings.aiConversationFiles)

export const chats = await getCollectionInternal('aiAssistChats')
export const checkpoints = await getCollectionInternal('aiAssistCheckpoints')
export const preferences = await getCollectionInternal('aiAssistPreferences')
export const languageChecks = await getCollectionInternal(
  'aiAssistLanguageChecks'
)
/**
 * One document per S3 folder `<kind>/<projectId>-<userId>`, made before the
 * first file in it, so that deleting a user or a project finds every file,
 * also one whose save broke off.
 */
export const folders = await getCollectionInternal('aiAssistFolders')

/** S3 requests that one operation has in flight at most. */
const CONCURRENCY = 16

export const inParallel = (items, task) =>
  promiseMapWithLimit(CONCURRENCY, [...items], task)

export const pack = promisify(gzip)
const gunzipAsync = promisify(gunzip)
export const unpack = async content => (await gunzipAsync(content)).toString()

export const lower = id => String(id).toLowerCase()

export function folderOf(projectId, userId) {
  return `${lower(projectId)}-${lower(userId)}`
}

/** Notes that there may be files in this folder. `fields` are set on it too. */
export async function registerFolder(kind, projectId, userId, fields = null) {
  await folders.updateOne(
    { _id: `${kind}/${folderOf(projectId, userId)}` },
    {
      $setOnInsert: {
        kind,
        projectId: lower(projectId),
        userId: lower(userId),
      },
      ...(fields && { $set: fields }),
    },
    { upsert: true }
  )
}

/**
 * Removes the documents and files of one kind that match `owner`, a `userId`
 * or a `projectId`. The note of a folder goes last, so a removal that failed
 * can be repeated.
 */
export async function removeFolders(kind, collection, owner) {
  const [noted, used] = await Promise.all([
    folders.find({ kind, ...owner }).toArray(),
    collection
      .aggregate([
        { $match: owner },
        { $group: { _id: { projectId: '$projectId', userId: '$userId' } } },
      ])
      .toArray(),
  ])
  const ids = new Set([
    ...noted.map(({ _id }) => _id),
    ...used.map(({ _id }) => `${kind}/${folderOf(_id.projectId, _id.userId)}`),
  ])
  await collection.deleteMany(owner)
  await inParallel(ids, async _id => {
    await files.removeAll(`${_id}/`)
    await folders.deleteOne({ _id })
  })
}

export async function totalBytes(collection, match) {
  const [row] = await collection
    .aggregate([
      { $match: match },
      { $group: { _id: null, bytes: { $sum: '$bytes' } } },
    ])
    .toArray()
  return row?.bytes ?? 0
}
