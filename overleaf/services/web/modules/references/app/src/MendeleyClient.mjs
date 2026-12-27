import { getAccessToken } from './MendeleyOAuth.mjs'
import { ProviderError, withCollections } from './ProviderError.mjs'
import { ProviderQueue } from './ProviderQueue.mjs'
import { requireCredentials } from './ReferencesCredentials.mjs'

// https://dev.mendeley.com/methods/
const BASE_URL = 'https://api.mendeley.com'
const TIMEOUT_MS = 30_000
const PAGE_SIZE = 500
const DOCUMENT = 'application/vnd.mendeley-document.1+json'

const queue = new ProviderQueue()

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export const isCollectionId = id => UUID.test(id)
export const isLibraryId = id => UUID.test(id)

/** @returns {Promise<{ userId: string, accountId: string }>} */
export async function getAccount(userId) {
  const { accountId } = await requireCredentials(userId, 'mendeley')
  return { userId: String(userId), accountId }
}

async function request(userId, path, options = {}) {
  const { query = {}, accept, accessToken, signal, interactive } = options
  const url = new URL(path, BASE_URL)
  if (url.origin !== BASE_URL) throw new ProviderError('provider_error')
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(name, String(value))
  }
  const token = accessToken ?? (await getAccessToken(userId))
  let response
  try {
    response = await queue.run(
      String(userId),
      () => {
        const timeout = AbortSignal.timeout(TIMEOUT_MS)
        return fetch(url, {
          headers: { Authorization: `Bearer ${token}`, Accept: accept },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
      },
      { signal, interactive }
    )
  } catch (error) {
    if (error instanceof ProviderError || signal?.aborted) throw error
    throw new ProviderError(
      'provider_error',
      'mendeley is unreachable'
    ).withCause(error)
  }
  if (!response.ok) {
    await response.body?.cancel()
    const code = { 401: 'relink', 403: 'relink', 404: 'not_found' }
    throw new ProviderError(
      code[response.status] ?? 'provider_error',
      'mendeley request failed',
      { status: response.status }
    )
  }
  return response
}

async function getAllPages(userId, path, options) {
  const rows = []
  let next = path
  let query = { limit: PAGE_SIZE, ...options.query }
  while (next) {
    const response = await request(userId, next, { ...options, query })
    rows.push(...(await response.json()))
    next = /<([^>]+)>;\s*rel="?next"?/.exec(
      response.headers.get('link') ?? ''
    )?.[1]
    query = {}
  }
  return rows
}

async function getProfile(userId, options) {
  const response = await request(userId, '/profiles/me', {
    accept: 'application/vnd.mendeley-profiles.1+json',
    ...options,
  })
  return await response.json()
}

/** The id of the account an access token belongs to. */
export async function getProfileId(userId, accessToken) {
  const { id } = await getProfile(userId, { accessToken })
  if (!isLibraryId(id ?? '')) throw new ProviderError('provider_error')
  return id
}

export async function getAccountName(account, { signal } = {}) {
  const profile = await getProfile(account.userId, { signal, interactive: true })
  return profile.display_name
}

/**
 * The number of documents in the personal library, without loading them, or
 * undefined when Mendeley does not tell.
 * https://dev.mendeley.com/reference/topics/pagination.html
 */
export async function countDocuments(account, { signal } = {}) {
  const response = await request(account.userId, '/documents', {
    accept: DOCUMENT,
    query: { limit: 1 },
    signal,
    interactive: true,
  })
  await response.body?.cancel()
  const count = response.headers.get('mendeley-count')
  return count ? Number(count) : undefined
}

const groupOf = ({ libraryType, libraryId }) => {
  if (libraryType !== 'group') return undefined
  if (!isLibraryId(libraryId)) throw new ProviderError('not_found')
  return libraryId
}

/** The personal library and every group library, with their folders. */
export async function getLibraries(account) {
  const groups = await getAllPages(account.userId, '/groups/v2', {
    accept: 'application/vnd.mendeley-group-list+json',
  })
  const libraries = [
    { libraryType: 'user', libraryId: account.accountId, name: '' },
    ...groups.map(({ id, name }) => ({
      libraryType: 'group',
      libraryId: id,
      name,
    })),
  ]
  return await withCollections(libraries, async library => {
    const folders = await getAllPages(account.userId, '/folders', {
      accept: 'application/vnd.mendeley-folder.1+json',
      query: { group_id: groupOf(library) },
    })
    return folders.map(folder => ({
      id: folder.id,
      name: folder.name,
      parentId: folder.parent_id ?? null,
    }))
  })
}

/** Documents with their bibliographic fields, optionally only changed ones. */
export async function getDocuments(account, library, { modifiedSince } = {}) {
  return await getAllPages(account.userId, '/documents', {
    accept: DOCUMENT,
    query: {
      view: 'bib',
      group_id: groupOf(library),
      modified_since: modifiedSince,
    },
  })
}

export async function getDocument(account, id) {
  const response = await request(
    account.userId,
    `/documents/${encodeURIComponent(id)}`,
    { accept: DOCUMENT, query: { view: 'bib' } }
  )
  return await response.json()
}

/**
 * Live search. Mendeley only searches the personal library, not groups. The
 * default view is the smallest; the citation key is not in it.
 */
export async function searchDocuments(account, text, signal) {
  const response = await request(account.userId, '/search/documents', {
    accept: DOCUMENT,
    query: { query: text, limit: 10 },
    signal,
    interactive: true,
  })
  return await response.json()
}

/** Ids of documents deleted since a timestamp, and of those in the trash. */
export async function getRemovedIds(account, library, since) {
  const groupId = groupOf(library)
  const [deleted, trashed] = await Promise.all([
    getAllPages(account.userId, '/documents', {
      accept: DOCUMENT,
      query: { deleted_since: since, group_id: groupId },
    }),
    getAllPages(account.userId, '/trash', {
      accept: DOCUMENT,
      query: { group_id: groupId },
    }),
  ])
  return [...deleted, ...trashed].map(({ id }) => id)
}

/** Ids of the documents in a folder. */
export async function getFolderDocumentIds(account, folderId) {
  if (!isCollectionId(folderId)) throw new ProviderError('not_found')
  const rows = await getAllPages(
    account.userId,
    `/folders/${folderId}/documents`,
    { accept: DOCUMENT }
  )
  return rows.map(({ id }) => id)
}
