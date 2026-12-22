import { expect } from 'chai'
import { parseBibEntries } from '../../../../frontend/js/bib-editor/bib-entries'
import {
  appendEntriesChange,
  deleteEntryChange,
  updateEntryChanges,
  type Change,
} from '../../../../frontend/js/bib-editor/edits'

const SOURCE = `% Project bibliography
@string{jan = "January"}

@article{smith2020,
  author = {Smith, Jane},   % first author
  title = {A title},
  year = 2020,
  month = jan,
}

@book{dup2020,
  title = {First},
}
@book{dup2020,
  title = {Second},
}
`

function apply(text: string, changes: Change[]) {
  return [...changes]
    .sort((a, b) => b.from - a.from)
    .reduce((acc, c) => acc.slice(0, c.from) + c.insert + acc.slice(c.to), text)
}

function entry(text: string, id: string) {
  const item = parseBibEntries(text).find(i => i.entry.id === id)
  if (!item) throw new Error(`no entry ${id}`)
  return item
}

describe('bib editor entries', () => {
  it('keeps duplicate keys with distinct ids in document order', () => {
    const ids = parseBibEntries(SOURCE).map(item => item.entry.id)
    expect(ids).to.deep.equal(['smith2020#0', 'dup2020#0', 'dup2020#1'])
  })

  it('reports missing required fields', () => {
    const item = entry(SOURCE, 'dup2020#0')
    expect(item.entry.getMissingFieldGroups().length).to.be.greaterThan(0)
  })

  it('replaces only the edited field value', () => {
    const item = entry(SOURCE, 'smith2020#0')
    const next = {
      type: item.entry.type,
      key: item.entry.key,
      fields: { author: 'Smith, Jane', title: 'A new title', year: '2020', month: '#jan#' },
    }
    const result = apply(SOURCE, updateEntryChanges(SOURCE, item, next))
    expect(result).to.equal(
      SOURCE.replace('title = {A title}', 'title = {A new title}')
    )
  })

  it('keeps comments and @string when a field is deleted', () => {
    const item = entry(SOURCE, 'smith2020#0')
    const next = {
      type: item.entry.type,
      key: item.entry.key,
      fields: { author: 'Smith, Jane', title: 'A title', year: '2020' },
    }
    const result = apply(SOURCE, updateEntryChanges(SOURCE, item, next))
    expect(result).to.contain('% Project bibliography')
    expect(result).to.contain('@string{jan = "January"}')
    expect(result).to.contain('author = {Smith, Jane},   % first author')
    expect(result).not.to.contain('month')
    expect(result).to.contain('  year = 2020,\n}')
  })

  it('adds a field after the last one and changes the key in place', () => {
    const item = entry(SOURCE, 'dup2020#1')
    const next = {
      type: 'misc',
      key: 'dup2021',
      fields: { title: 'Second', doi: '10.1/x' },
    }
    const result = apply(SOURCE, updateEntryChanges(SOURCE, item, next))
    expect(result).to.contain(
      '@misc{dup2021,\n  title = {Second},\n  doi = {10.1/x},\n}'
    )
    expect(result).to.contain('@book{dup2020,\n  title = {First},\n}')
  })

  it('writes macros without delimiters and escapes nothing else', () => {
    const item = entry(SOURCE, 'smith2020#0')
    const next = {
      type: 'article',
      key: 'smith2020',
      fields: {
        author: 'Smith, Jane',
        title: 'Issue ##1',
        year: '2020',
        month: '#feb#',
      },
    }
    const result = apply(SOURCE, updateEntryChanges(SOURCE, item, next))
    expect(result).to.contain('month = feb,')
    expect(result).to.contain('title = {Issue #1},')
  })

  it('does not change the document when nothing differs', () => {
    const item = entry(SOURCE, 'smith2020#0')
    const next = {
      type: 'article',
      key: 'smith2020',
      fields: Object.fromEntries(
        item.entry.getFieldsArray().map(({ key, value }) => [key, value.toEditableString()])
      ),
    }
    expect(updateEntryChanges(SOURCE, item, next)).to.deep.equal([])
  })

  it('deletes one entry with its line and keeps the rest', () => {
    const item = entry(SOURCE, 'dup2020#0')
    const result = apply(SOURCE, [deleteEntryChange(SOURCE, item)])
    expect(result).to.equal(
      SOURCE.replace('@book{dup2020,\n  title = {First},\n}\n', '')
    )
  })

  it('appends new entries at the end of the document', () => {
    const change = appendEntriesChange(SOURCE, [
      { type: 'misc', key: 'added', fields: { title: 'New' } },
    ])
    expect(change).not.to.equal(null)
    const result = apply(SOURCE, change ? [change] : [])
    expect(result.startsWith(SOURCE)).to.equal(true)
    expect(result.endsWith('@misc{added,\n  title = {New},\n}\n')).to.equal(true)
  })
})
