import { describe, it } from 'vitest'
import { expect } from 'chai'
import * as server from '../../../app/src/AiAssistProjectIndex.mjs'
import * as browserIndex from '../../../frontend/js/features/ai-assist/agent/context/project-index.ts'
import { scanTypst } from '../../../shared/typst-scan.mjs'

/** The browser's index; only the browser counts tables and figures. */
const browserJson = input =>
  JSON.stringify(browserIndex.buildProjectIndex(input), (key, value) =>
    key === 'visuals' ? undefined : value
  )

const BIB = [
  '@book{smith2020,',
  '}',
  '@book{doe2021,',
  '}',
  '@book{roe2022,',
  '}',
  '@book{unused1999,',
  '}',
].join('\n')

const MAIN = [
  '#import "lib/style.typ": *',
  '#import "@preview/cetz:0.2.0"',
  '#let project(title) = [#title]',
  '= Intro <intro>',
  'As @smith2020[p. 4] and #cite(<doe2021>) show, see @intro.',
  'Also #cite(label("roe2022")) and #ref(<method>).',
  '#include "chapters/method.typ"',
  '#bibliography("refs.bib")',
].join('\n')

const METHOD = [
  '== Method <method> // = not a heading',
  'Back to @intro. Missing @nothing.',
].join('\n')

const DOCS = {
  'main.typ': MAIN,
  'chapters/method.typ': METHOD,
  'lib/style.typ': '#let accent = blue',
  'refs.bib': BIB,
}

function index(docs) {
  return server.buildProjectIndex({ docs, rootPath: Object.keys(docs)[0] })
}

function cited(docs) {
  return [
    ...new Set(index(docs).references.citations.map(use => use.key)),
  ].sort()
}

function typ(source, bib = BIB) {
  return { 'main.typ': source, 'refs.bib': bib }
}

describe('AiAssistProjectIndex on Typst', function () {
  it('reads a code block as code', function () {
    const { outline, references } = index({
      ...typ(
        '#{\n  cite(<doe2021>)\n  include "b.typ"\n}\n#bibliography("refs.bib")'
      ),
      'b.typ': '',
    })
    expect(outline.includes.map(i => i.to)).to.deep.equal(['b.typ'])
    expect(references.labels).to.deep.equal([])
    expect(references.citations.map(c => c.key)).to.deep.equal(['doe2021'])
  })

  it('reads files with the extension in upper case', function () {
    const { outline } = index({ 'MAIN.TYP': '= Intro' })
    expect(outline.sections.map(s => s.title)).to.deep.equal(['Intro'])
  })

  it('reads headings, includes, labels, references and citations', function () {
    const { outline, references } = index(DOCS)
    expect(
      outline.sections.map(s => [s.path, s.line, s.level, s.title])
    ).to.deep.equal([
      ['main.typ', 4, 1, 'Intro'],
      ['chapters/method.typ', 1, 2, 'Method'],
    ])
    expect(outline.includes.map(i => [i.to, i.resolved])).to.deep.equal([
      ['lib/style.typ', true],
      ['chapters/method.typ', true],
    ])
    expect(references.labels.map(l => l.key)).to.deep.equal(['intro', 'method'])
    expect(references.citations.map(c => c.key).sort()).to.deep.equal([
      'doe2021',
      'roe2022',
      'smith2020',
    ])
    expect(references.citations.every(c => c.resolved)).to.equal(true)
    expect(
      references.refs.filter(r => !r.resolved).map(r => r.key)
    ).to.deep.equal(['nothing'])
    expect(references.bibFiles).to.deep.equal(['refs.bib'])
  })

  it('builds the same index in the browser', function () {
    const input = { docs: DOCS, rootPath: 'main.typ' }
    expect(JSON.stringify(server.buildProjectIndex(input))).to.equal(
      browserJson(input)
    )
  })

  it('ignores comments, raw text, strings, escapes and addresses', function () {
    const { outline, references } = index(
      typ(
        [
          '// = A @smith2020 <a>',
          '/* @doe2021 /* nested */ <b>',
          '= no */',
          '`@roe2022 <c>` and ```',
          '= no @unused1999 <d>',
          '```',
          '#let s = "@smith2020 <e>"',
          'Mail a@b.com or \\@doe2021, see https://x.org/@roe2022',
        ].join('\n')
      )
    )
    expect(outline.sections).to.deep.equal([])
    expect(references.labels).to.deep.equal([])
    expect(references.refs).to.deep.equal([])
    expect(references.citations).to.deep.equal([])
  })

  it('counts citations inside code and content blocks', function () {
    const source = [
      '#figure(caption: [By @smith2020])[x] <fig>',
      '#if true [a] else [b] @doe2021',
      '#let keys = (<roe2022>,)',
      '#footnote[#cite(<unused1999>, form: "prose")]',
    ].join('\n')
    expect(cited(typ(source))).to.deep.equal([
      'doe2021',
      'roe2022',
      'smith2020',
      'unused1999',
    ])
    expect(index(typ(source)).references.labels.map(l => l.key)).to.deep.equal([
      'fig',
    ])
  })

  it('reads a parenthesis after "#name " as prose', function () {
    const { references } = index(typ('#today (the 5" one, @gone)'))
    expect(references.refs.map(r => r.key)).to.deep.equal(['gone'])
  })

  it('counts a key that code passes as a plain string', function () {
    for (const [source, keys] of [
      ['#citet("smith2020")', ['smith2020']],
      ['#cites("smith2020", "doe2021")', ['doe2021', 'smith2020']],
      ['#citet("smith2020,doe2021")', ['doe2021', 'smith2020']],
      ['#let k = "smith2020 roe2022"', ['roe2022', 'smith2020']],
      ['#citet("nobody, intro") <intro>', []],
      ['// #citet("smith2020")\n`#citet("doe2021")` "roe2022"', []],
    ]) {
      const docs = typ(source)
      const { references } = index(docs)
      expect(cited(docs), source).to.deep.equal(keys)
      expect(references.citations.length, source).to.equal(keys.length)
      expect(references.refs, source).to.deep.equal([])
      const input = { docs, rootPath: 'main.typ' }
      expect(browserJson(input)).to.equal(
        JSON.stringify(server.buildProjectIndex(input))
      )
    }
  })

  it('counts every entry as cited when in doubt', function () {
    const all = ['doe2021', 'roe2022', 'smith2020', 'unused1999']
    for (const source of [
      '#bibliography("refs.bib", full: true)',
      '#set bibliography(full: true)\n#bibliography("refs.bib")',
      '#bibliography(\n  "refs.bib",\n  full: draft,\n)',
      '#for k in keys { cite(label(k)) }',
      '#let c(k) = cite(k)',
      '#keys.map(cite)',
      '#eval("@smith" + "2020", mode: "markup")',
      'an unclosed ` raw block',
    ]) {
      expect(cited(typ(source)), source).to.deep.equal(all)
    }
    expect(cited(typ('#bibliography("refs.bib", full: false)'))).to.deep.equal(
      []
    )
    expect(cited(typ('#set cite(style: "apa")'))).to.deep.equal([])
    expect(cited(typ('x'.repeat(server.MAX_INDEXED_BYTES + 1)))).to.deep.equal(
      all
    )
  })

  it('reads several bibliography files, from the folder of the file', function () {
    const { references } = index({
      'paper/main.typ':
        '#bibliography(("a.bib", "/b.yml"))\n@smith2020 @haya @gone',
      'paper/a.bib': BIB,
      'b.yml': 'haya:\n  type: book\n  title: T\n',
    })
    expect(references.bibFiles).to.deep.equal(['paper/a.bib', 'b.yml'])
    expect(references.citations.map(c => c.key)).to.deep.equal([
      'smith2020',
      'haya',
    ])
    expect(references.refs.map(r => [r.key, r.resolved])).to.deep.equal([
      ['gone', false],
    ])
  })

  it('does not call a key undefined when it cannot read the bibliography', function () {
    const { references } = index({ 'main.typ': '@x\n#bibliography("no.yml")' })
    expect(references.refs).to.deep.equal([])
  })

  it('counts citations from both languages of a mixed project', function () {
    expect(
      cited({
        'main.tex': '\\cite{smith2020}',
        'other.typ': '@doe2021',
        'refs.bib': BIB,
      })
    ).to.deep.equal(['doe2021', 'smith2020'])
  })

  it('stays fast on 1 MB of hostile input', function () {
    const size = 1024 * 1024
    for (const unit of [
      '@',
      '@.',
      '@a.',
      '<',
      '<a',
      '#',
      '#a.',
      '#a(',
      '#(',
      '[',
      '#[',
      '(',
      '"',
      '`',
      '/*',
      '$',
      '=',
      '= <a> ',
      '= < ',
      '\\',
      'http://',
      '#f("a,',
      '#f(" , ',
      '#cite( ',
      'a.with(',
      '#cite(label("\\',
      '#bibliography(full ',
      '.',
      ' ',
      '\n',
    ]) {
      const text = unit.repeat(Math.ceil(size / unit.length)).slice(0, size)
      for (const source of [text, `#f(${text}`, `= ${text}`]) {
        const start = performance.now()
        scanTypst(source)
        expect(performance.now() - start, JSON.stringify(unit)).to.be.below(
          2000
        )
      }
    }
  }, 60000)
})
