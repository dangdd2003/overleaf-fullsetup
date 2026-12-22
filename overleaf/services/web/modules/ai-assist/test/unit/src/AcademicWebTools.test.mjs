import assert from 'node:assert/strict'
import { describe, it, beforeAll } from 'vitest'
import {
  AiAssistWebTools,
  normalizeWebSearchSettings,
} from '../../../app/src/AiAssistWebTools.mjs'
import { WebFetcher } from '../../../app/src/web-fetch/WebFetcher.mjs'
import { openWebCache } from '../../../app/src/web-fetch/cache-store.mjs'

const query = 'stellar photometry'
const json = data => ({
  status: 200,
  body: Buffer.from(JSON.stringify(data)),
})
const settings = (extra = {}) =>
  normalizeWebSearchSettings({ providers: {}, academicSearch: true, ...extra })

describe('public academic indexes in the web tools', () => {
  beforeAll(() => openWebCache(':memory:'))
  it('does not expose or contact a public index without opt-in', async () => {
    const tools = new AiAssistWebTools(
      { type: 'searxng', baseUrl: 'https://example.org' },
      { fetchPage: assert.fail, fetchFn: assert.fail }
    )
    assert.equal(
      tools.getToolSpecs()[0].parameters.properties.source,
      undefined
    )
    assert.match(
      (await tools.execute('web_search', { source: 'crossref', query })).error,
      /not enabled/
    )
  })
  it('keeps academic queries source-scoped, including caches, replay and citation numbers', async () => {
    const calls = []
    const tools = new AiAssistWebTools(settings(), {
      cacheOwner: 'academic-search-test',
      prefetch: 2,
      fetchPage: async target => {
        calls.push(new URL(target).host)
        if (target.startsWith('https://api.crossref.org/works?'))
          return json({
            message: {
              items: [{ DOI: '10.1234/article', title: ['An article'] }],
            },
          })
        if (target.startsWith('https://api.datacite.org/dois?'))
          return json({
            data: [
              {
                attributes: {
                  doi: '10.1234/dataset',
                  titles: [{ title: 'A dataset' }],
                },
              },
            ],
          })
        throw new Error('unexpected fetch')
      },
    })
    assert.deepEqual(tools.getToolSpecs()[0].parameters.required, [
      'query',
      'source',
    ])
    assert.match(
      (await tools.execute('web_search', { query })).error,
      /Choose an academic source/
    )
    assert.match(
      (await tools.execute('web_search', { query, source: 'anything' })).error,
      /Unknown academic source/
    )
    const search = source => tools.execute('web_search', { query, source })
    const [paper, data, samePaper] = await Promise.all([
      search('crossref'),
      search('datacite'),
      search('crossref'),
    ])
    assert.deepEqual(paper.results, samePaper.results)
    assert.notEqual(paper.results[0].source, data.results[0].source)
    assert.equal(paper.provider, 'crossref')
    assert.equal(data.provider, 'datacite')
    assert.equal(data.notice, undefined)
    assert.ok((await search('datacite')).notice)
    assert.deepEqual(calls.sort(), ['api.crossref.org', 'api.datacite.org'])
    assert.equal(tools.sources.size, 2)
  })
  it('dispatches arXiv and PubMed through web_search without switching index', async () => {
    const hosts = []
    const tools = new AiAssistWebTools(settings(), {
      cacheOwner: 'academic-index-dispatch',
      fetchPage: async target => {
        const url = new URL(target)
        hosts.push(url.hostname)
        if (url.hostname === 'export.arxiv.org')
          return {
            status: 200,
            body: Buffer.from(
              '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/2401.12345</id><title>Stellar photometry</title><summary>Abstract.</summary></entry></feed>'
            ),
          }
        if (url.pathname.endsWith('esearch.fcgi'))
          return json({ esearchresult: { idlist: ['12345'] } })
        if (url.pathname.endsWith('esummary.fcgi'))
          return json({
            result: {
              uids: ['12345'],
              12345: { uid: '12345', title: 'PubMed record' },
            },
          })
        throw new Error('unexpected fetch')
      },
    })
    for (const [source, expected] of [
      ['arxiv', 'https://arxiv.org/abs/2401.12345'],
      ['pubmed', 'https://pubmed.ncbi.nlm.nih.gov/12345/'],
    ]) {
      const result = await tools.execute('web_search', { query, source })
      assert.equal(result.error, undefined)
      assert.equal(result.provider, source)
      assert.equal(result.results[0].url, expected)
      assert.ok(Number.isInteger(result.results[0].source))
    }
    assert.deepEqual(hosts, [
      'export.arxiv.org',
      'eutils.ncbi.nlm.nih.gov',
      'eutils.ncbi.nlm.nih.gov',
    ])
  })

  it('never falls through to a generic reader when a designated PMC lookup fails', async () => {
    const targets = []
    const fetcher = new WebFetcher({
      rotator: { plan: assert.fail },
      fetchPage: async url => {
        targets.push(url)
        throw new Error('index unavailable')
      },
    })
    await assert.rejects(
      fetcher.read('https://pmc.ncbi.nlm.nih.gov/articles/PMC123/', {
        fresh: true,
      }),
      /index unavailable/
    )
    await assert.rejects(
      fetcher.read('https://www.researchgate.net/publication/123', {
        fresh: true,
      }),
      /not an automated paper source/
    )
    assert.equal(targets.length, 1)
    assert.equal(new URL(targets[0]).hostname, 'www.ebi.ac.uk')
  })
  it('uses DataCite metadata when neither paper index has the DOI', async () => {
    const calls = []
    const fetcher = new WebFetcher({
      fetchPage: async url => {
        calls.push(url)
        if (url.startsWith('https://api.datacite.org/'))
          return json({
            data: {
              id: '10.1234/data',
              attributes: {
                titles: [{ title: 'Survey data' }],
                types: { resourceTypeGeneral: 'Dataset' },
                url: 'https://example.org/unverified',
              },
            },
          })
        throw Object.assign(new Error('not found'), {
          status: 404,
          kind: 'http',
        })
      },
    })
    const doc = await fetcher.read('https://doi.org/10.1234/data', {
      fresh: true,
    })
    assert.equal(doc.partial, true)
    assert.match(doc.text, /Survey data/)
    assert.match(doc.text, /Resource type:\*\* Dataset/)
    assert.match(doc.text, /Metadata only/)
    assert.equal(calls.includes('https://example.org/unverified'), false)
  })
})
