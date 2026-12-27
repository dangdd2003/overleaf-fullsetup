import { describe, expect, it } from 'vitest'
import { parseBibtex, toBibtex } from '../../../app/src/BibtexCodec.mjs'
import {
  escapeLatexValue,
  unescapeLatexValue,
} from '../../../shared/latex-escape.mts'

const escape = value => escapeLatexValue('title', value)
const unescape = value => unescapeLatexValue('title', value)

describe('escaping library values for BibTeX', () => {
  it.each([
    ['R&D at 100% speed', 'R\\&D at 100\\% speed'],
    ['Issue #4 of snake_case', 'Issue \\#4 of snake\\_case'],
    ['2^n growth', '2\\^{}n growth'],
    ['a price of $5', 'a price of \\$5'],
    ['from $5 to $10 & more', 'from \\$5 to \\$10 \\& more'],
    ['{R&D}', '{R\\&D}'],
    ['\\textbf{A & B}', '\\textbf{A \\& B}'],
    ['a \\\\& b', 'a \\\\\\& b'],
    [
      '\\href{http://a.test/x_y?q=1&r=%20}{A_B}',
      '\\href{http://a.test/x_y?q=1&r=%20}{A\\_B}',
    ],
  ])('escapes %s', (value, escaped) => {
    expect(escape(value)).toBe(escaped)
    expect(escape(escaped)).toBe(escaped)
  })

  it.each([
    'R\\&D, 100\\% and \\#1',
    '{\\\'e}t{\\`a} \\"{o} \\^{e} \\~{n} \\c{c}',
    '$x_1$ and $a^2 & b$',
    '$$x_1$$',
    '\\(x_1\\) \\[y^2\\]',
    '\\ensuremath{x_{1}}',
    '\\url{http://a.test/x_y#z%20}',
    '\\verb|a_b&c|',
    '\\cite{doe_2020} and \\ref{a_b}',
    'Plain {Title} with~a tie -- and a dash',
  ])('leaves LaTeX as it is: %s', value => {
    expect(escape(value)).toBe(value)
  })

  it.each(['url', 'doi', 'eprint', 'file', 'URL', 'crossref'])(
    'leaves the %s field as it is',
    name => {
      const value = 'a_b&c%d#e\\_f'
      expect(escapeLatexValue(name, value)).toBe(value)
      expect(unescapeLatexValue(name, value)).toBe(value)
    }
  )

  it('removes on reading only what writing puts back', () => {
    expect(unescape('R\\&D 100\\% \\#1 a\\_b')).toBe('R&D 100% #1 a_b')
    expect(unescape('\\$5 and $a \\& b$ \\{x\\}')).toBe(
      '\\$5 and $a \\& b$ \\{x\\}'
    )
  })

  it('round trips a library entry through .bib text', () => {
    const entry = {
      type: 'article',
      key: 'Dang2026',
      fields: [
        {
          name: 'title',
          value: 'R&D: 100% of $x_1$ in {\\LaTeX} & snake_case #2',
        },
        { name: 'journal', value: 'Science & Technology' },
        { name: 'url', value: 'https://a.test/x_y?a=1&b=%20#c' },
        { name: 'doi', value: '10.1000/a_b%c' },
      ],
    }
    const text = toBibtex(entry)
    expect(text).toContain(
      'title = {R\\&D: 100\\% of $x_1$ in {\\LaTeX} \\& snake\\_case \\#2}'
    )
    expect(text).toContain('journal = {Science \\& Technology}')
    expect(text).toContain('url = {https://a.test/x_y?a=1&b=%20#c}')
    expect(text).toContain('doi = {10.1000/a_b%c}')
    expect(parseBibtex(text)).toEqual([entry])
  })

  it('round trips escaped .bib text through the library', () => {
    const text =
      "@article{k,\n  title = {A \\& B, 50\\% {\\'e} \\$3 \\^{}},\n  url = {http://a.test/a\\_b}\n}\n"
    expect(toBibtex(parseBibtex(text)[0])).toBe(text)
  })
})

describe('entries that are keyless or cut off', () => {
  const parse = text => parseBibtex(text, { keepKeyless: true })

  it('reads an entry without a key, with an empty one', () => {
    expect(parse('@article{, title = {T}}\n@book{b, title = {U}}')).toEqual([
      { type: 'article', key: '', fields: [{ name: 'title', value: 'T' }] },
      { type: 'book', key: 'b', fields: [{ name: 'title', value: 'U' }] },
    ])
  })

  it('leaves a keyless entry out unless asked for', () => {
    expect(parseBibtex('@article{, title = {T}}')).toEqual([])
  })

  it.each([
    '@article{k, title = {Foo, year = {2020}}',
    '@article{k, title = "Foo, year = 2020}',
    '@article{k, title = {Foo} year = {2020}}',
    '@article{k, title = {Foo},',
  ])('marks %s as unclosed', text => {
    expect(parse(text)[0]).toMatchObject({ key: 'k', unclosed: true })
  })

  it('closes the braces left open, so the entry can be saved', () => {
    expect(parse('@article{k, title = {A {B')[0].fields).toEqual([
      { name: 'title', value: 'A {B}' },
    ])
  })
})
