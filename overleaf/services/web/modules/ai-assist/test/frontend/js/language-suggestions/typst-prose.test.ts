import { expect } from 'chai'
import { buildUnits } from '../../../../frontend/js/features/ai-assist/language-suggestions/units'
import {
  editsForRewrite,
  sourceChange,
} from '../../../../frontend/js/features/ai-assist/language-suggestions/edits'

const DOC = [
  '#set text(lang: "en")',
  '#let note(body) = text(fill: red)[#body]',
  '// TODO private remark',
  '',
  '= Results of the study <sec-results>',
  '',
  'We has shown in @smith2021 that $x^2$ is *very fast*. /* hidden words */',
  'See `raw code here` for more details.',
  '',
  '```py',
  'secret_code = 1',
  '```',
  '',
  '$ sum_(i=1)^n i $',
  '',
  '#figure(image("plot.png"), caption: [A plot of the run time.]) <fig>',
].join('\n')

const texts = (doc: string) => buildUnits(doc, 'typst').map(u => u.masked.text)

function apply(doc: string, index: number, rewrite: string) {
  const unit = buildUnits(doc, 'typst')[index]
  const changes = editsForRewrite(unit.masked, rewrite)!.map(edit =>
    sourceChange(unit.masked, edit)
  )
  return changes
    .sort((a, b) => b.from - a.from)
    .reduce((out, c) => out.slice(0, c.from) + c.insert + out.slice(c.to), doc)
}

describe('language suggestions: Typst', function () {
  it('reads prose only: no code, math, raw text, comments or labels', function () {
    const all = texts(DOC).join(' | ')
    for (const left of [
      'set text',
      'let note',
      'TODO',
      'private',
      'hidden',
      'raw code',
      'secret_code',
      'sum_',
      'x^2',
      'smith2021',
      'sec-results',
      'plot.png',
      '*',
    ]) {
      expect(all).to.not.include(left)
    }
    expect(all).to.include('We has shown in [[R')
    expect(all).to.include('is very fast.')
    expect(all).to.include('Results of the study')
    expect(all).to.include('A plot of the run time.')
  })

  it('maps every character to its place in the source', function () {
    for (const { masked } of buildUnits(DOC, 'typst')) {
      for (let i = 0; i < masked.text.length; i++) {
        if (masked.kinds[i] !== 'text') continue
        expect(DOC.slice(masked.starts[i], masked.ends[i])).to.equal(
          masked.text[i]
        )
      }
    }
  })

  it('writes a correction at the exact position, without LaTeX escapes', function () {
    const doc = '// note\nWe has a result. It cost 5% more.'
    expect(apply(doc, 0, 'We have a result.')).to.equal(
      '// note\nWe have a result. It cost 5% more.'
    )
    expect(apply(doc, 1, 'It costs 5% more.')).to.equal(
      '// note\nWe has a result. It costs 5% more.'
    )
  })

  it('never adds Typst syntax', function () {
    const unit = buildUnits('We has a result.', 'typst')[0]
    expect(editsForRewrite(unit.masked, 'We #have a result.')).to.deep.equal([])
  })

  it('leaves out what is between // ai-check-off and // ai-check-on', function () {
    const doc =
      '// ai-check-off\nThis is left out here.\n\n// ai-check-on\nThis one is read here.'
    expect(texts(doc)).to.deep.equal(['This one is read here.'])
  })

  it('keeps LaTeX reading as it was', function () {
    expect(
      buildUnits('Some words here % a comment\n')[0].masked.typst
    ).to.equal(undefined)
  })
})
