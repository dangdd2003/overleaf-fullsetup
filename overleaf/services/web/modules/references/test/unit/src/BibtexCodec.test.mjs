import { describe, expect, it } from 'vitest'
import { parseBibtex, toBibtex } from '../../../app/src/BibtexCodec.mjs'

describe('BibtexCodec', () => {
  it('parses entries with lower-case field names and literal values', () => {
    const [entry] = parseBibtex(
      '@Article{smith2020,\n  Title = {A {Study}},\n  year = 2020\n}\n'
    )
    expect(entry.type).toBe('article')
    expect(entry.key).toBe('smith2020')
    expect(entry.fields).toEqual([
      { name: 'title', value: 'A {Study}' },
      { name: 'year', value: '2020' },
    ])
  })

  it('expands @string macros and concatenations', () => {
    const [entry] = parseBibtex(
      '@string{jan = "Jan"}\n@misc{k, month = jan # {uary}, note = {x}}\n'
    )
    expect(entry.fields.find(f => f.name === 'month').value).toBe('January')
  })

  it('round trips through toBibtex', () => {
    const input = {
      type: 'book',
      key: 'doe1999',
      fields: [
        { name: 'author', value: 'Doe, Jane' },
        { name: 'pages', value: '12' },
      ],
    }
    const text = toBibtex(input)
    expect(text.endsWith('}\n')).toBe(true)
    const [parsed] = parseBibtex(text)
    expect(parsed).toEqual(input)
  })

  it('accepts a record of fields and skips empty values', () => {
    const text = toBibtex({
      type: 'misc',
      key: 'x',
      fields: { title: 'T', note: '' },
    })
    expect(text).toBe('@misc{x,\n  title = {T}\n}\n')
  })

  it('keeps month macros undelimited', () => {
    const [entry] = parseBibtex('@misc{a, month = jun}')
    expect(entry.fields).toEqual([{ name: 'month', value: 'jun' }])
    expect(toBibtex(entry)).toContain('month = jun')
  })
})
