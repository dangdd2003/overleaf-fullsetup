import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { InFlight } from './InFlight.mjs'
import {
  baseCitationKey,
  cleanKey,
  pickAvailableKey,
} from './LibraryManager.mjs'
import * as MendeleyClient from './MendeleyClient.mjs'
import { documentToResult } from './MendeleyEntries.mjs'
import { ProviderError } from './ProviderError.mjs'
import * as ZoteroClient from './ZoteroClient.mjs'
import { zoteroItemToResult } from './ZoteroEntries.mjs'

const rclient = RedisWrapper.client('references')
const MIN_LENGTH = 2
const TIMEOUT_MS = 8000
// How long Zotero results can be confirmed with If-Modified-Since-Version
// instead of being searched for again
const REVALIDATE_SECONDS = 60 * 60

// Keeps the newest version seen, in one step
rclient.defineCommand('referencesNoteVersion', {
  numberOfKeys: 1,
  lua: `
local known = tonumber(redis.call('GET', KEYS[1]) or '0') or 0
if known >= tonumber(ARGV[1]) then
  return redis.call('EXPIRE', KEYS[1], ARGV[2])
end
return redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])`,
})

const inFlight = new InFlight()

// Part of every cache key of a provider, so that an unlinked account's results
// are dropped with one write. It never repeats, and is kept for longer than
// anything cached under the one before it (a day, in ProviderStatus.mjs).
const GENERATION_SECONDS = 2 * 24 * 60 * 60
const generationKey = (userId, provider) =>
  `references:search:generation:${provider}:${userId}`

export async function dropSearchCache(userId, provider) {
  await rclient.set(
    generationKey(userId, provider),
    crypto.randomUUID(),
    'EX',
    GENERATION_SECONDS
  )
}

export const searchGeneration = async (userId, provider) =>
  (await rclient.get(generationKey(userId, provider))) ?? '0'

// An account that was refused is not asked again with every key typed, until
// it is linked again or its status is checked
const REFUSED_SECONDS = 5 * 60

const refusedKey = (userId, provider, generation) =>
  `references:search:refused:${provider}:${userId}:${generation}`

export const isRefused = async (userId, provider, generation) =>
  Boolean(await rclient.get(refusedKey(userId, provider, generation)))

export const clearRefused = (userId, provider, generation) =>
  rclient.del(refusedKey(userId, provider, generation))

const versionKey = ({ userId, accountId }, { libraryType, libraryId }) =>
  `references:search:zotero-version:${userId}:${accountId}:${libraryType}:${libraryId}`

const knownVersion = async (account, library) =>
  Number(await rclient.get(versionKey(account, library))) || 0

/**
 * Remembers the newest version seen of a Zotero library. Results from before
 * it are not used any more.
 */
export async function noteZoteroVersion(account, library, version) {
  await rclient.referencesNoteVersion(
    versionKey(account, library),
    version,
    REVALIDATE_SECONDS
  )
}

async function searchSettings(userId, provider) {
  const user = await db.users.findOne(
    { _id: new ObjectId(String(userId)) },
    { projection: { [`ace.${provider}`]: 1 } }
  )
  return user?.ace?.[provider] ?? {}
}

/**
 * The Zotero libraries ticked in Editor settings > References: the personal
 * one when none is.
 */
function zoteroLibraries(settings, accountId) {
  const groups = (settings.groups ?? [])
    .filter(({ id }) => ZoteroClient.isLibraryId(id))
    .map(({ id }) => ({ libraryType: 'group', libraryId: id }))
  return settings.disablePersonalLibrary && groups.length > 0
    ? groups
    : [{ libraryType: 'user', libraryId: accountId }, ...groups]
}

/** The Zotero libraries a live search reads, none when it is turned off. */
export async function searchedLibraries({ userId, accountId }) {
  const settings = await searchSettings(userId, 'zotero')
  return settings.enabled === false ? [] : zoteroLibraries(settings, accountId)
}

/**
 * Zotero looks for each word in the titles, names and years, and finds nothing
 * for "Knuth, 1986" or a citation key: these are searched for as their words.
 */
const zoteroWords = text =>
  text
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .replace(/(\p{L})(?=\p{N})|(\p{N})(?=\p{L})/gu, '$& ')
    .replace(/(\p{Ll})(?=\p{Lu}\p{Ll})/gu, '$1 ')

const cacheKeyOf = (...parts) =>
  `references:search:${crypto
    .createHash('sha256')
    .update(JSON.stringify(parts))
    .digest('hex')}`

const readJson = async key => JSON.parse((await rclient.get(key)) ?? 'null')

const isFresh = ({ at }) =>
  Date.now() - at < Settings.references.searchCacheSeconds * 1000

/** @returns {Promise<{ results: object[], complete: boolean, version: number }>} */
async function searchZoteroLibrary(account, library, query, context) {
  const { generation, signal } = context
  const { libraryType, libraryId } = library
  const { userId, accountId } = account
  const key = cacheKeyOf('zotero', userId, generation, accountId, library, query)
  const [cached, known] = await Promise.all([
    readJson(key),
    knownVersion(account, library),
  ])
  if (cached && isFresh(cached) && cached.version >= known) return cached

  const answer = await ZoteroClient.searchItems(account, library, query, {
    signal,
    version: cached?.version,
  })
  const found = answer.notModified
    ? cached
    : {
        results: answer.data.flatMap(item => {
          const result = zoteroItemToResult(item)
          const id = `${libraryType}/${libraryId}/${item.key}`
          return result ? [{ id, fallback: item.key, ...result }] : []
        }),
        complete: answer.complete,
      }
  const entry = {
    ...found,
    version: Math.max(answer.version, cached?.version ?? 0),
    at: Date.now(),
  }
  await noteZoteroVersion(account, library, entry.version)
  await rclient.set(key, JSON.stringify(entry), 'EX', REVALIDATE_SECONDS)
  return entry
}

const SEARCHES = {
  async zotero(account, settings, query, context) {
    const libraries = zoteroLibraries(settings, account.accountId)
    const answers = await Promise.allSettled(
      libraries.map(library =>
        searchZoteroLibrary(account, library, query, context)
      )
    )
    const found = answers.flatMap(({ value }) => value ?? [])
    // One group that cannot be read does not hide the other libraries
    if (found.length === 0) throw answers[0].reason
    return {
      results: found.flatMap(({ results }) => results),
      complete:
        found.length === libraries.length &&
        found.every(({ complete }) => complete),
      version: found.map(({ version }) => version).join('-'),
    }
  },

  async mendeley(account, settings, query, { generation, signal }) {
    const { userId, accountId } = account
    const key = cacheKeyOf('mendeley', userId, generation, accountId, query)
    let results = await readJson(key)
    if (!results) {
      const documents = await MendeleyClient.searchDocuments(
        account,
        query,
        signal
      )
      results = documents.map(doc => ({ id: doc.id, ...documentToResult(doc) }))
      await rclient.set(
        key,
        JSON.stringify(results),
        'EX',
        Settings.references.searchCacheSeconds
      )
    }
    // How Mendeley matches is not documented, so no query can be answered
    // from the results of a shorter one
    return { results, complete: false, version: '' }
  },
}

/** Gives every result a key; different items can have the same one. */
function withKeys(provider, results) {
  const taken = new Set()
  return results.map(({ id, key: ownKey, fallback, fields }) => {
    const key = pickAvailableKey(
      cleanKey(ownKey) || baseCitationKey(fields) || fallback || 'ref',
      taken
    )
    taken.add(key)
    return { source: provider, id, key, fields }
  })
}

/**
 * Live search in the user's Zotero or Mendeley account. The hits have what a
 * list shows; getReference in PickedReference.mjs has the rest. `complete`
 * means there are no more than these, and `cacheVersion` changes when results
 * found earlier are out of date.
 * @returns {Promise<{ hits: object[], complete?: boolean, cacheVersion?: string }>}
 */
export async function searchProvider(userId, provider, text, signal) {
  const query = (provider === 'zotero' ? zoteroWords(text) : text)
    .trim()
    .toLowerCase()
  if (query.length < MIN_LENGTH) return { hits: [] }
  const settings = await searchSettings(userId, provider)
  if (settings.enabled === false) return { hits: [] }
  const client = provider === 'zotero' ? ZoteroClient : MendeleyClient
  const account = await client.getAccount(userId)
  const generation = await searchGeneration(userId, provider)
  if (await isRefused(userId, provider, generation)) {
    throw new ProviderError('relink', `${provider} refused the account`, {
      reason: 'forbidden',
    })
  }

  const { accountId } = account
  const { groups, disablePersonalLibrary } = settings
  const call = [userId, provider, accountId, groups, disablePersonalLibrary]
  return await inFlight.run(
    JSON.stringify([...call, query]),
    signal,
    async shared => {
      const timeout = AbortSignal.timeout(TIMEOUT_MS)
      try {
        const { results, complete, version } = await SEARCHES[provider](
          account,
          settings,
          query,
          { generation, signal: AbortSignal.any([shared, timeout]) }
        )
        return {
          hits: withKeys(provider, results),
          complete,
          cacheVersion: `${generation}:${version}`,
        }
      } catch (error) {
        if (error?.code === 'relink') {
          await rclient.set(
            refusedKey(userId, provider, generation),
            '1',
            'EX',
            REFUSED_SECONDS
          )
        }
        if (!timeout.aborted || shared.aborted) throw error
        throw new ProviderError('timeout', `${provider} did not answer in time`)
      }
    }
  )
}
