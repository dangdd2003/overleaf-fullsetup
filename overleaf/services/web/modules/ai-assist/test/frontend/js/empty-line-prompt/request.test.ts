import { expect } from 'chai'
import {
  buildEmptyLineRequest,
  noticeForEmpty,
  shapeLatex,
} from '../../../../frontend/js/features/ai-assist/empty-line-prompt/request'

const DOC = '\\documentclass{article}\n\\usepackage{booktabs}\n\\begin{document}\nIntro.\n\n\\end{document}\n'
const POS = DOC.indexOf('\n\n\\end') + 1

describe('empty-line prompt: request', function () {
  it("is TeXGPT's insert request at the empty line", function () {
    const message = buildEmptyLineRequest({
      doc: DOC,
      pos: POS,
      prompt: 'add a table of symbols',
      source: { docs: { 'main.tex': DOC }, rootPath: 'main.tex', openPath: 'main.tex', complete: true },
    })
    expect(message).to.include('class="article"')
    expect(message).to.include('packages="booktabs"')
    expect(message).to.include('line="empty"')
    expect(message).to.include('Intro.\n<cursor/>\n\\end{document}')
    expect(message).to.match(/<request>\nadd a table of symbols\n<\/request>$/)
  })

  it('shows only LaTeX', function () {
    expect(shapeLatex('<latex>\\section{Symbols}</latex>', true)).to.deep.equal({ text: '\\section{Symbols}' })
    expect(shapeLatex('<answer>Use booktabs.</answer>', true)).to.deep.equal({ text: '' })
    expect(shapeLatex('<cannot>No.</cannot>', true)).to.deep.equal({ text: '' })
  })

  it('names the notice for a reply with no LaTeX', function () {
    expect(noticeForEmpty('<cannot>Not possible here.</cannot>')).to.deep.equal({
      name: 'cannot',
      reason: 'Not possible here.',
    })
    expect(noticeForEmpty('<answer>Use booktabs.</answer>')).to.deep.equal({ name: 'empty' })
    expect(noticeForEmpty('')).to.deep.equal({ name: 'empty' })
  })

  it('writes Typst headings and refuses LaTeX in a .typ file', function () {
    expect(shapeLatex('# Bees\n\n## Hives', true, true)).to.deep.equal({ text: '= Bees\n\n== Hives' })
    expect(shapeLatex('```py\n# a comment\n```', true, true).text).to.include('# a comment')
    const latex = '<typst># Bees\n$P = \\sum_{i=1}^{n} p_i$</typst>'
    expect(shapeLatex(latex, true, true)).to.deep.equal({ text: '', stop: true })
    expect(noticeForEmpty(latex, true)).to.include({ name: 'cannot' })
    expect(shapeLatex('# Bees', true, false)).to.deep.equal({ text: '# Bees' })
  })

  it('refuses LaTeX functions with braces inside Typst math only', function () {
    for (const text of ['$frac{1}{2}$', 'So $x = sqrt{2}$.', '$ hat{x} + vec{v} $', '$a_text{max}$']) {
      expect(shapeLatex(text, true, true), text).to.deep.equal({ text: '', stop: true })
      expect(noticeForEmpty(text, true), text).to.include({ name: 'cannot' })
    }
    for (const text of [
      '$frac(1, 2) + sqrt(x)$',
      '$ {x | x > 0} $',
      '#let text(x) = { x }',
      '#{ let vec = 1 }',
      '$ #text(red)[a] + #{ 1 } $',
      '$x$ then text{ in prose',
      '`$frac{1}{2}$`',
      '```tex\n$frac{1}{2}$\n```',
      '$ "frac{" $',
      '// $frac{1}{2}$',
    ]) {
      expect(shapeLatex(text, true, true), text).to.deep.equal({ text })
    }
    expect(shapeLatex('$frac{1}{2}$', true, false)).to.deep.equal({ text: '$frac{1}{2}$' })
  })

  it('reads a reply as what the text in front of it makes it', function () {
    const refused = { text: '', stop: true }
    const long = `= Title\n\n${'Some $x + y$ and *bold* text.\n\n'.repeat(50)}`
    // Letters of two code units do not shift the reply
    expect(shapeLatex('$ frac{a}{b} $', true, true, `$ ${'𝑥 '.repeat(40)}$\n`)).to.deep.equal(refused)
    expect(shapeLatex('frac{a}{b} $', true, true, `${long}$ x\n\n+ `)).to.deep.equal(refused)
    expect(shapeLatex('\\alpha', true, true, long)).to.deep.equal(refused)
    expect(shapeLatex('# Bees', true, true, long)).to.deep.equal({ text: '= Bees' })
    // Blank lines inside a raw block do not end it
    const raw = `${long}\`\`\`tex\nline\n\n`
    for (const text of ['# Bees', '\\alpha', '$frac{a}{b}$']) {
      expect(shapeLatex(text, true, true, raw), text).to.deep.equal({ text })
    }
  })
})
