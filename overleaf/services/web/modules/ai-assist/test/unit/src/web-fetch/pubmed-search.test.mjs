import { describe, it } from 'vitest'
import { rejects } from 'node:assert/strict'
import { expect } from 'chai'
import { searchPubmed } from '../../../../app/src/web-fetch/pubmed-search.mjs'

describe('PubMed keyword search', function () {
  it('uses relevance search and a single bounded batch in search order', async function () {
    const calls = []
    const hits = await searchPubmed({
      query: ' cancer & therapy ',
      limit: 3,
      getJson: async url => {
        calls.push(new URL(url))
        if (calls.length === 1)
          return { esearchresult: { idlist: ['22', '11', '22', '99'] } }
        return {
          result: {
            uids: ['11', '22', '99'],
            11: { uid: '11', title: 'Second', url: 'javascript:alert(1)' },
            22: {
              uid: '22',
              title: '<i>First</i> paper',
              authors: [{ name: 'A Smith' }],
              pubdate: '2023 Jan 2',
              fulljournalname: 'Journal',
            },
            99: { uid: '99', title: 'Unrelated' },
          },
        }
      },
    })
    expect(calls).to.have.length(2)
    expect(calls[0].origin + calls[0].pathname).to.equal(
      'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi'
    )
    expect(calls[0].searchParams.get('term')).to.equal('cancer & therapy')
    expect(calls[0].searchParams.get('sort')).to.equal('relevance')
    expect(calls[0].searchParams.get('retmax')).to.equal('3')
    expect(calls[1].pathname.endsWith('/esummary.fcgi')).to.equal(true)
    expect(calls[1].searchParams.get('id')).to.equal('22,11')
    expect(hits).to.deep.equal([
      {
        id: 'pmid:22',
        url: 'https://pubmed.ncbi.nlm.nih.gov/22/',
        title: 'First paper',
        snippet:
          'Authors: A Smith | Venue: Journal | Identifier: pmid:22 | Year: 2023',
        authors: ['A Smith'],
        published: '2023 Jan 2',
        year: 2023,
      },
      {
        id: 'pmid:11',
        url: 'https://pubmed.ncbi.nlm.nih.gov/11/',
        title: 'Second',
        snippet: 'Identifier: pmid:11',
      },
    ])
  })

  it('skips invalid IDs and records and avoids an empty summary request', async function () {
    let calls = 0
    expect(
      await searchPubmed({
        query: 'x',
        getJson: async () => {
          calls++
          return { esearchresult: { idlist: ['../evil', '0', '1/2'] } }
        },
      })
    ).to.deep.equal([])
    expect(calls).to.equal(1)
    calls = 0
    const hits = await searchPubmed({
      query: 'x',
      getJson: async () => {
        calls++
        return calls === 1
          ? { esearchresult: { idlist: ['1', '2', '3'] } }
          : {
              result: {
                uids: ['1', '2', '3', '4'],
                1: { uid: '4', title: 'Wrong' },
                2: { uid: '2', title: '' },
                3: { uid: '3', title: 'Valid' },
                4: { uid: '4', title: 'Extra' },
              },
            }
      },
    })
    expect(hits.map(hit => hit.id)).to.deep.equal(['pmid:3'])
  })

  it('rejects invalid input and malformed responses and propagates errors', async function () {
    let calls = 0
    const getJson = async () => {
      calls++
      return {}
    }
    for (const args of [
      { query: '' },
      { query: 'x\n' },
      { query: 'x'.repeat(501) },
      { query: 'x', limit: 0 },
      { query: 'x', limit: 21 },
      { query: 'x', limit: 1.5 },
    ]) {
      await rejects(searchPubmed({ ...args, getJson }))
    }
    expect(calls).to.equal(0)
    await rejects(searchPubmed({ query: 'x' }))
    await rejects(
      searchPubmed({ query: 'x', getJson }),
      /Malformed PubMed search response/
    )
    await rejects(
      searchPubmed({
        query: 'x',
        getJson: async url =>
          url.includes('esearch') ? { esearchresult: { idlist: ['1'] } } : {},
      }),
      /Malformed PubMed summary response/
    )
    const failure = new Error('transport failure')
    try {
      await searchPubmed({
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
