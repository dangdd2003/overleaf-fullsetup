import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { generateCitationKey } from '../../shared/generated-key.mts'
import { toBibtex } from './BibtexCodec.mjs'
import { baseCitationKey, cleanKey, searchTextOf } from './LibraryManager.mjs'
import { getUsedBytes } from './LibraryModels.mjs'
import { matchTokensOf } from './MatchTokens.mjs'
import { documentToEntry } from './MendeleyEntries.mjs'
import * as MendeleyClient from './MendeleyClient.mjs'
import { ProviderError } from './ProviderError.mjs'
import { PROVIDERS, getAccess } from './ReferencesAccess.mjs'
import { noteZoteroVersion } from './ReferencesSearch.mjs'
import * as ZoteroClient from './ZoteroClient.mjs'
import { zoteroItemToEntry } from './ZoteroEntries.mjs'

// Upstream's Bull queues do nothing outside overleaf.com, so the queue is a
// Mongo job with a lease: one per user, and one left by a stopped process is
// taken over once its lease has run out.
const LEASE_MS = 2 * 60 * 1000
const RENEW_MS = 30 * 1000
const MAX_RUNNING = 5

const CLIENTS = { zotero: ZoteroClient, mendeley: MendeleyClient }

const owner = userId => ({ userId: new ObjectId(String(userId)) })
const sizeOf = entry => Buffer.byteLength(toBibtex(entry), 'utf8')

const toRecord = fields =>
  Object.fromEntries(fields.map(({ name, value }) => [name, value]))

/** The stored entries that came from one provider library. */
const libraryFilter = (state, extra = {}) => ({
  ...owner(state.userId),
  [`sources.${state.provider}.libraryType`]: state.libraryType,
  [`sources.${state.provider}.libraryId`]: state.libraryId,
  ...extra,
})

export async function getSyncOverview(userId) {
  const [states, job] = await Promise.all([
    db.librarySyncStates.find(owner(userId)).toArray(),
    db.librarySyncJobs.findOne({
      ...owner(userId),
      active: true,
      leaseExpiresAt: { $gt: new Date() },
    }),
  ])
  const providers = {}
  for (const state of states) {
    providers[state.provider] ??= { libraries: [] }
    providers[state.provider].libraries.push({
      libraryType: state.libraryType,
      libraryId: state.libraryId,
      collections: state.collections,
      lastSyncedAt: state.lastSyncedAt ?? null,
      error: state.error ?? null,
    })
  }
  return { running: Boolean(job), providers }
}

/** Saves what is ticked in Sync settings and syncs it. [] stops the sync. */
export async function setSyncedLibraries(userId, provider, libraries) {
  const client = CLIENTS[provider]
  const { accountId } = await client.getAccount(userId)
  const wanted = new Map()
  for (const { libraryType, libraryId, collections } of libraries) {
    const valid =
      client.isLibraryId(libraryId) &&
      (libraryType === 'group' || libraryId === accountId) &&
      collections.every(({ id }) => client.isCollectionId(id))
    if (!valid) throw new ProviderError('not_found', 'invalid library')
    wanted.set(`${libraryType}:${libraryId}`, {
      libraryType,
      libraryId,
      collections: collections.map(({ id, name }) => ({ id, name })),
    })
  }
  const states = await db.librarySyncStates
    .find({ ...owner(userId), provider })
    .toArray()
  for (const state of states) {
    if (wanted.has(`${state.libraryType}:${state.libraryId}`)) continue
    await db.librarySyncStates.deleteOne({ _id: state._id })
    await db.libraryReferences.deleteMany(libraryFilter(state))
  }
  for (const { libraryType, libraryId, collections } of wanted.values()) {
    await db.librarySyncStates.updateOne(
      { ...owner(userId), provider, libraryType, libraryId },
      { $set: { collections, changed: true, error: null } },
      { upsert: true }
    )
  }
  // The provider's answer above can take a while
  const { librarySync } = await getAccess(userId)
  if (!librarySync) return { queued: false }
  return await requestSync(userId, { force: true })
}

/** Unlinking removes the provider's sync settings and its synced entries. */
export async function removeProvider(userId, provider) {
  await db.librarySyncStates.deleteMany({ ...owner(userId), provider })
  await db.libraryReferences.deleteMany({
    ...owner(userId),
    [`sources.${provider}`]: { $exists: true },
  })
}

/**
 * Queues a sync of everything ticked. Without `force`, only when the last one
 * is older than the sync interval. The caller checks access to Library sync.
 * @returns {Promise<{ queued: boolean }>}
 */
export async function requestSync(userId, { force = false } = {}) {
  const states = await db.librarySyncStates.find(owner(userId)).toArray()
  if (states.length === 0) return { queued: false }
  const dueBefore =
    Date.now() - Settings.references.syncIntervalMinutes * 60 * 1000
  const due = states.some(
    ({ attemptedAt }) => !attemptedAt || attemptedAt.getTime() < dueBefore
  )
  if (!force && !due) return { queued: false }

  const now = new Date()
  const lease = crypto.randomUUID()
  const claim = { lease, leaseExpiresAt: new Date(now.getTime() + LEASE_MS) }
  try {
    await db.librarySyncJobs.insertOne({
      ...owner(userId),
      active: true,
      createdAt: now,
      ...claim,
    })
  } catch (error) {
    if (error.code !== 11000) throw error
    const takenOver = await db.librarySyncJobs.updateOne(
      { ...owner(userId), active: true, leaseExpiresAt: { $lt: now } },
      { $set: claim }
    )
    if (takenOver.modifiedCount === 0) {
      // One is already running; a changed selection needs another pass
      if (force) {
        await db.librarySyncJobs.updateOne(
          { ...owner(userId), active: true },
          { $set: { again: true } }
        )
      }
      return { queued: force }
    }
  }
  runJob(userId, lease).catch(err => {
    logger.error({ err, userId }, 'references: library sync job failed')
  })
  return { queued: true }
}

let running = 0
const waiting = []

async function runJob(userId, lease) {
  const job = { ...owner(userId), active: true, lease }
  const renewal = setInterval(() => {
    db.librarySyncJobs
      .updateOne(job, {
        $set: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) },
      })
      .catch(err => logger.warn({ err, userId }, 'could not renew sync lease'))
  }, RENEW_MS)
  renewal.unref()
  if (running >= MAX_RUNNING) {
    await new Promise(resolve => waiting.push(resolve))
  }
  running++
  try {
    for (;;) {
      await db.librarySyncJobs.updateOne(job, { $unset: { again: '' } })
      await syncUser(userId)
      const finished = await db.librarySyncJobs.updateOne(
        { ...job, again: { $ne: true } },
        { $set: { finishedAt: new Date() }, $unset: { active: '' } }
      )
      if (finished.modifiedCount > 0) return
      // Either another pass was asked for, or the lease went to someone else
      if (!(await db.librarySyncJobs.findOne(job))) return
    }
  } catch (error) {
    await db.librarySyncJobs.updateOne(job, {
      $set: { finishedAt: new Date() },
      $unset: { active: '' },
    })
    throw error
  } finally {
    clearInterval(renewal)
    running--
    waiting.shift()?.()
  }
}

async function syncUser(userId) {
  for (const provider of PROVIDERS) {
    const access = await getAccess(userId)
    if (!access.librarySync || !access.providers[provider]) continue
    const states = await db.librarySyncStates
      .find({ ...owner(userId), provider })
      .toArray()
    if (states.length === 0) continue
    const full = await syncProvider(
      userId,
      provider,
      states,
      access.librarySizeBytes
    )
    // The Library is out of space: the sync stops here
    if (full) return
  }
}

const SYNC_ERRORS = ['relink', 'library_full']

/** @returns {Promise<boolean>} whether it stopped because the Library is full */
async function syncProvider(userId, provider, states, limitBytes) {
  const saveResult = async (state, result) => {
    // Only while the selection is still the one that was synced
    await db.librarySyncStates.updateOne(
      { _id: state._id, collections: state.collections },
      { $set: { attemptedAt: new Date(), ...result } }
    )
  }
  let pending = states
  try {
    const account = await CLIENTS[provider].getAccount(userId)
    const taken = new Set(
      (
        await db.libraryReferences
          .find({ ...owner(userId), trashedAt: { $exists: false } })
          .project({ key: 1 })
          .toArray()
      ).map(({ key }) => key)
    )
    // Entries are fetched and stored until the next one would not fit. Ones
    // that do not grow the Library always go in, even when it is full.
    const space = { usedBytes: 0, limitBytes }
    for (const state of states) {
      const stored = await loadStored(state)
      const plan =
        provider === 'zotero'
          ? await planZotero(account, state, stored)
          : await planMendeley(account, state, stored)
      // Read after the plan, which can take long, as the user can add entries
      space.usedBytes = await getUsedBytes(userId)
      const complete = await applyPlan({ state, stored, ...plan }, taken, space)
      if (provider === 'zotero') {
        await noteZoteroVersion(account, state, plan.cursor)
      }
      if (complete) {
        await saveResult(state, {
          cursor: plan.cursor,
          changed: false,
          lastSyncedAt: new Date(),
          error: null,
        })
        pending = pending.filter(left => left !== state)
      }
      // Unticked or unlinked while it was being synced
      if (!(await db.librarySyncStates.findOne({ _id: state._id }))) {
        await db.libraryReferences.deleteMany(libraryFilter(state))
      }
      if (!complete) {
        // The cursor stays, so the next sync fetches what was left
        for (const left of pending) {
          await saveResult(left, { error: 'library_full' })
        }
        return true
      }
    }
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
    const code = SYNC_ERRORS.includes(error.code)
      ? error.code
      : 'provider_error'
    logger.warn({ err: error, userId, provider }, 'library sync failed')
    for (const state of pending) await saveResult(state, { error: code })
  }
  return false
}

/** What is stored for a library, by provider item id. */
export async function loadStored(state) {
  const path = `sources.${state.provider}`
  const docs = await db.libraryReferences
    .find(libraryFilter(state))
    .project({ key: 1, size: 1, [path]: 1 })
    .toArray()
  return new Map(
    docs.map(({ _id, key, size, sources }) => {
      const source = sources[state.provider]
      return [source.itemKey, { _id, key, size, ...source }]
    })
  )
}

/** The ticked collections each item is in, from { collectionId: itemIds }. */
function membershipOf(idsByCollection) {
  const membership = new Map()
  for (const [collectionId, ids] of Object.entries(idsByCollection)) {
    for (const id of ids) {
      membership.set(id, [...(membership.get(id) ?? []), collectionId])
    }
  }
  return membership
}

// A ticked collection that was deleted is an empty one
const emptyWhenMissing = async (promise, empty) => {
  try {
    return await promise
  } catch (error) {
    if (error.code === 'not_found') return empty
    throw error
  }
}

/**
 * Whether a stored entry lacks its provider's citation key, so a sync
 * downloads it again even when the provider has not changed it. Zotero's
 * export always has a key, so an empty one was stored by an older version;
 * a Mendeley document without a key has none to give.
 */
function lacksProviderKey(provider, { key, citeKey }) {
  const providerKey = cleanKey(citeKey)
  if (providerKey) return providerKey !== key
  return provider === 'zotero' && !citeKey
}

const lackingProviderKey = (provider, stored) =>
  [...stored].filter(([, entry]) => lacksProviderKey(provider, entry)).map(([id]) => id)

/** `wanted`, and the stored entries without their provider's key. */
function withLacking(wanted, lacking, removed) {
  const gone = new Set(removed)
  return [...new Set([...wanted, ...lacking.filter(id => !gone.has(id))])]
}

/**
 * What to write and remove for one library:
 * { wanted: [id], load: ids => [{ id, entry }], removed: [id],
 *   membership: Map | null, cursor }
 * `load` fetches the entries, so they are only downloaded while they fit.
 */
export async function planZotero(account, state, stored) {
  const first = state.cursor == null
  const changes = await ZoteroClient.getItemVersions(account, state, {
    since: first ? undefined : state.cursor,
    version: state.changed || first ? undefined : state.cursor,
  })
  const lacking = lackingProviderKey('zotero', stored)
  const load = async ids =>
    (await ZoteroClient.getItems(account, state, ids)).flatMap(item => {
      const entry = zoteroItemToEntry(item)
      return entry ? [{ id: item.key, entry }] : []
    })
  if (changes.notModified) {
    if (lacking.length === 0) return unchanged(state)
    // Nothing changed in Zotero; only the keys of stored entries are brought
    // up to date, and they stay in the collections they are in
    return {
      wanted: lacking,
      load,
      removed: [],
      membership:
        state.collections.length > 0
          ? new Map(lacking.map(id => [id, stored.get(id).collections ?? []]))
          : null,
      cursor: state.cursor,
    }
  }
  const changedIds = Object.keys(changes.data)
  let membership = null
  let wanted
  let removed
  if (state.collections.length > 0) {
    // Full lists of keys: they also show items moved out, trashed or deleted
    const lists = await Promise.all(
      state.collections.map(async ({ id }) => {
        const result = await emptyWhenMissing(
          ZoteroClient.getItemVersions(account, state, { collectionId: id }),
          { data: {} }
        )
        return [id, Object.keys(result.data)]
      })
    )
    membership = membershipOf(Object.fromEntries(lists))
    const changed = new Set(changedIds)
    wanted = [...membership.keys()].filter(
      id => !stored.has(id) || changed.has(id)
    )
    removed = [...stored.keys()].filter(id => !membership.has(id))
  } else if (first || state.changed) {
    const all = first
      ? changes
      : await ZoteroClient.getItemVersions(account, state)
    wanted = Object.keys(all.data).filter(
      id => first || !stored.has(id) || id in changes.data
    )
    removed = [...stored.keys()].filter(id => !(id in all.data))
  } else {
    const [deleted, trashed] = await Promise.all([
      ZoteroClient.getDeletedItems(account, state, state.cursor),
      ZoteroClient.getItemVersions(account, state, {
        since: state.cursor,
        trash: true,
      }),
    ])
    const gone = new Set([...deleted, ...Object.keys(trashed.data)])
    wanted = changedIds.filter(id => !gone.has(id))
    removed = [...stored.keys()].filter(id => gone.has(id))
  }
  return {
    wanted: withLacking(wanted, lacking, removed),
    load,
    removed,
    membership,
    cursor: changes.version,
  }
}

const unchanged = state => ({
  wanted: [],
  load: async () => [],
  removed: [],
  membership: null,
  cursor: state.cursor,
})

export async function planMendeley(account, state, stored) {
  // Overlaps the last sync by a minute, in case the clocks differ
  const cursor = new Date(Date.now() - 60_000).toISOString()
  const full = state.cursor == null || state.changed
  const documents = await MendeleyClient.getDocuments(account, state, {
    modifiedSince: full ? undefined : state.cursor,
  })
  const byId = new Map(documents.map(doc => [doc.id, doc]))
  let membership = null
  let removed
  if (state.collections.length > 0) {
    const lists = await Promise.all(
      state.collections.map(async ({ id }) => [
        id,
        await emptyWhenMissing(
          MendeleyClient.getFolderDocumentIds(account, id),
          []
        ),
      ])
    )
    membership = membershipOf(Object.fromEntries(lists))
    // Put into a folder without being modified, so not in `documents`
    const moved = [...membership.keys()].filter(
      id => !stored.has(id) && !byId.has(id)
    )
    await Promise.all(
      moved.map(async id => {
        const doc = await emptyWhenMissing(
          MendeleyClient.getDocument(account, id),
          null
        )
        if (doc) byId.set(id, doc)
      })
    )
    removed = [...stored.keys()].filter(id => !membership.has(id))
    for (const id of byId.keys()) if (!membership.has(id)) byId.delete(id)
  } else if (full) {
    removed = [...stored.keys()].filter(id => !byId.has(id))
  } else {
    const gone = new Set(
      await MendeleyClient.getRemovedIds(account, state, state.cursor)
    )
    removed = [...stored.keys()].filter(id => gone.has(id) && !byId.has(id))
  }
  // Not modified in Mendeley, so not in `documents`
  const lacking = withLacking(
    [],
    lackingProviderKey('mendeley', stored),
    removed
  ).filter(id => !byId.has(id))
  await Promise.all(
    lacking.map(async id => {
      const doc = await emptyWhenMissing(
        MendeleyClient.getDocument(account, id),
        null
      )
      if (doc) byId.set(id, doc)
    })
  )
  return {
    wanted: [...byId.keys()],
    load: async ids =>
      ids.map(id => ({ id, entry: documentToEntry(byId.get(id)) })),
    removed,
    membership,
    cursor,
  }
}

// Zotero's item request takes 50 keys
const LOAD_BATCH = 50

/**
 * Writes one library's changes. Removals go first, as they free space, then
 * entries in batches until the next one would go over the Library size.
 * `space` is { usedBytes, limitBytes } and is shared by every library synced.
 * @returns {Promise<boolean>} false when it stopped because the Library is full
 */
export async function applyPlan(
  { state, stored, wanted, load, removed, membership },
  taken,
  space
) {
  const source = `sources.${state.provider}`
  if (removed.length > 0) {
    for (const id of removed) {
      const { key, size = 0 } = stored.get(id)
      taken.delete(key)
      space.usedBytes -= size
      stored.delete(id)
    }
    await db.libraryReferences.deleteMany(
      libraryFilter(state, { [`${source}.itemKey`]: { $in: removed } })
    )
  }

  const written = new Set()
  let complete = true
  for (let i = 0; i < wanted.length && complete; i += LOAD_BATCH) {
    const now = new Date()
    const operations = []
    const loaded = await load(wanted.slice(i, i + LOAD_BATCH))
    // The user can add entries by hand while a long sync runs
    if (i > 0) space.usedBytes = await getUsedBytes(state.userId)
    for (const { id, entry } of loaded) {
      const before = stored.get(id)
      const citeKey = entry.key
      const providerKey = cleanKey(citeKey)
      let { key } = before ?? {}
      // The provider's key is always used, even when another entry has it; a
      // generated one stays the same until the provider gives a key
      const rekey = providerKey ? key !== providerKey : !before || before.citeKey
      if (rekey) {
        if (before) taken.delete(before.key)
        const fields = toRecord(entry.fields)
        key =
          providerKey ||
          generateCitationKey(baseCitationKey(fields), entry.type, fields, taken)
      }
      const saved = { type: entry.type, key, fields: entry.fields }
      const size = sizeOf(saved)
      const growth = size - (before?.size ?? 0)
      if (growth > 0 && space.usedBytes + growth > space.limitBytes) {
        if (before) taken.add(before.key)
        complete = false
        break
      }
      space.usedBytes += growth
      taken.add(key)
      written.add(id)
      operations.push({
        updateOne: {
          filter: libraryFilter(state, { [`${source}.itemKey`]: id }),
          update: {
            $set: {
              ...saved,
              searchText: searchTextOf(key, toRecord(entry.fields)),
              matchTokens: matchTokensOf(toRecord(entry.fields)),
              size,
              updatedAt: now,
              [`${source}.citeKey`]: citeKey,
              [`${source}.collections`]: membership?.get(id) ?? [],
            },
            $setOnInsert: { createdAt: now },
          },
          upsert: true,
        },
      })
    }
    if (operations.length > 0) {
      await db.libraryReferences.bulkWrite(operations)
    }
  }

  // Moved between ticked collections without any other change
  const moved = []
  for (const [id, collections] of membership ?? []) {
    const before = stored.get(id)
    if (written.has(id) || !before) continue
    if ((before.collections ?? []).join() === collections.join()) continue
    moved.push({
      updateOne: {
        filter: { _id: before._id },
        update: { $set: { [`${source}.collections`]: collections } },
      },
    })
  }
  if (moved.length > 0) {
    await db.libraryReferences.bulkWrite(moved)
  }
  return complete
}
