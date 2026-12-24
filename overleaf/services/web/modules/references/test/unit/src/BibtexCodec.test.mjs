import { describe, expect, it } from 'vitest'
import {
  parseBibtex,
  toBibtex,
  toSharedFields,
} from '../../../app/src/BibtexCodec.mjs'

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

describe('toSharedFields', () => {
  const convert = text => toBibtex(toSharedFields(parseBibtex(text)[0]))

  it('renames the BibLaTeX fields of a Zotero article', () => {
    expect(
      convert(
        '@article{a_b_2020, title = {T}, journaltitle = {J}, date = {2020-05-28}, urldate = {2024-01-02}}'
      )
    ).toBe(
      '@article{a_b_2020,\n  title = {T},\n  journal = {J},\n  year = 2020,\n  month = may,\n  urldate = {2024-01-02}\n}\n'
    )
  })

  it('uses the event as the book title only when there is none', () => {
    const both = convert(
      '@inproceedings{he, eventtitle = {CVPR}, booktitle = {Proc. CVPR}, date = {2016-06}}'
    )
    expect(both).toContain('eventtitle = {CVPR}')
    expect(both).toContain('booktitle = {Proc. CVPR}')
    expect(both).toContain('year = 2016,\n  month = jun')
    const alone = convert('@inproceedings{he, eventtitle = {CVPR}}')
    expect(alone).toBe('@inproceedings{he,\n  booktitle = {CVPR}\n}\n')
  })

  it('makes a thesis one that BibTeX knows', () => {
    expect(
      convert('@thesis{x, type = {mathesis}, institution = {MIT}, date = {1999}}')
    ).toBe('@mastersthesis{x,\n  school = {MIT},\n  year = 1999\n}\n')
  })

  it('leaves BibTeX entries and dates it cannot read alone', () => {
    const entry = '@article{x,\n  year = 2020,\n  journal = {J}\n}\n'
    expect(convert(entry)).toBe(entry)
    const undated = '@misc{x,\n  date = {n.d.}\n}\n'
    expect(convert(undated)).toBe(undated)
  })
})
