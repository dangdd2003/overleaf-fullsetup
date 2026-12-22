// The caller owns transport, timeouts, response-size limits and rate accounting.
const MAX_HITS = 20
const MAX_QUERY = 500
const BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/'

function text(value, max = 500) {
  return typeof value === 'string'
    ? value
        .replace(/<[^>]*>/g, ' ')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : ''
}

/** Search PubMed in relevance order using one bounded summary batch. */
export async function searchPubmed({ query, limit = 10, getJson } = {}) {
  if (
    typeof query !== 'string' ||
    !query.trim() ||
    query.length > MAX_QUERY ||
    /[\u0000-\u001f\u007f]/.test(query)
  )
    throw new TypeError('Invalid PubMed search query')
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HITS)
    throw new RangeError(`limit must be between 1 and ${MAX_HITS}`)
  if (typeof getJson !== 'function')
    throw new TypeError('getJson must be a function')

  const search = new URL('esearch.fcgi', BASE)
  search.search = new URLSearchParams({
    db: 'pubmed',
    term: query.trim(),
    retmode: 'json',
    retmax: String(limit),
    sort: 'relevance',
  })
  const found = await getJson(search.href)
  if (
    found?.error ||
    found?.esearchresult?.error ||
    !Array.isArray(found?.esearchresult?.idlist)
  )
    throw new Error('Malformed PubMed search response')
  const ids = [
    ...new Set(
      found.esearchresult.idlist
        .slice(0, limit)
        .filter(id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id))
    ),
  ]
  if (!ids.length) return []

  const summary = new URL('esummary.fcgi', BASE)
  summary.search = new URLSearchParams({
    db: 'pubmed',
    id: ids.join(','),
    retmode: 'json',
  })
  const body = await getJson(summary.href)
  if (
    body?.error ||
    !body?.result ||
    typeof body.result !== 'object' ||
    Array.isArray(body.result) ||
    !Array.isArray(body.result.uids)
  )
    throw new Error('Malformed PubMed summary response')

  return ids.flatMap(id => {
    const item = Object.hasOwn(body.result, id) ? body.result[id] : null
    if (
      !item ||
      typeof item !== 'object' ||
      item.error ||
      String(item.uid) !== id
    )
      return []
    const title = text(item.title)
    if (!title) return []
    const authors = Array.isArray(item.authors)
      ? item.authors
          .slice(0, 20)
          .map(author => text(author?.name))
          .filter(Boolean)
      : []
    const published = text(item.pubdate, 100)
    const match = published.match(/\b[1-9]\d{3}\b/)
    const year = match ? Number(match[0]) : undefined
    const snippet = [
      authors.length ? `Authors: ${authors.join(', ')}` : '',
      text(item.fulljournalname || item.source, 300)
        ? `Venue: ${text(item.fulljournalname || item.source, 300)}`
        : '',
      `Identifier: pmid:${id}`,
      year ? `Year: ${year}` : '',
    ]
      .filter(Boolean)
      .join(' | ')
      .slice(0, 2000)
    return [
      {
        id: `pmid:${id}`,
        url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
        title,
        snippet,
        ...(authors.length ? { authors } : {}),
        ...(published ? { published } : {}),
        ...(year ? { year } : {}),
      },
    ]
  })
}
