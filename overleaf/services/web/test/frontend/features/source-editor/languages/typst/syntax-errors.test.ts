import { expect } from 'chai'
import { findSyntaxErrors } from '@/features/source-editor/languages/typst/linter/parser'

const errorsOf = (text: string) =>
  findSyntaxErrors(text).map(({ from, to, message }) => [from, to, message])

describe('Typst syntax errors', function () {
  const invalid: [string, ...[number, number, string][]][] = [
    ['#let x = \nfoo', [8, 8, 'expected expression']],
    ['#set text(', [9, 10, 'unclosed delimiter']],
    ['$ x + \n\nmore', [0, 1, 'unclosed delimiter']],
    ['*bold\n\nnext', [0, 1, 'unclosed delimiter']],
    ['```py\na\nb', [0, 9, 'unclosed raw text']],
    ['= T <a', [4, 6, 'unclosed label']],
    ['#if x', [5, 5, 'expected block']],
    ['#for x in', [9, 9, 'expected expression']],
    [
      '#text("abc\nfoo',
      [5, 6, 'unclosed delimiter'],
      [6, 14, 'unclosed string'],
    ],
    // further errors are still found
    [
      '#let a = \n#let b = ',
      [8, 8, 'expected expression'],
      [18, 18, 'expected expression'],
    ],
  ]
  for (const [text, ...errors] of invalid) {
    it(`finds what is wrong in ${JSON.stringify(text)}`, function () {
      expect(errorsOf(text)).to.deep.equal(errors)
    })
  }

  const valid = [
    '',
    '= Title <a>\nSee @a, *bold* and _italic_ -- "quoted" \\#1.',
    '#set page(paper: "a4", margin: (x: 1cm))\n#show heading: it => [#it.body]',
    '$ sum_(i=1)^n x_i/2 != vec(1, 2) "text" $',
    '#let f(x, ..rest, y: 1) = { let z = x; z + y }\n#f(1, y: 2)[a][b]',
    '#import "a.typ": b as c, d\n#include "e.typ"',
    '#if a [b] else if c { d } else [e]',
    '// #let x =\n/* ( */ `$ (` ```\n#(\n```',
    '#table(columns: 2, [a], [b],)',
    'https://example.com/a_(b)#c',
  ]
  for (const text of valid) {
    it(`accepts ${JSON.stringify(text)}`, function () {
      expect(errorsOf(text)).to.deep.equal([])
    })
  }

  // An error in some versions only can be right for the version of the project
  it('does not report what an older version accepts', function () {
    expect(errorsOf('a ] b')).to.deep.equal([])
  })

  it('gives the hint of Typst', function () {
    const [error] = findSyntaxErrors('#let if = 1')
    expect(error.hints).to.deep.equal([
      'keyword `if` is not allowed as an identifier; try `if_` instead',
    ])
  })

  it('reads deep and long input in a short time', function () {
    this.timeout(20000)
    for (const text of [
      '#('.repeat(50000),
      '#['.repeat(50000),
      `$${'('.repeat(100000)}`,
      `#${'a.'.repeat(50000)}`,
      `#${'-'.repeat(100000)}1`,
      '#let ('.repeat(20000),
      '*_'.repeat(50000),
    ]) {
      const start = performance.now()
      findSyntaxErrors(text)
      expect(performance.now() - start, text.slice(0, 10)).to.be.below(5000)
    }
  })
})
