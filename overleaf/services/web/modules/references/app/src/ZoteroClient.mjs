import { ProviderError, withCollections } from './ProviderError.mjs'
import { ProviderQueue } from './ProviderQueue.mjs'
import { requireCredentials } from './ReferencesCredentials.mjs'

// https://www.zotero.org/support/dev/web_api/v3/basics
const BASE_URL = 'https://api.zotero.org'
const TIMEOUT_MS = 30_000
const ITEM_KEYS_PER_REQUEST = 50
const PAGE_SIZE = 100
const SEARCH_LIMIT = 10
const REGULAR_ITEMS = '-attachment || note || annotation'

const queue = new ProviderQueue()

export const isCollectionId = id => /^[A-Z0-9]{8}$/.test(id)
export const isLibraryId = id => /^\d+$/.test(id)

/** @returns {Promise<{ userId: string, accountId: string, apiKey: string }>} */
export async function getAccount(userId) {
  const { accountId, tokens } = await requireCredentials(userId, 'zotero')
  return { userId: String(userId), accountId, apiKey: tokens.apiKey }
}

/** `/users/<id>` or `/groups/<id>` */
export function libraryPath({ libraryType, libraryId }) {
  if (!isLibraryId(String(libraryId))) {
    throw new ProviderError('not_found', 'invalid zotero library id')
  }
  return `/${libraryType === 'group' ? 'groups' : 'users'}/${libraryId}`
}

/**
 * One request. With `version`, resolves to { notModified: true } when nothing
 * in the library changed since (304).
 */
async function request(account, path, options = {}) {
  const { query = {}, version, signal, interactive } = options
  const url = new URL(path, BASE_URL)
  if (url.origin !== BASE_URL) throw new ProviderError('provider_error')
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(name, String(value))
  }
  let response
  try {
    response = await queue.run(
      account.userId,
      () => {
        const timeout = AbortSignal.timeout(TIMEOUT_MS)
        return fetch(url, {
          headers: {
            'Zotero-API-Version': '3',
            'Zotero-API-Key': account.apiKey,
            ...(version != null && {
              'If-Modified-Since-Version': String(version),
            }),
          },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
      },
      { signal, interactive }
    )
  } catch (error) {
    if (error instanceof ProviderError || signal?.aborted) throw error
    throw new ProviderError('provider_error', 'zotero is unreachable').withCause(
      error
    )
  }
  const lastVersion = Number(response.headers.get('last-modified-version')) || 0
  if (response.status === 304) return { notModified: true, version: lastVersion }
  if (!response.ok) {
    await response.body?.cancel()
    const code = { 401: 'relink', 403: 'relink', 404: 'not_found' }
    throw new ProviderError(
      code[response.status] ?? 'provider_error',
      'zotero request failed',
      { status: response.status }
    )
  }
  return { response, version: lastVersion }
}

async function getJson(account, path, options) {
  const result = await request(account, path, options)
  if (result.notModified) return result
  return { data: await result.response.json(), version: result.version }
}

const nextLink = response =>
  /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') ?? '')?.[1]

async function getAllPages(account, path) {
  const rows = []
  let next = path
  let query = { limit: PAGE_SIZE }
  while (next) {
    const { response } = await request(account, next, { query })
    rows.push(...(await response.json()))
    next = nextLink(response)
    query = {}
  }
  return rows
}

/** The personal library and every group library, with their collections. */
export async function getLibraries(account) {
  const groups = await getAllPages(account, `/users/${account.accountId}/groups`)
  const libraries = [
    { libraryType: 'user', libraryId: account.accountId, name: '' },
    ...groups.map(({ id, data }) => ({
      libraryType: 'group',
      libraryId: String(id),
      name: data.name,
    })),
  ]
  return await withCollections(libraries, async library => {
    const path = `${libraryPath(library)}/collections`
    return (await getAllPages(account, path)).map(({ key, data }) => ({
      id: key,
      name: data.name,
      parentId: data.parentCollection || null,
    }))
  })
}

/**
 * Item keys and versions, all at once (format=versions has no page limit).
 * @returns {Promise<{ notModified: true } | { data: Record<string, number>, version: number }>}
 */
export async function getItemVersions(account, library, options = {}) {
  const { collectionId, since, version, trash = false } = options
  const base = libraryPath(library)
  let path = `${base}/items${trash ? '/trash' : ''}`
  if (collectionId) {
    if (!isCollectionId(collectionId)) throw new ProviderError('not_found')
    path = `${base}/collections/${collectionId}/items/top`
  }
  return await getJson(account, path, {
    query: { format: 'versions', since, itemType: REGULAR_ITEMS },
    version,
  })
}

/** Items deleted for good since a library version. */
export async function getDeletedItems(account, library, since) {
  const { data } = await getJson(account, `${libraryPath(library)}/deleted`, {
    query: { since },
  })
  return data.items ?? []
}

/** Items with their native BibLaTeX export, 50 keys a request. */
export async function getItems(account, library, itemKeys) {
  const batches = []
  for (let i = 0; i < itemKeys.length; i += ITEM_KEYS_PER_REQUEST) {
    batches.push(itemKeys.slice(i, i + ITEM_KEYS_PER_REQUEST))
  }
  const results = await Promise.all(
    batches.map(batch =>
      getJson(account, `${libraryPath(library)}/items`, {
        query: {
          itemKey: batch.join(','),
          format: 'json',
          include: 'data,biblatex',
          limit: ITEM_KEYS_PER_REQUEST,
        },
      })
    )
  )
  return results.flatMap(({ data }) => data)
}

/**
 * A library or collection as Zotero's own BibTeX or BibLaTeX export.
 * @returns {Promise<{ notModified: true } | { pages: string[], version: number }>}
 */
export async function exportLibrary(account, library, options) {
  const { collectionId, format, version } = options
  const base = libraryPath(library)
  if (collectionId && !isCollectionId(collectionId)) {
    throw new ProviderError('not_found')
  }
  const path = collectionId
    ? `${base}/collections/${collectionId}/items/top`
    : `${base}/items/top`
  const first = await request(account, path, {
    query: { format, limit: PAGE_SIZE, itemType: REGULAR_ITEMS },
    version,
  })
  if (first.notModified) return first
  const pages = [await first.response.text()]
  let next = nextLink(first.response)
  while (next) {
    const { response } = await request(account, next)
    pages.push(await response.text())
    next = nextLink(response)
  }
  return { pages, version: first.version }
}

/**
 * Live search for top-level items by title, creators and year. With `version`,
 * Zotero answers without the items when nothing in the library changed since.
 * @returns {Promise<{ notModified: true, version: number } |
 *   { data: object[], version: number, complete: boolean }>}
 */
export async function searchItems(account, library, text, options = {}) {
  const { signal, version } = options
  const result = await request(account, `${libraryPath(library)}/items/top`, {
    query: {
      q: text,
      qmode: 'titleCreatorYear',
      limit: SEARCH_LIMIT,
      // The documented form; notes of their own are left out when read
      itemType: '-attachment',
      format: 'json',
      include: 'data',
    },
    version,
    signal,
    interactive: true,
  })
  if (result.notModified) return result
  const { response } = result
  const total = Number(response.headers.get('total-results') ?? Infinity)
  return {
    data: await response.json(),
    version: result.version,
    complete: total <= SEARCH_LIMIT,
  }
}

/** How many references a library has, without loading any. */
export async function countItems(account, library, { signal, version }) {
  const result = await request(account, `${libraryPath(library)}/items/top`, {
    query: { format: 'keys', limit: 1, itemType: REGULAR_ITEMS },
    version,
    signal,
    interactive: true,
  })
  if (result.notModified) return result
  const { response } = result
  await response.body?.cancel()
  return {
    total: Number(response.headers.get('total-results')) || 0,
    version: result.version,
  }
}

/** Whose key this site was given, and whether it may read their library. */
export async function getKey(account, { signal }) {
  const { data } = await getJson(account, '/keys/current', {
    signal,
    interactive: true,
  })
  return {
    username: data.username,
    canReadLibrary: Boolean(data.access?.user?.library),
  }
}

/** Deletes the key this site was given. */
export async function revokeKey(account) {
  const response = await fetch(
    `${BASE_URL}/keys/${encodeURIComponent(account.apiKey)}`,
    {
      method: 'DELETE',
      headers: {
        'Zotero-API-Version': '3',
        'Zotero-API-Key': account.apiKey,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }
  )
  await response.body?.cancel()
  return response.ok
}
