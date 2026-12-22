import { describe, it } from 'vitest'
import { expect } from 'chai'
import { dataciteMeta } from '../../../../app/src/web-fetch/adapters/datacite.mjs'

describe('DataCite DOI metadata fallback', function () {
  it('maps dataset metadata without treating its landing page as open access', async function () {
    let target
    const meta = await dataciteMeta('10.1234/data/a?b', {
      async getJson(url) {
        target = url
        return {
          data: {
            id: '10.1234/data/a?b',
            attributes: {
              titles: [
                { title: 'Alternative', titleType: 'AlternativeTitle' },
                { title: '  Data  set ' },
              ],
              creators: [
                { name: 'Research Group' },
                { givenName: 'Ada', familyName: 'Lovelace' },
              ],
              publisher: { name: 'Repository' },
              publicationYear: 2023,
              descriptions: [
                {
                  descriptionType: 'Abstract',
                  description: '<p>Open &amp; useful</p>',
                },
              ],
              types: { resourceTypeGeneral: 'Dataset' },
              url: 'https://example.org/item',
            },
          },
        }
      },
    })
    expect(target).to.equal(
      'https://api.datacite.org/dois/10.1234%2Fdata%2Fa%3Fb'
    )
    expect(meta).to.deep.equal({
      doi: '10.1234/data/a?b',
      title: 'Data set',
      authors: ['Research Group', 'Ada Lovelace'],
      venue: 'Repository',
      published: '2023',
      abstract: 'Open & useful',
      resourceType: 'Dataset',
      landingUrl: 'https://example.org/item',
    })
    expect(meta).not.to.have.property('oaUrl')
  })

  it('handles sparse software metadata and case-insensitive DOI identity', async function () {
    const meta = await dataciteMeta('10.1234/ABC', {
      getJson: async () => ({
        data: {
          id: '10.1234/abc',
          attributes: {
            types: { resourceTypeGeneral: 'Software' },
            publisher: 'Lab',
          },
        },
      }),
    })
    expect(meta.resourceType).to.equal('Software')
    expect(meta.title).to.equal('')
    expect(meta.authors).to.deep.equal([])
    expect(meta.venue).to.equal('Lab')
  })

  it('rejects invalid inputs and malformed or mismatched records', async function () {
    const ctx = {
      getJson: async () => {
        throw new Error('must not call')
      },
    }
    expect(await dataciteMeta('https://doi.org/10.1234/test', ctx)).to.equal(
      null
    )
    expect(
      await dataciteMeta('10.1234/test', { getJson: async () => ({}) })
    ).to.equal(null)
    expect(
      await dataciteMeta('10.1234/test', {
        getJson: async () => ({
          data: { id: '10.1234/other', attributes: {} },
        }),
      })
    ).to.equal(null)
  })

  it('propagates transport errors, including cancellation', async function () {
    const error = Object.assign(new Error('cancelled'), { code: 'aborted' })
    try {
      await dataciteMeta('10.1234/test', {
        getJson: async () => {
          throw error
        },
      })
      throw new Error('expected rejection')
    } catch (caught) {
      expect(caught).to.equal(error)
    }
  })
})
