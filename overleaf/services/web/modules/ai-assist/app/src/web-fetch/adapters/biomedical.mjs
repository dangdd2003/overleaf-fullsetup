import { makeDocument } from '../document.mjs'
import { fragmentToMarkdown, htmlText } from '../extract/html.mjs'
import { collapse, webError } from '../util.mjs'
import { facts, optional } from './common.mjs'

/** PMC paths must not fall through to generic or paid readers, even on API failure. */
export function isRestrictedPmcUrl(url) {
  const host = url.hostname.toLowerCase().replace(/\.+$/, '')
  return (
    (host === 'pmc.ncbi.nlm.nih.gov' &&
      /^\/articles(?:\/|$)/i.test(url.pathname)) ||
    (host === 'www.ncbi.nlm.nih.gov' &&
      /^\/pmc\/articles(?:\/|$)/i.test(url.pathname)) ||
    ((host === 'europepmc.org' || host === 'www.europepmc.org') &&
      /^\/(?:articles\/PMC\d+|article\/PMC\/)/i.test(url.pathname))
  )
}

/** Recognize article URLs, not arbitrary URLs that happen to contain an ID. */
export function biomedicalIdOf(url) {
  const host = url.hostname.toLowerCase().replace(/\.+$/, '')
  let path
  try {
    path = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  let match
  if (host === 'pubmed.ncbi.nlm.nih.gov') {
    match = /^\/(\d+)\/?$/.exec(path)
    if (match) return { source: 'pubmed', id: match[1] }
  }
  if (host === 'pmc.ncbi.nlm.nih.gov' || host === 'www.ncbi.nlm.nih.gov') {
    match =
      /^\/(?:pmc\/)?articles\/(PMC\d+)(?:\/(?:pdf|full)(?:\/[^/]+\.pdf)?)?\/?$/i.exec(
        path
      )
    if (match) return { source: 'pmc', id: match[1].toUpperCase() }
  }
  if (host === 'europepmc.org' || host === 'www.europepmc.org') {
    match =
      /^\/articles\/(PMC\d+)(?:\/(?:pdf|full)(?:\/[^/]+\.pdf)?)?\/?$/i.exec(
        path
      )
    if (match) return { source: 'pmc', id: match[1].toUpperCase() }
    match = /^\/article\/(MED|PMC)\/(\d+|PMC\d+)\/?$/i.exec(path)
    if (match)
      return {
        source: match[1].toLowerCase() === 'med' ? 'pubmed' : 'pmc',
        id:
          match[1].toLowerCase() === 'pmc'
            ? `PMC${match[2].replace(/^PMC/i, '')}`
            : match[2],
      }
  }
  if (
    host === 'www.biorxiv.org' ||
    host === 'biorxiv.org' ||
    host === 'www.medrxiv.org' ||
    host === 'medrxiv.org'
  ) {
    match =
      /^\/content\/(10\.(?:1101|64898)\/[a-z0-9.]+?)(?:v(\d+))?(?:\.full(?:\.pdf)?|\.abstract|\.pdf)?\/?$/i.exec(
        path
      )
    if (match)
      return {
        source: host.includes('medrxiv') ? 'medrxiv' : 'biorxiv',
        id: match[1],
        version: match[2] || '',
      }
  }
  return null
}

function header(meta) {
  return [
    `# ${meta.title || meta.id}`,
    facts([
      ['Authors', meta.authors],
      ['Journal', meta.journal],
    ]),
    facts([
      ['PMID', meta.pmid],
      ['PMCID', meta.pmcid],
      ['DOI', meta.doi],
      ['Version', meta.version],
      ['Published', meta.date],
      ['License', meta.license],
    ]),
    meta.abstract ? `**Abstract:** ${htmlText(meta.abstract)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

async function europeRecord(ref, ctx) {
  const query =
    ref.source === 'pubmed' ? `EXT_ID:${ref.id} AND SRC:MED` : `PMCID:${ref.id}`
  const data = await ctx.getJson(
    `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(query)}&format=json&resultType=core&pageSize=10`
  )
  return (data?.resultList?.result || []).find(row =>
    ref.source === 'pubmed'
      ? String(row.pmid || (row.source === 'MED' && row.id) || '') === ref.id
      : String(row.pmcid || '').toUpperCase() === ref.id
  )
}

// A challenge or an HTML error page may also have a <body>. Only accept a
// JATS article root; never resolve a DTD or entities from the network.
function jatsBody(xml) {
  if (!xml) return ''
  const prefix = xml
    .slice(0, 16384)
    .replace(/<!--[^]*?-->|<\?[^]*?\?>|<!DOCTYPE[^>]*>/gi, '')
    .trimStart()
  if (!/^<article[\s>]/i.test(prefix)) return ''
  const open = /<body(?:\s[^>]*)?>/i.exec(xml)
  if (!open) return ''
  const start = open.index + open[0].length
  const end = xml.indexOf('</body>', start)
  return end < 0 ? '' : xml.slice(start, end)
}

async function readEurope(url, ref, ctx) {
  const row = await europeRecord(ref, ctx)
  if (!row || !collapse(row.title || ''))
    throw webError(`No biomedical record for ${ref.id}.`, { kind: 'network' })
  const meta = {
    id: ref.id,
    title: row.title,
    authors: row.authorString,
    journal: row.journalTitle || row.journalInfo?.journal?.title,
    pmid: row.pmid,
    pmcid: row.pmcid,
    doi: row.doi,
    date: row.firstPublicationDate,
    license: row.license,
    abstract: row.abstractText,
  }
  let body = ''
  // Only the designated OA XML endpoint, and only after the API marks this record OA.
  if (row.isOpenAccess === 'Y' && /^PMC\d+$/.test(row.pmcid || '')) {
    const xml = await optional(
      ctx.getText(
        `https://www.ebi.ac.uk/europepmc/webservices/rest/${row.pmcid}/fullTextXML`
      )
    )
    const articleBody = jatsBody(xml)
    if (articleBody) {
      // Preserve JATS section headings and paragraphs for web_fetch page/find.
      body = fragmentToMarkdown(
        articleBody
          .replace(/<title(?:\s[^>]*)?>/gi, '<h2>')
          .replace(/<\/title>/gi, '</h2>'),
        url
      )
    }
  }
  const doc = makeDocument({
    url,
    title: meta.title || ref.id,
    text: [
      header(meta),
      body ||
        '**Metadata only:** Full text is not available from the designated open-access endpoint.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    published: meta.date,
  })
  return body ? doc : { ...doc, partial: true, quality: 'ok' }
}

async function readPreprint(url, ref, ctx) {
  const data = await ctx.getJson(
    `https://api.biorxiv.org/details/${ref.source}/${ref.id}/na/json`
  )
  const rows = (Array.isArray(data?.collection) ? data.collection : []).filter(
    row =>
      String(row.doi || '').toLowerCase() === ref.id.toLowerCase() &&
      (!row.server || row.server.toLowerCase() === ref.source) &&
      /^\d+$/.test(String(row.version))
  )
  const row = ref.version
    ? rows.find(item => String(item.version) === ref.version)
    : rows.sort((a, b) => Number(b.version) - Number(a.version))[0]
  if (!row || !collapse(row.title || ''))
    throw webError(
      `No ${ref.source} record for ${ref.id}${ref.version ? `v${ref.version}` : ''}.`,
      { kind: 'network' }
    )
  const meta = {
    id: ref.id,
    title: collapse(row.title || ''),
    authors: row.authors,
    doi: row.doi,
    version: row.version,
    date: row.date,
    license: row.license,
    abstract: row.abstract,
  }
  // The details API describes metadata; do not follow its untrusted XML URL.
  return {
    ...makeDocument({
      url,
      title: meta.title || ref.id,
      text: `${header(meta)}\n\n**Metadata only:** Full text was not retrieved.`,
      published: meta.date,
    }),
    partial: true,
    quality: 'ok',
  }
}

export const biomedicalAdapter = {
  name: 'biomedical',
  match: url => Boolean(biomedicalIdOf(url)),
  async read(url, ctx) {
    const ref = biomedicalIdOf(new URL(url))
    if (!ref) throw webError('Unsupported biomedical URL.', { kind: 'network' })
    return ref.source === 'biorxiv' || ref.source === 'medrxiv'
      ? readPreprint(url, ref, ctx)
      : readEurope(url, ref, ctx)
  },
}
