import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'
import * as MendeleyClient from './MendeleyClient.mjs'
import { ProviderError } from './ProviderError.mjs'
import {
  clearRefused,
  dropSearchCache,
  isRefused,
  noteZoteroVersion,
  searchedLibraries,
  searchGeneration,
} from './ReferencesSearch.mjs'
import * as ZoteroClient from './ZoteroClient.mjs'

const rclient = RedisWrapper.client('references')
const TIMEOUT_MS = 8000
// Opening the window again within this time asks the provider nothing
const FRESH_MS = 10 * 60 * 1000
// How long the count can be confirmed with If-Modified-Since-Version
const KEEP_SECONDS = 24 * 60 * 60

/** Whether a search can read a library when it leaves out the personal one. */
async function canSearchGroups(account, signal) {
  const libraries = await searchedLibraries(account)
  if (!libraries.length || libraries[0].libraryType === 'user') return true
  for (const library of libraries) {
    try {
      await ZoteroClient.countItems(account, library, { signal })
      return true
    } catch (error) {
      if (!['relink', 'not_found'].includes(error.code)) throw error
    }
  }
  return false
}

/**
 * One small request, and a second one the first time for the account name. When
 * nothing changed in the library, Zotero answers the first without a body.
 */
async function checkZotero(account, before, signal) {
  const library = { libraryType: 'user', libraryId: account.accountId }
  const known = before?.state === 'ok' ? before : undefined
  let count
  try {
    count = await ZoteroClient.countItems(account, library, {
      version: known?.version,
      signal,
    })
  } catch (error) {
    if (error.code !== 'relink') throw error
    // The same answer for a deleted key, which this throws for again, and for
    // one that may not read the library
    const key = await ZoteroClient.getKey(account, { signal })
    if (key.canReadLibrary) throw error
    return { state: 'no_library_access', username: key.username }
  }
  const username =
    known?.username ?? (await ZoteroClient.getKey(account, { signal })).username
  if (!(await canSearchGroups(account, signal))) {
    return { state: 'no_library_access', username }
  }
  if (count.notModified) return known
  await noteZoteroVersion(account, library, count.version)
  return {
    state: 'ok',
    username,
    itemCount: count.total,
    version: count.version,
  }
}

/**
 * One small request, and a second one the first time for the account name.
 * Mendeley has no conditional requests, so the count is asked for each time.
 */
async function checkMendeley(account, before, signal) {
  const itemCount = await MendeleyClient.countDocuments(account, { signal })
  const username =
    before?.username ?? (await MendeleyClient.getAccountName(account, { signal }))
  return { state: 'ok', username, itemCount }
}

const CHECKS = { zotero: checkZotero, mendeley: checkMendeley }

/**
 * Whether the linked account still works, asked of the provider itself:
 * 'ok' | 'no_library_access' | 'relink' | 'rate_limited' | 'provider_error'.
 * `force` forgets what is known, also for the live search.
 * @returns {Promise<{ linked: boolean, state?: string, username?: string,
 *   itemCount?: number }>}
 */
export async function getProviderStatus(userId, provider, { force } = {}) {
  if (force) await dropSearchCache(userId, provider)
  const generation = await searchGeneration(userId, provider)
  const key = `references:status:${provider}:${userId}:${generation}`
  const before = JSON.parse((await rclient.get(key)) ?? 'null')
  const refused = await isRefused(userId, provider, generation)
  const contradicted = refused && before?.state === 'ok'
  let status = before
  if (!before || contradicted || Date.now() - before.at >= FRESH_MS) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    try {
      const client = provider === 'zotero' ? ZoteroClient : MendeleyClient
      const account = await client.getAccount(userId)
      status = await CHECKS[provider](account, before, timeout)
    } catch (error) {
      if (error.info?.reason === 'not_linked') return { linked: false }
      if (!(error instanceof ProviderError) && !timeout.aborted) throw error
      const known = ['relink', 'rate_limited'].includes(error.code)
      status = { state: known ? error.code : 'provider_error' }
    }
    if (refused && status.state === 'ok') {
      await clearRefused(userId, provider, generation)
    }
    // The others pass by themselves
    if (['ok', 'no_library_access', 'relink'].includes(status.state)) {
      await rclient.set(
        key,
        JSON.stringify({ ...status, at: Date.now() }),
        'EX',
        KEEP_SECONDS
      )
    }
  }
  const { state, username, itemCount } = status
  return { linked: true, state, username, itemCount }
}
