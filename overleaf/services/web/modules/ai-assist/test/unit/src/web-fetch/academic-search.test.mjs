import { describe, it } from 'vitest'
import { expect } from 'chai'
import { searchAcademic } from '../../../../app/src/web-fetch/academic-search.mjs'

describe('academic keyword search', function () {
  it('searches Crossref once with encoded query and bounded results', async function () {
    const calls = []
    const result = await searchAcademic({
      source: 'crossref',
      query: ' solar & wind ',
      limit: 1,
      getJson: async url => {
        calls.push(new URL(url))
        return {
          message: {
            items: [
              {
                DOI: '10.1234/a?b#c',
                title: ['A title'],
                author: [{ given: 'Ada', family: 'Lovelace' }],
                published: { 'date-parts': [[2020]] },
              },
              { DOI: '10.1234/other', title: ['Other'] },
            ],
          },
        }
      },
    })
    expect(calls).to.have.length(1)
    expect(calls[0].origin + calls[0].pathname).to.equal(
      'https://api.crossref.org/works'
    )
    expect(calls[0].searchParams.get('query')).to.equal('solar & wind')
    expect(calls[0].searchParams.get('rows')).to.equal('1')
    expect(result.results).to.deep.equal([
      {
        id: 'doi:10.1234/a?b#c',
        url: 'https://doi.org/10.1234/a%3Fb%23c',
        title: 'A title',
        authors: ['Ada Lovelace'],
        year: 2020,
        snippet:
          'Authors: Ada Lovelace | Identifier: doi:10.1234/a?b#c | Year: 2020',
        published: '2020',
      },
    ])
  })

  it('normalizes Europe PMC records with and without DOI', async function () {
    const result = await searchAcademic({
      source: 'europepmc',
      query: 'cancer',
      getJson: async url => {
        const u = new URL(url)
        expect(u.searchParams.get('format')).to.equal('json')
        expect(u.searchParams.get('pageSize')).to.equal('10')
        return {
          resultList: {
            result: [
              {
                doi: '10.1000/x',
                title: ' Paper ',
                pubYear: '2022',
                authorString: 'A, B',
              },
              { source: 'MED', id: '123', title: 'Another' },
            ],
          },
        }
      },
    })
    expect(result.results[0]).to.deep.equal({
      id: 'doi:10.1000/x',
      url: 'https://doi.org/10.1000/x',
      title: 'Paper',
      authors: ['A, B'],
      year: 2022,
      snippet: 'Authors: A, B | Identifier: doi:10.1000/x | Year: 2022',
      published: '2022',
    })
    expect(result.results[1].url).to.equal(
      'https://europepmc.org/article/MED/123'
    )
  })

  it('filters DataCite to datasets and handles creator metadata', async function () {
    const result = await searchAcademic({
      source: 'datacite',
      query: 'climate',
      limit: 3,
      getJson: async url => {
        const u = new URL(url)
        expect(u.searchParams.get('resource-type-id')).to.equal('dataset')
        expect(u.searchParams.get('page[size]')).to.equal('3')
        return {
          data: [
            {
              attributes: {
                doi: '10.1234/data',
                titles: [{ title: 'Dataset' }],
                creators: [{ name: 'Researcher' }],
                publicationYear: 2021,
              },
            },
          ],
        }
      },
    })
    expect(result.results).to.deep.equal([
      {
        id: 'doi:10.1234/data',
        url: 'https://doi.org/10.1234/data',
        title: 'Dataset',
        authors: ['Researcher'],
        year: 2021,
        snippet:
          'Authors: Researcher | Identifier: doi:10.1234/data | Year: 2021',
        published: '2021',
      },
    ])
  })

  it('skips invalid records and never trusts provider URLs', async function () {
    const result = await searchAcademic({
      source: 'europepmc',
      query: 'x',
      getJson: async () => ({
        resultList: {
          result: [
            null,
            { title: 'bad', doi: '10.1234/../evil', source: '../', id: '1' },
            { title: 'bad', source: 'MED', id: '../evil' },
            { title: 'good', doi: '10.1234/safe', url: 'javascript:alert(1)' },
          ],
        },
      }),
    })
    expect(result.results).to.have.length(1)
    expect(result.results[0].url).to.equal('https://doi.org/10.1234/safe')
  })

  it('deduplicates identifiers and provides bounded discovery metadata', async function () {
    const result = await searchAcademic({
      source: 'europepmc',
      query: 'x',
      getJson: async () => ({
        resultList: {
          result: [
            {
              source: 'MED',
              id: '123',
              doi: '10.1234/ABC',
              title: 'First',
              authorString: 'Author',
              journalTitle: 'Journal',
              pubYear: '2020',
              isOpenAccess: 'Y',
              abstractText: '<p>Summary</p>',
            },
            {
              source: 'MED',
              id: '456',
              doi: '10.1234/abc',
              title: 'Duplicate',
            },
          ],
        },
      }),
    })
    expect(result.results).to.have.length(1)
    expect(result.results[0].url).to.equal(
      'https://europepmc.org/article/MED/123'
    )
    expect(result.results[0].snippet).to.include(
      'Authors: Author | Venue: Journal'
    )
    expect(result.results[0].snippet).to.include('Access: open access')
    expect(result.results[0].snippet).to.include(
      'Metadata description: Summary'
    )
  })

  it('searches OpenAlex once, using DOI links or the canonical work record', async function () {
    const calls = []
    const { results } = await searchAcademic({
      source: 'openalex',
      query: 'solar & wind',
      limit: 3,
      getJson: async target => {
        const url = new URL(target)
        calls.push(url.origin + url.pathname)
        expect(url.searchParams.get('search')).to.equal('solar & wind')
        expect(url.searchParams.get('per_page')).to.equal('3')
        return {
          results: [
            {
              id: 'https://openalex.org/W123',
              display_name: 'Wind',
              doi: 'https://doi.org/10.1234/wind',
              publication_year: 2023,
              authorships: [{ author: { display_name: 'A. Author' } }],
            },
            {
              id: 'https://openalex.org/W124',
              display_name: 'Solar',
              doi: null,
            },
            { id: 'https://example.org/W125', display_name: 'Untrusted ID' },
          ],
        }
      },
    })
    expect(calls).to.deep.equal(['https://api.openalex.org/works'])
    expect(results.map(hit => hit.url)).to.deep.equal([
      'https://doi.org/10.1234/wind',
      'https://api.openalex.org/works/W124',
    ])
    expect(results[0].snippet).to.include('A. Author')
    expect(results[0].published).to.equal('2023')
  })

  it('rejects invalid arguments before transport', async function () {
    let calls = 0
    const getJson = async () => {
      calls++
    }
    for (const args of [
      { source: 'other', query: 'x' },
      { source: 'crossref', query: '' },
      { source: 'crossref', query: 'x\n' },
      { source: 'crossref', query: 'x'.repeat(501) },
      { source: 'crossref', query: 'x', limit: 21 },
      { source: 'crossref', query: 'x', limit: 1.5 },
    ]) {
      let error
      try {
        await searchAcademic({ ...args, getJson })
      } catch (caught) {
        error = caught
      }
      expect(error).to.be.instanceOf(Error)
    }
    expect(calls).to.equal(0)
  })

  it('rejects malformed envelopes and propagates transport errors', async function () {
    for (const source of ['crossref', 'europepmc', 'datacite', 'openalex']) {
      try {
        await searchAcademic({ source, query: 'x', getJson: async () => ({}) })
        expect.fail('expected rejection')
      } catch (error) {
        expect(error.message).to.include('Malformed')
      }
    }
    const failure = new Error('meter exhausted')
    try {
      await searchAcademic({
        source: 'crossref',
        query: 'x',
        getJson: async () => {
          throw failure
        },
      })
      expect.fail('expected rejection')
    } catch (error) {
      expect(error).to.equal(failure)
    }
  })
})
