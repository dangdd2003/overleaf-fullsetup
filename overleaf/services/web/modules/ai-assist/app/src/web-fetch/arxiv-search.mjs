import { parseStringPromise, processors } from 'xml2js'

const ID = /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?$/i

function text(value, max = 500) {
  return typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : ''
}

function paperId(value) {
  if (typeof value !== 'string' || value.length > 512) return null
  let url
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !/^(?:www\.|export\.)?arxiv\.org$/i.test(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  )
    return null
  const match = /^\/abs\/(.+)$/.exec(url.pathname)
  if (!match || !ID.test(match[1])) return null
  return match[1]
}

/** Search arXiv using the caller's guarded text transport. */
export async function searchArxiv({ query, limit = 10, getText } = {}) {
  if (
    typeof query !== 'string' ||
    !query.trim() ||
    query.length > 500 ||
    /[\u0000-\u001f\u007f]/.test(query)
  )
    throw new TypeError('Invalid arXiv search query')
  if (!Number.isInteger(limit) || limit < 1 || limit > 20)
    throw new RangeError('limit must be between 1 and 20')
  if (typeof getText !== 'function')
    throw new TypeError('getText must be a function')

  const url = new URL('https://export.arxiv.org/api/query')
  url.searchParams.set('search_query', `all:${query.trim()}`)
  url.searchParams.set('start', '0')
  url.searchParams.set('max_results', String(limit))
  const xml = await getText(url.href)
  if (typeof xml !== 'string' || /<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error('Malformed arXiv search response')
  let feed
  try {
    const parsed = await parseStringPromise(xml, {
      strict: true,
      tagNameProcessors: [processors.stripPrefix],
    })
    feed = parsed?.feed
    if (!feed || typeof feed !== 'object' || Array.isArray(feed))
      throw new Error()
  } catch {
    throw new Error('Malformed arXiv search response')
  }
  const results = []
  for (const entry of (feed.entry || []).slice(0, limit)) {
    const rawId = entry?.id?.[0]
    if (typeof rawId === 'string' && /arxiv\.org\/api\/errors/i.test(rawId))
      throw new Error('arXiv search returned an error')
    const id = paperId(rawId)
    const title = text(entry?.title?.[0])
    if (!id || !title) continue
    const authors = (entry.author || [])
      .slice(0, 20)
      .map(author => text(author?.name?.[0]))
      .filter(Boolean)
    const published = text(entry.published?.[0], 40)
    const day =
      /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z)?$/.test(published) &&
      !Number.isNaN(Date.parse(published))
        ? published.slice(0, 10)
        : ''
    results.push({
      id: `arxiv:${id}`,
      url: `https://arxiv.org/abs/${id}`,
      title,
      snippet: text(entry.summary?.[0], 2000),
      ...(authors.length ? { authors } : {}),
      ...(day ? { published: day, year: Number(day.slice(0, 4)) } : {}),
    })
  }
  return results
}
