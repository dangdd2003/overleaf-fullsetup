/**
 * What web_fetch keeps in this process's memory for the task at hand, per
 * user, apart from the SQLite cache (cache-store.mjs):
 *
 * - documents read in the last minutes, so the next page or find of one
 *   costs neither a database read nor a download, and pages stay the same
 *   text from call to call even when the user turned caching off;
 * - full page text a search provider returned with its results, so reading
 *   a result is answered from it instead of a second round trip.
 *
 * Both are short-lived and bounded by entries and by characters, least
 * recently used first out.
 */

/**
 * How long a document or a search's page text is kept after its last use.
 * Only the task at hand needs it in memory: a chat picked up again later reads
 * its pages from the SQLite cache.
 */
const WORKING_TTL_MS = 10 * 60 * 1000

class BoundedMap {
  constructor({ maxEntries, maxChars, ttlMs }) {
    this.maxEntries = maxEntries
    this.maxChars = maxChars
    this.ttlMs = ttlMs
    this.entries = new Map()
    this.chars = 0
    this.timer = null
  }

  /** Lets go of what expired, also when nothing asks for it again. */
  _sweepLater() {
    if (this.timer || this.entries.size === 0) return
    this.timer = setTimeout(() => {
      this.timer = null
      const before = Date.now() - this.ttlMs
      for (const [key, entry] of this.entries) {
        if (entry.at <= before) this.delete(key)
      }
      this._sweepLater()
    }, this.ttlMs)
    this.timer.unref?.()
  }

  get(key) {
    const entry = this.entries.get(key)
    if (!entry) return null
    if (Date.now() - entry.at >= this.ttlMs) {
      this.delete(key)
      return null
    }
    // Most recently used last
    entry.at = Date.now()
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  set(key, value, chars) {
    this.delete(key)
    this.entries.set(key, { value, chars, at: Date.now() })
    this.chars += chars
    // The newest stays whatever its size: the task is still reading it
    for (const [oldest] of this.entries) {
      if (
        this.entries.size === 1 ||
        (this.entries.size <= this.maxEntries && this.chars <= this.maxChars)
      ) {
        break
      }
      this.delete(oldest)
    }
    this._sweepLater()
  }

  delete(key) {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.chars -= entry.chars
  }

  clear() {
    this.entries.clear()
    this.chars = 0
  }
}

const documents = new BoundedMap({
  maxEntries: 32,
  maxChars: 16_000_000,
  ttlMs: WORKING_TTL_MS,
})
const searchPages = new BoundedMap({
  maxEntries: 128,
  maxChars: 8_000_000,
  ttlMs: WORKING_TTL_MS,
})

const keyOf = (owner, key) => `${owner ?? 'default'}\n${key}`

/** A document `owner` read in the last minutes, by its cache key. */
export function workingDocument(owner, key) {
  return documents.get(keyOf(owner, key))
}

export function keepWorkingDocument(owner, key, doc) {
  if (!doc || typeof doc.text !== 'string') return
  documents.set(keyOf(owner, key), doc, doc.text.length)
}

/**
 * Page text a search returned for `key`: { url, title, text, format, via,
 * published? }. It is read once, by the first web_fetch of that page.
 */
export function keepSearchPage(owner, key, page) {
  if (!page || typeof page.text !== 'string') return
  searchPages.set(keyOf(owner, key), page, page.text.length)
}

export function takeSearchPage(owner, key) {
  const id = keyOf(owner, key)
  const page = searchPages.get(id)
  if (page) searchPages.delete(id)
  return page
}

/** For tests. */
export function clearWorkingSet() {
  documents.clear()
  searchPages.clear()
}
