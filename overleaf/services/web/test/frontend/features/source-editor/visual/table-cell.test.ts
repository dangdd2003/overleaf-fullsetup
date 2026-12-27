import { expect } from 'chai'
import { parser } from '@/features/source-editor/lezer-latex/latex.mjs'
import { escapeCellInput } from '@/features/source-editor/components/table-generator/utils'
import { typesetNodeIntoElement } from '@/features/source-editor/extensions/visual/utils/typeset-content'

const typeset = (source: string) => {
  const element = document.createElement('div')
  typesetNodeIntoElement(
    parser.parse(source).topNode,
    element,
    source.substring.bind(source)
  )
  return element
}

describe('table cell typesetting', function () {
  it('shows escaped characters unescaped', function () {
    const element = typeset('R\\&D 5\\% \\$5 a\\_b \\#1 \\{x\\}')
    expect(element.textContent).to.equal('R&D 5% $5 a_b #1 {x}')
  })

  it('unescapes inside text formatting', function () {
    expect(typeset('\\textbf{R\\&D}').innerHTML).to.equal('<b>R&amp;D</b>')
  })

  it('keeps math source for MathJax', function () {
    expect(typeset('$a \\& \\$ b$').textContent).to.equal('$a \\& \\$ b$')
  })

  it('keeps an escaped dollar sign away from MathJax', function () {
    const ignored = typeset('\\$5 and \\$6').querySelectorAll('.mathjax_ignore')
    expect(ignored).to.have.length(2)
  })

  it('round trips cell input to escaped source and back', function () {
    const source = escapeCellInput('R&D 5% \\$ \\_ \\#')
    expect(source).to.equal('R\\&D 5\\% \\$ \\_ \\#')
    expect(escapeCellInput(source)).to.equal(source)
    expect(typeset(source).textContent).to.equal('R&D 5% $ _ #')
  })
})
