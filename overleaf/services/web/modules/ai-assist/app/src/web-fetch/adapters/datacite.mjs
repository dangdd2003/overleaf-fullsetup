import { htmlText } from '../extract/html.mjs'
import { collapse } from '../util.mjs'

/**
 * Look up a bare DOI using the guarded adapter context's getJson method.
 * Returns DOI metadata, or null for a malformed/empty response. Transport
 * errors propagate; callers may use optional() when this is a fallback.
 * The landing URL is not evidence that the resource is open access.
 */
export async function dataciteMeta(doi, ctx) {
  if (typeof doi !== 'string' || !/^10\.\d{4,9}\/\S+$/i.test(doi)) return null
  const body = await ctx.getJson(
    `https://api.datacite.org/dois/${encodeURIComponent(doi)}`
  )
  const data = body?.data
  const attrs = data?.attributes
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return null
  const recordDoi = attrs.doi ?? data.id
  if (
    typeof recordDoi !== 'string' ||
    recordDoi.toLowerCase() !== doi.toLowerCase()
  )
    return null
  const titles = Array.isArray(attrs.titles) ? attrs.titles : []
  const creators = Array.isArray(attrs.creators) ? attrs.creators : []
  const descriptions = Array.isArray(attrs.descriptions)
    ? attrs.descriptions
    : []
  const title = collapse(
    titles.find(item => !item?.titleType)?.title || titles[0]?.title || ''
  )
  const authors = creators
    .map(item =>
      collapse(
        item?.name ||
          [item?.givenName, item?.familyName].filter(Boolean).join(' ')
      )
    )
    .filter(Boolean)
  const abstract = descriptions.find(
    item => item?.descriptionType === 'Abstract'
  )?.description
  const year = String(attrs.publicationYear ?? '')
  return {
    doi,
    title,
    authors,
    venue: collapse(
      typeof attrs.publisher === 'string'
        ? attrs.publisher
        : attrs.publisher?.name
    ),
    published: /^\d{4}$/.test(year) ? year : '',
    abstract: typeof abstract === 'string' ? htmlText(abstract) : '',
    resourceType: collapse(attrs.types?.resourceTypeGeneral),
    landingUrl: typeof attrs.url === 'string' ? attrs.url : '',
  }
}
