import { expect } from 'chai'
import CitationReferenceIndex from '../../../../frontend/js/entry/reference-index'

const BIB = `@article{smith2020,
  author = {Smith, Jane and Doe, Ann},
  title = {Reference {S}earch in \\'Practice},
  journal = {Journal of Tests},
  year = {2020}
}

@book{muller2019,
  author = {M{\\"u}ller, Anna},
  title = {Quiet Systems},
  year = {2019}
}
`

describe('CitationReferenceIndex', () => {
  it('indexes the keys of the project files', () => {
    const index = new CitationReferenceIndex()
    index.updateIndex({ updates: [{ path: '/a.bib', content: BIB }], deletes: [] })
    expect([...index.getKeys()].sort()).to.deep.equal(['muller2019', 'smith2020'])
  })

  it('finds entries with every word of the query, ignoring case and accents', async () => {
    const index = new CitationReferenceIndex()
    index.updateIndex({ updates: [{ path: '/a.bib', content: BIB }], deletes: [] })
    const found = (await index.search('MULLER quiet')).hits.map(hit => hit._source.EntryKey)
    expect(found).to.deep.equal(['muller2019'])
    const none = (await index.search('smith quiet')).hits
    expect(none).to.have.length(0)
    const byJournal = (await index.search('tests 2020')).hits.map(hit => hit._source.EntryKey)
    expect(byJournal).to.deep.equal(['smith2020'])
  })

  it('keeps TeX and LaTeX in titles', async () => {
    const index = new CitationReferenceIndex()
    const content = '@book{knuth,\n  title = {{\\TeX} and \\LaTeX{} basics},\n}\n'
    index.updateIndex({ updates: [{ path: '/a.bib', content }], deletes: [] })
    const [hit] = (await index.search('latex')).hits
    expect(hit._source.Fields.title).to.equal('TeX and LaTeX basics')
  })

  it('drops the entries of deleted files', () => {
    const index = new CitationReferenceIndex()
    index.updateIndex({ updates: [{ path: '/a.bib', content: BIB }], deletes: [] })
    index.updateIndex({ updates: [], deletes: ['/a.bib'] })
    expect(index.getKeys().size).to.equal(0)
  })
})
