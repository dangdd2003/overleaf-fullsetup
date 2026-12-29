import { expect } from 'chai'
import { parseTypstOutline } from '../../../../src/parsers/outlineParsers.js'

describe('parseTypstOutline', function () {
  it('finishes quickly on thousands of paths on one line', function () {
    this.timeout(60_000)
    const started = Date.now()
    parseTypstOutline('#import "a" '.repeat(100_000))
    expect(Date.now() - started).to.be.below(2000)
  })

  it('lists includes and leaves imports out', function () {
    const { includes } = parseTypstOutline(
      '#import "lib.typ": *\n#include "a.typ"\n= Title\n#include "b.typ"'
    )
    expect(includes).to.deep.equal([
      { command: 'include', path: 'a.typ', line: 2 },
      { command: 'include', path: 'b.typ', line: 4 },
    ])
  })
})
