import { FetchError, getJSON } from '@/infrastructure/fetch-json'
import { debugConsole } from '@/utils/debugging'
import type { ReferencesProvider } from '../../../types'
import { matchesQuery } from './match'
import type { CitationHit } from './types'

export const LIVE_MIN_QUERY_LENGTH = 2
const LIVE_DEBOUNCE_MS = 300
// A little more than the server gives a reference manager
const LIVE_TIMEOUT_MS = 10 * 1000
const LIVE_CACHE_MS = 5 * 60 * 1000
// Only long enough for the lists that are open together
const LIBRARY_CACHE_MS = 30 * 1000
// After a 429 that does not say how long
const DEFAULT_PAUSE_SECONDS = 10

const normalize = (query: string) => query.trim().toLowerCase()

/** Whether a reference manager is asked for it. */
export const isLongEnough = (query: string) =>
  normalize(query).length >= LIVE_MIN_QUERY_LENGTH

type Found = {
  hits: CitationHit[]
  // There are no more than these
  complete?: boolean
}

// Shared by the completion list and the picker, for as long as the page is open
class HitCache {
  private entries = new Map<string, Found & { until: number }>()
  private version: string | undefined

  constructor(private lifetime: number) {}

  get(query: string): Found | undefined {
    const key = normalize(query)
    const entry = this.entries.get(key)
    if (entry && entry.until > Date.now()) return entry
    this.entries.delete(key)
    return undefined
  }

  /**
   * The answer to a query that only goes on from one whose results are all
   * here. Nothing left may mean that it has to be asked after all.
   */
  narrow(query: string): Found | undefined {
    const text = normalize(query)
    for (let end = text.length - 1; end >= LIVE_MIN_QUERY_LENGTH; end--) {
      const found = this.get(text.slice(0, end))
      if (!found?.complete) continue
      const hits = found.hits.filter(hit => matchesQuery(hit, query))
      return hits.length > 0 ? { hits, complete: true } : undefined
    }
    return undefined
  }

  /** A new version from the server makes everything found before it stale. */
  set(query: string, found: Found, version?: string) {
    if (version !== this.version) this.entries.clear()
    this.version = version
    this.entries.set(normalize(query), {
      ...found,
      until: Date.now() + this.lifetime,
    })
  }

  clear() {
    this.entries.clear()
  }
}

const libraryCache = new HitCache(LIBRARY_CACHE_MS)
const liveCaches: Record<ReferencesProvider, HitCache> = {
  zotero: new HitCache(LIVE_CACHE_MS),
  mendeley: new HitCache(LIVE_CACHE_MS),
}
// A reference manager that asked for a pause, and the error to show meanwhile
const pauses = new Map<ReferencesProvider, { until: number; error: unknown }>()

export function clearSearchCaches() {
  libraryCache.clear()
  liveCaches.zotero.clear()
  liveCaches.mendeley.clear()
  pauses.clear()
}

type SearchResponse = Partial<Found> & { cacheVersion?: string }

const fetchHits = (path: string, query: string, signal: AbortSignal) =>
  getJSON<SearchResponse | undefined>(
    `${path}?q=${encodeURIComponent(query)}`,
    // Or an aborted request would never settle
    { signal, swallowAbortError: false }
  )

/**
 * Searches My Library; an empty query gives the entries changed last. A newer
 * search cancels the older one, which then resolves to undefined.
 */
export function createLibrarySearch() {
  let controller: AbortController | undefined

  const search = async (query: string): Promise<CitationHit[] | undefined> => {
    controller?.abort()
    const cached = libraryCache.get(query)
    if (cached) return cached.hits
    const { signal } = (controller = new AbortController())
    try {
      const data = await fetchHits('/library/references/search', query, signal)
      const hits = data?.hits ?? []
      libraryCache.set(query, { hits })
      return hits
    } catch (error) {
      if (signal.aborted) return undefined
      // The other sources are still shown
      debugConsole.error(error)
      return []
    }
  }

  return { search, cancel: () => controller?.abort() }
}

export type LiveResult = {
  hits: CitationHit[]
  // Why the search failed, as the server's answer or { data: { error } }
  error?: unknown
}

function pauseFor(provider: ReferencesProvider, error: unknown) {
  if (!(error instanceof FetchError) || error.response?.status !== 429) return
  const seconds = Number(error.data?.retryAfter) || DEFAULT_PAUSE_SECONDS
  pauses.set(provider, { until: Date.now() + seconds * 1000, error })
}

/**
 * Searches one reference manager, after a pause in typing. A newer search
 * cancels the older one, which then resolves to undefined.
 */
export function createLiveSearch(provider: ReferencesProvider) {
  let controller: AbortController | undefined

  const cancel = () => controller?.abort()

  /** The result, when it is known without asking the reference manager. */
  const peek = (query: string): LiveResult | undefined => {
    if (!isLongEnough(query)) return { hits: [] }
    const cache = liveCaches[provider]
    const found = cache.get(query) ?? cache.narrow(query)
    if (found) return { hits: found.hits }
    const pause = pauses.get(provider)
    if (!pause) return undefined
    if (pause.until > Date.now()) return { hits: [], error: pause.error }
    pauses.delete(provider)
    return undefined
  }

  const request = async (
    query: string,
    current: AbortController
  ): Promise<LiveResult | undefined> => {
    const { signal } = current
    let timedOut = false
    const timeout = window.setTimeout(() => {
      timedOut = true
      current.abort()
    }, LIVE_TIMEOUT_MS)
    try {
      const data = await fetchHits(
        `/references/${provider}/search`,
        query,
        signal
      )
      const { hits = [], complete, cacheVersion } = data ?? {}
      liveCaches[provider].set(query, { hits, complete }, cacheVersion)
      return { hits }
    } catch (error) {
      if (timedOut) return { hits: [], error: { data: { error: 'timeout' } } }
      if (signal.aborted) return undefined
      pauseFor(provider, error)
      return { hits: [], error }
    } finally {
      window.clearTimeout(timeout)
    }
  }

  const search = (query: string): Promise<LiveResult | undefined> => {
    cancel()
    const known = peek(query)
    if (known) return Promise.resolve(known)
    const current = new AbortController()
    controller = current
    return new Promise(resolve => {
      const timer = window.setTimeout(
        () => resolve(request(query, current)),
        LIVE_DEBOUNCE_MS
      )
      current.signal.addEventListener('abort', () => {
        window.clearTimeout(timer)
        // Does nothing once the request has started, which settles this itself
        resolve(undefined)
      })
    })
  }

  return { peek, search, cancel }
}
