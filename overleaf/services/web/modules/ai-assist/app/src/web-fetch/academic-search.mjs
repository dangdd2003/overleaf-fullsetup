import { searchArxiv } from './arxiv-search.mjs'
import { searchPubmed } from './pubmed-search.mjs'

export const ACADEMIC_SOURCES = Object.freeze([
  'crossref',
  'europepmc',
  'datacite',
  'arxiv',
  'openalex',
  'pubmed',
])

const MAX_HITS = 20
const MAX_QUERY = 500

function text(value, max = 500) {
  return typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : ''
}

function doiLink(value) {
  if (typeof value !== 'string' || value.length > 512) return null
  const doi = value.trim()
  if (!/^10\.\d{4,9}\/[\x21-\x7e]+$/i.test(doi)) return null
  const parts = doi.split('/')
  if (parts.some(part => part === '.' || part === '..' || !part)) return null
  return {
    id: `doi:${doi}`,
    url: `https://doi.org/${parts.map(encodeURIComponent).join('/')}`,
  }
}

function names(values, convert) {
  return Array.isArray(values)
    ? values.slice(0, 20).map(convert).filter(Boolean)
    : []
}

function metadataSnippet(hit, { venue, description, access } = {}) {
  const fields = [
    hit.authors.length ? `Authors: ${hit.authors.join(', ')}` : '',
    venue ? `Venue: ${text(venue, 300)}` : '',
    `Identifier: ${hit.id}`,
    hit.year ? `Year: ${hit.year}` : '',
    access ? `Access: ${text(access, 100)}` : '',
    description
      ? `Metadata description: ${text(description.replace(/<[^>]*>/g, ' '), 1000)}`
      : '',
  ]
  return fields.filter(Boolean).join(' | ').slice(0, 2000)
}

function crossref(item) {
  const identity = doiLink(item?.DOI)
  const title = text(Array.isArray(item?.title) ? item.title[0] : '')
  if (!identity || !title) return null
  const year = item?.published?.['date-parts']?.[0]?.[0]
  const hit = {
    ...identity,
    title,
    authors: names(item.author, a =>
      text(
        [text(a?.given), text(a?.family)].filter(Boolean).join(' ') ||
          text(a?.name)
      )
    ),
    year: Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : null,
  }
  return {
    ...hit,
    snippet: metadataSnippet(hit, {
      venue: Array.isArray(item['container-title'])
        ? item['container-title'][0]
        : '',
      description: text(item.abstract, 2000),
    }),
  }
}

function europepmc(item) {
  let identity = doiLink(item?.doi)
  if (
    !identity &&
    typeof item?.source === 'string' &&
    typeof item?.id === 'string' &&
    /^[A-Z0-9]{1,20}$/i.test(item.source) &&
    /^[A-Z0-9_-]{1,100}$/i.test(item.id)
  ) {
    identity = {
      id: `${item.source}:${item.id}`,
      url: `https://europepmc.org/article/${item.source}/${item.id}`,
    }
  }
  if (
    identity &&
    typeof item?.id === 'string' &&
    ((item?.source === 'MED' && /^\d{1,20}$/.test(item.id)) ||
      (item?.source === 'PMC' && /^PMC\d{1,20}$/i.test(item.id)))
  ) {
    identity.url = `https://europepmc.org/article/${item.source}/${item.id}`
  }
  const title = text(item?.title)
  if (!identity || !title) return null
  const year =
    typeof item.pubYear === 'string' && /^\d{4}$/.test(item.pubYear)
      ? Number(item.pubYear)
      : null
  const hit = {
    ...identity,
    title,
    authors: text(item.authorString) ? [text(item.authorString)] : [],
    year,
  }
  return {
    ...hit,
    snippet: metadataSnippet(hit, {
      venue: item.journalTitle,
      description: text(item.abstractText, 2000),
      access: item.isOpenAccess === 'Y' ? 'open access' : '',
    }),
  }
}

function datacite(item) {
  const attr = item?.attributes
  const identity = doiLink(attr?.doi)
  const title = text(Array.isArray(attr?.titles) ? attr.titles[0]?.title : '')
  if (!identity || !title) return null
  const year = attr?.publicationYear
  const hit = {
    ...identity,
    title,
    authors: names(attr?.creators, creator => text(creator?.name)),
    year: Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : null,
  }
  return {
    ...hit,
    snippet: metadataSnippet(hit, {
      venue: attr.publisher,
      description: text(
        Array.isArray(attr.descriptions)
          ? attr.descriptions[0]?.description
          : '',
        2000
      ),
    }),
  }
}

function openalex(item) {
  // OpenAlex supplies URLs. Extract the identifier; never send the reader
  // to a host supplied by a result. A work without a DOI still has a record.
  const workId = /^https:\/\/openalex\.org\/(W\d+)$/i
    .exec(item?.id)?.[1]
    ?.toUpperCase()
  const title = text(item?.display_name)
  if (!workId || !title) return null
  const doi =
    typeof item.doi === 'string' &&
    doiLink(item.doi.replace(/^https:\/\/doi\.org\//i, ''))
  const year = item.publication_year
  const hit = {
    ...(doi || {
      id: `OpenAlex:${workId}`,
      url: `https://api.openalex.org/works/${workId}`,
    }),
    title,
    authors: names(item.authorships, x => text(x?.author?.display_name)),
    year: Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : null,
  }
  return {
    ...hit,
    snippet: metadataSnippet(hit, {
      venue: item.primary_location?.source?.display_name,
      access: item.open_access?.is_oa === true ? 'open access' : '',
    }),
  }
}

// One bounded page from one index. Only PubMed needs a second call: one
// summary batch for the IDs returned by its keyword search.
const indexes = {
  crossref: {
    url: 'https://api.crossref.org/works',
    params: (query, limit) => ({ query, rows: limit }),
    records: body => body?.message?.items,
    hit: crossref,
  },
  europepmc: {
    url: 'https://www.ebi.ac.uk/europepmc/webservices/rest/search',
    params: (query, limit) => ({
      query,
      format: 'json',
      resultType: 'core',
      pageSize: limit,
    }),
    records: body => body?.resultList?.result,
    hit: europepmc,
  },
  datacite: {
    url: 'https://api.datacite.org/dois',
    params: (query, limit) => ({
      query,
      'resource-type-id': 'dataset',
      'page[size]': limit,
    }),
    records: body => body?.data,
    hit: datacite,
  },
  openalex: {
    url: 'https://api.openalex.org/works',
    params: (query, limit) => ({
      search: query,
      per_page: limit,
      select:
        'id,doi,display_name,publication_year,authorships,primary_location,open_access',
    }),
    records: body => body?.results,
    hit: openalex,
  },
}

async function jsonHits(source, query, limit, getJson) {
  const index = indexes[source]
  const url = new URL(index.url)
  url.search = new URLSearchParams(index.params(query, limit)).toString()
  const records = index.records(await getJson(url.href))
  if (!Array.isArray(records))
    throw new Error(`Malformed ${source} search response`)
  return records.slice(0, limit).map(index.hit)
}

export async function searchAcademic({
  source,
  query,
  limit = 10,
  getJson,
  getText,
} = {}) {
  if (!ACADEMIC_SOURCES.includes(source))
    throw new TypeError('Unknown academic search source')
  if (
    typeof query !== 'string' ||
    !query.trim() ||
    query.length > MAX_QUERY ||
    /[\u0000-\u001f\u007f]/.test(query)
  )
    throw new TypeError('Invalid academic search query')
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HITS)
    throw new RangeError(`limit must be between 1 and ${MAX_HITS}`)
  query = query.trim()
  const hits =
    source === 'arxiv'
      ? await searchArxiv({ query, limit, getText })
      : source === 'pubmed'
        ? await searchPubmed({ query, limit, getJson })
        : await jsonHits(source, query, limit, getJson)
  const seen = new Set()
  const results = hits
    .filter(hit => {
      if (!hit) return false
      const key = hit.id.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .map(hit => ({
      ...hit,
      ...(!hit.published && hit.year ? { published: String(hit.year) } : {}),
    }))
  return { results }
}
