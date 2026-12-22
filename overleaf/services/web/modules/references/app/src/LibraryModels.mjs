import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { matchTokensOf } from './MatchTokens.mjs'

/**
 * Upstream declares the library collections, and its migrations (tagged
 * `saas`, so they never run here) define their fields and indexes. This module
 * keeps the same document shape and index names.
 *
 * libraryReferences: one reference in one user's My Library
 *   userId       ObjectId
 *   type         biblatex entry type, lower case
 *   key          citation key
 *   fields       [{ name, value }] raw BibTeX values, lower-case names
 *   searchText   normalised key, author, title, journal and year
 *   matchTokens  { doi, authorTitleYear }, each only when it can be made;
 *                finds the same paper again
 *   sources      {} for a manual entry, else one of
 *                { zotero|mendeley: { libraryType: 'user'|'group', libraryId,
 *                  itemKey, citeKey, collections: [collectionId] } }
 *                (read-only entry; citeKey is the provider's citation key)
 *   size         bytes as BibTeX, counted against the Library size
 *   createdAt, updatedAt, trashedAt (manual entries only)
 *
 * librarySyncStates: one synced provider library of one user
 *   userId, provider, libraryType, libraryId
 *   collections  [{ id, name }] ticked in Sync settings ([] = whole library)
 *   changed      true until a changed selection has been synced
 *   cursor       Zotero library version (number) or Mendeley timestamp (string)
 *   attemptedAt, lastSyncedAt, error (short code, null when the last sync worked)
 *
 * librarySyncJobs: the sync queue, at most one active job per user
 *   userId, active: true while queued or running, lease (token of the process
 *   running it), leaseExpiresAt, again (run once more), createdAt, finishedAt
 */

export const TRASH_RETENTION_DAYS = 30
const DAY_IN_SECONDS = 24 * 60 * 60

const sourceIndexes = provider => [
  {
    key: {
      userId: 1,
      [`sources.${provider}.libraryType`]: 1,
      [`sources.${provider}.libraryId`]: 1,
      [`sources.${provider}.itemKey`]: 1,
    },
    name: `userId_1_sources.${provider}.libraryType_1_sources.${provider}.libraryId_1_sources.${provider}.itemKey_1`,
    unique: true,
    partialFilterExpression: {
      [`sources.${provider}.itemKey`]: { $exists: true },
    },
  },
]

const INDEXES = {
  libraryReferences: [
    {
      key: { userId: 1, updatedAt: 1, _id: 1 },
      name: 'userId_1_updatedAt_1__id_1',
    },
    { key: { userId: 1, key: 1 }, name: 'userId_1_key_1' },
    // Finds the same paper again (upstream's match indexes)
    {
      key: { userId: 1, 'matchTokens.doi': 1 },
      name: 'userId_1_matchTokens.doi_1',
      partialFilterExpression: { 'matchTokens.doi': { $exists: true } },
    },
    {
      key: { userId: 1, 'matchTokens.authorTitleYear': 1 },
      name: 'userId_1_matchTokens.authorTitleYear_1',
      partialFilterExpression: {
        'matchTokens.authorTitleYear': { $exists: true },
      },
    },
    // A search filters on the index and only loads the entries it returns
    { key: { userId: 1, searchText: 1 }, name: 'userId_1_searchText_1' },
    {
      key: { userId: 1, trashedAt: 1, _id: 1 },
      name: 'userId_1_trashedAt_1__id_1',
      partialFilterExpression: { trashedAt: { $exists: true } },
    },
    // Mongo itself empties the trash, in place of upstream's daily cron
    {
      key: { trashedAt: 1 },
      name: 'trashedAt_1',
      partialFilterExpression: { trashedAt: { $exists: true } },
      expireAfterSeconds: TRASH_RETENTION_DAYS * DAY_IN_SECONDS,
    },
    ...sourceIndexes('zotero'),
    ...sourceIndexes('mendeley'),
  ],
  librarySyncStates: [
    {
      key: { userId: 1, provider: 1, libraryType: 1, libraryId: 1 },
      name: 'userId_1_provider_1_libraryType_1_libraryId_1',
      unique: true,
    },
  ],
  librarySyncJobs: [
    {
      key: { userId: 1 },
      name: 'userId_1_active',
      unique: true,
      partialFilterExpression: { active: true },
    },
    { key: { active: 1, leaseExpiresAt: 1 }, name: 'active_1_leaseExpiresAt_1' },
    {
      key: { finishedAt: 1 },
      name: 'finishedAt_1',
      expireAfterSeconds: DAY_IN_SECONDS,
    },
  ],
}

// Mongoose autoIndex is off in this app; the module creates its own indexes,
// and only when enabled.
export async function ensureIndexes() {
  // The match indexes are only made once every entry has its tokens, so a
  // start after that needs no scan for entries without them
  if (!(await hasIndex('libraryReferences', 'userId_1_matchTokens.doi_1'))) {
    await addMissingMatchTokens()
  }
  for (const [collection, indexes] of Object.entries(INDEXES)) {
    for (const { key, ...options } of indexes) {
      await db[collection].createIndex(key, options)
    }
  }
}

async function hasIndex(collection, name) {
  try {
    const indexes = await db[collection].indexes()
    return indexes.some(index => index.name === name)
  } catch (err) {
    // A new install has no collection yet
    if (err.codeName === 'NamespaceNotFound') return false
    throw err
  }
}

/** Gives entries stored before match tokens existed their tokens. */
async function addMissingMatchTokens() {
  const cursor = db.libraryReferences.find(
    { matchTokens: { $exists: false } },
    { projection: { fields: 1 } }
  )
  let batch = []
  const flush = async () => {
    if (batch.length > 0) await db.libraryReferences.bulkWrite(batch)
    batch = []
  }
  for await (const { _id, fields = [] } of cursor) {
    const record = Object.fromEntries(fields.map(({ name, value }) => [name, value]))
    batch.push({
      updateOne: {
        filter: { _id },
        update: { $set: { matchTokens: matchTokensOf(record) } },
      },
    })
    if (batch.length === 500) await flush()
  }
  await flush()
}

/** Bytes of the user's references outside the trash, all sources together. */
export async function getUsedBytes(userId, { except } = {}) {
  const [row] = await db.libraryReferences
    .aggregate([
      {
        $match: {
          userId: new ObjectId(String(userId)),
          trashedAt: { $exists: false },
          // A sync replaces this provider's entries, so it leaves them out
          ...(except && { [`sources.${except}`]: { $exists: false } }),
        },
      },
      { $group: { _id: null, bytes: { $sum: '$size' } } },
    ])
    .toArray()
  return row?.bytes ?? 0
}

export async function deleteUserReferences(userId) {
  const owner = { userId: new ObjectId(String(userId)) }
  await db.libraryReferences.deleteMany(owner)
  await db.librarySyncStates.deleteMany(owner)
  await db.librarySyncJobs.deleteMany(owner)
}
