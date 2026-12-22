import { describe, it } from 'vitest'
import { expect } from 'chai'
import {
  biomedicalAdapter,
  biomedicalIdOf,
  isRestrictedPmcUrl,
} from '../../../../app/src/web-fetch/adapters/biomedical.mjs'

const id = value => biomedicalIdOf(new URL(value))

describe('biomedical adapter', function () {
  it('recognizes only supported article links and versions', function () {
    expect(id('https://pubmed.ncbi.nlm.nih.gov/123/')).to.deep.equal({
      source: 'pubmed',
      id: '123',
    })
    expect(id('https://pmc.ncbi.nlm.nih.gov/articles/PMC123/')).to.deep.equal({
      source: 'pmc',
      id: 'PMC123',
    })
    expect(id('https://europepmc.org/article/MED/123')).to.deep.equal({
      source: 'pubmed',
      id: '123',
    })
    expect(
      id('https://www.biorxiv.org/content/10.1101/2020.01.01.123456v2.full.pdf')
    ).to.deep.equal({
      source: 'biorxiv',
      id: '10.1101/2020.01.01.123456',
      version: '2',
    })
    expect(id('https://example.org/articles/PMC123')).to.equal(null)
    expect(id('https://pubmed.ncbi.nlm.nih.gov/123/other')).to.equal(null)
  })
  it('recognizes canonical PMC aliases and protects other PMC paths', function () {
    for (const url of [
      'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC123/pdf/',
      'https://pmc.ncbi.nlm.nih.gov/articles/PMC123/pdf/file.pdf',
      'https://europepmc.org/articles/PMC123/pdf',
    ]) {
      expect(id(url)).to.deep.equal({ source: 'pmc', id: 'PMC123' })
      expect(isRestrictedPmcUrl(new URL(url))).to.equal(true)
    }
    expect(
      isRestrictedPmcUrl(new URL('https://pmc.ncbi.nlm.nih.gov/tools/'))
    ).to.equal(false)
    expect(id('https://pmc.ncbi.nlm.nih.gov/tools/')).to.equal(null)
    expect(id('https://europepmc.org/articles/PMC123/citedby')).to.equal(null)
    expect(
      id(
        'https://www.medrxiv.org/content/10.64898/2025.12.19.25342655v2.full.pdf'
      )
    ).to.deep.equal({
      source: 'medrxiv',
      id: '10.64898/2025.12.19.25342655',
      version: '2',
    })
  })
  it('reads only OA XML and uses metadata on failure', async function () {
    const calls = []
    const row = {
      title: 'Study',
      pmid: '123',
      pmcid: 'PMC456',
      isOpenAccess: 'Y',
      abstractText: 'Abstract',
    }
    const ctx = {
      getJson: async () => ({ resultList: { result: [row] } }),
      getText: async url => {
        calls.push(url)
        return '<article><body><sec><title>Results</title><p>Full body.</p></sec></body></article>'
      },
    }
    const doc = await biomedicalAdapter.read(
      'https://pubmed.ncbi.nlm.nih.gov/123/',
      ctx
    )
    expect(doc.text).to.include('## Results')
    expect(doc.text).to.include('Full body.')
    expect(calls).to.deep.equal([
      'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC456/fullTextXML',
    ])
    row.isOpenAccess = 'N'
    const restricted = await biomedicalAdapter.read(
      'https://pubmed.ncbi.nlm.nih.gov/123/',
      ctx
    )
    expect(restricted.partial).to.equal(true)
    expect(restricted.quality).to.equal('ok')
    expect(restricted.text).to.include('Metadata only')
    expect(calls).to.have.length(1)
    row.isOpenAccess = 'Y'
    ctx.getText = async () => '<html><body>Service not available</body></html>'
    expect(
      (
        await biomedicalAdapter.read(
          'https://pubmed.ncbi.nlm.nih.gov/123/',
          ctx
        )
      ).partial
    ).to.equal(true)
    ctx.getText = async () => {
      throw new Error('not available')
    }
    expect(
      (
        await biomedicalAdapter.read(
          'https://pubmed.ncbi.nlm.nih.gov/123/',
          ctx
        )
      ).partial
    ).to.equal(true)
  })
  it('selects the requested preprint version without following XML links', async function () {
    const rows = [1, 2].map(version => ({
      doi: '10.1101/2020.01.01.123456',
      version: String(version),
      title: `Version ${version}`,
      jatsxml: 'http://127.0.0.1/',
    }))
    const ctx = {
      getJson: async () => ({ collection: rows }),
      getText: () => {
        throw new Error('unexpected')
      },
    }
    const doc = await biomedicalAdapter.read(
      'https://www.medrxiv.org/content/10.1101/2020.01.01.123456v1',
      ctx
    )
    expect(doc.title).to.equal('Version 1')
    expect(doc.partial).to.equal(true)
    expect(doc.text).to.include('**Version:** 1')
    expect(
      (
        await biomedicalAdapter.read(
          'https://www.medrxiv.org/content/10.1101/2020.01.01.123456',
          ctx
        )
      ).title
    ).to.equal('Version 2')
  })
})
