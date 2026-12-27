import { expect } from 'chai'
import { matchesQuery } from '../../../../frontend/js/citations/match'
import { bibFileName } from '../../../../frontend/js/shared/bib-file-name'
import { baseCitationKey } from '../../../../frontend/js/shared/citation-key'
import { isSameReference } from '../../../../frontend/js/shared/same-reference'

describe('bibFileName', function () {
  it('is the key of one reference', function () {
    expect(bibFileName(['Vaswani2017'])).to.equal('Vaswani2017.bib')
    expect(bibFileName(['DBLP:conf/nips/V17'])).to.equal('DBLP-conf-nips-V17.bib')
  })

  it('is one file for several', function () {
    expect(bibFileName(['a', 'b'])).to.equal('references.bib')
  })
})

describe('isSameReference', function () {
  const title = 'Attention Is All You Need'

  it('compares the DOI first', function () {
    const doi = '10.48550/arXiv.1706.03762'
    expect(
      isSameReference({ doi }, { doi: `https://doi.org/${doi.toLowerCase()}` })
    ).to.be.true
    expect(isSameReference({ title, doi }, { title, doi: '10.1/x' })).to.be.false
  })

  it('compares title and year without markup, case and punctuation', function () {
    expect(
      isSameReference(
        { title, year: '2017' },
        { title: '{Attention} is all you need.', date: '2017-06-12' }
      )
    ).to.be.true
    expect(isSameReference({ title }, { title, year: '2017' })).to.be.true
    expect(
      isSameReference({ title, year: '2017' }, { title, year: '2023' })
    ).to.be.false
  })

  it('never matches entries without a title or DOI', function () {
    expect(isSameReference({ year: '2017' }, { year: '2017' })).to.be.false
  })
})

describe('letters that NFD keeps', function () {
  it('are kept in a generated key', function () {
    expect(baseCitationKey({ author: 'Đặng, Đức', year: '2026' })).to.equal(
      'Dang2026'
    )
  })

  it('do not count when searching', function () {
    const hit = { key: 'k', fields: { author: 'Đặng', title: 'Łódź' } }
    expect(matchesQuery(hit, 'dang lodz')).to.equal(true)
    expect(matchesQuery(hit, 'Đang')).to.equal(true)
  })
})
