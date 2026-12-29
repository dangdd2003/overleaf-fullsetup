import { describe, it } from 'vitest'
import { expect } from 'chai'
import * as server from '../../../app/src/AiAssistProjectIndex.mjs'
import * as browserIndex from '../../../frontend/js/features/ai-assist/agent/context/project-index.ts'
import { proseInChunk, scanMarkdown } from '../../../shared/markdown-scan.mjs'

/** The browser's index; only the browser counts tables and figures. */
const browserJson = input =>
  JSON.stringify(browserIndex.buildProjectIndex(input), (key, value) =>
    key === 'visuals' ? undefined : value
  )

const BIB = ['smith', 'doe', 'roe', 'code', 'unused']
  .map(key => `@book{${key},\n}`)
  .join('\n')

/** Builds on both sides, checks they agree, and returns the server's. */
function index(docs, rootPath = Object.keys(docs)[0]) {
  const input = { docs, rootPath }
  const built = server.buildProjectIndex(input)
  expect(JSON.stringify(built)).to.equal(browserJson(input))
  return built
}

const cited = built =>
  [...new Set(built.references.citations.map(use => use.key))].sort()
const titles = built => built.outline.sections.map(s => s.title)

const RMD = [
  '---',
  'title: "A study"',
  'bibliography: [refs.bib]',
  '---',
  '# Intro {#sec-intro}',
  'As [@smith; -@doe, p. 3] and @{roe}. See @sec-intro and \\@ref(fig:plot).',
  'Mail me@example.org, `@ghost` <!-- @hidden -->',
  '```',
  '# not a heading @nothing',
  '```',
  '```{r plot, echo=FALSE}',
  'x <- "code"',
  '```',
  '```{r child="child.Rmd"}',
  '```',
  'Method',
  '------',
].join('\n')

describe('AiAssistProjectIndex on Markdown', function () {
  it('reads an R Markdown document', function () {
    const built = index({
      'main.Rmd': RMD,
      'child.Rmd': '## Child',
      'refs.bib': BIB,
    })
    expect(titles(built)).to.deep.equal(['Intro', 'Method', 'Child'])
    expect(built.outline.hasTitle).to.equal(true)
    expect(built.outline.includes).to.deep.include({
      from: 'main.Rmd',
      to: 'child.Rmd',
      line: 14,
      resolved: true,
    })
    expect(cited(built)).to.deep.equal(['code', 'doe', 'roe', 'smith'])
    expect(built.references.refs.map(r => [r.key, r.resolved])).to.deep.equal([
      ['sec-intro', true],
      ['fig:plot', true],
    ])
    expect(built.references.bibFiles).to.deep.equal(['refs.bib'])
  })

  it('keeps a README out of a LaTeX project', function () {
    const built = index({
      'main.tex': '\\documentclass{article}\n\\section{Real}\\cite{smith}',
      'README.md': '# Readme\nThanks @someone. \\cite{doe}\n`\\ref{x}`',
      'refs.bib': BIB,
    })
    expect(titles(built)).to.deep.equal(['Real'])
    expect(cited(built)).to.deep.equal(['doe', 'smith'])
    expect(built.references.refs).to.deep.equal([])
  })

  it('lists Markdown headings after the LaTeX ones', function () {
    const built = index(
      {
        'a.qmd': '# Quarto',
        'main.tex': '\\section{Tex}',
        'b.typ': '#import "@preview/cetz:0.2.0"\n= Typ',
      },
      'main.tex'
    )
    expect(titles(built)).to.deep.equal(['Tex', 'Typ', 'Quarto'])
    expect(built.packages).to.deep.equal([
      { name: 'cetz', version: '0.2.0', line: 1, path: 'b.typ' },
    ])
  })

  it('counts every entry as cited when in doubt', function () {
    for (const text of [
      '---\nnocite: |\n  @*\n---\n',
      '```\nnever closed',
      '---\ntitle: never closed',
    ]) {
      expect(cited(index({ 'a.md': text, 'refs.bib': BIB }))).to.have.length(5)
    }
  })

  it('titles a Typst document', function () {
    for (const [text, expected] of [
      ['#set document(title: "T")', true],
      ['#show: conf.with(\n  title: [T],\n)', true],
      ['#figure(title: "T")', false],
    ]) {
      expect(index({ 'a.typ': text }).outline.hasTitle).to.equal(expected)
    }
  })

  it('reads classes, styles and knitr sources as LaTeX', function () {
    const built = index({
      'main.Rnw': [
        '\\documentclass{mine}',
        '\\input{part}',
        '<<a>>=',
        'x <- "\\\\section{R} \\\\usepackage{no}"; cite("roe")',
        '@',
        '\\section{Text}',
      ].join('\n'),
      'mine.cls':
        '\\LoadClass{book}\n\\RequirePackage{xcolor}\n\\newcommand\\h[1]{\\section{#1}}',
      'part.ltx': '\\section{Part}\\begin{figure}',
      'refs.bib': BIB,
    })
    expect(built.outline.documentClass).to.equal('mine')
    expect(titles(built)).to.deep.equal(['Text', 'Part'])
    expect(built.outline.includes[0].to).to.equal('part.ltx')
    expect(built.packages.map(p => p.name)).to.deep.equal(['book', 'xcolor'])
    expect(cited(built)).to.deep.equal(['roe'])
  })

  it('takes no structure from what a class or a style defines', function () {
    const built = index({
      'main.tex': '\\section{Text}',
      'conf.cls': [
        '\\newenvironment{thebibliography}{\\section*{\\refname}}{}',
        '\\input{size10.clo}',
        '\\def\\a{\\begin{abstract}}',
      ].join('\n'),
    })
    expect(titles(built)).to.deep.equal(['Text'])
    expect(built.outline.includes).to.deep.equal([])
    expect(built.files.flatMap(file => file.environments)).to.deep.equal([])
  })

  it('stays linear on hostile text', function () {
    const size = 100 * 1024
    const started = Date.now()
    for (const unit of [
      '[@',
      '`',
      '#',
      '@{',
      '{',
      '<!--',
      '` ``',
      'cite[',
      'cite',
      '```{r ',
      '---\n',
      'child=c(',
      '# a   ',
      '{{< include ',
      '\\',
    ]) {
      const text = unit.repeat(size / unit.length)
      scanMarkdown(text)
      scanMarkdown('```{r}\n' + text)
      scanMarkdown('```{r ' + text + '}')
    }
    expect(Date.now() - started).to.be.below(1500)
  })
})

describe('a bibliography the index cannot read as BibTeX', function () {
  const doc = name => `---\nbibliography: ${name}\n---\nSee [@smith] and [@doe].`
  const missing = built =>
    built.references.citations.filter(use => !use.resolved).map(use => use.key)

  for (const [name, content] of [
    ['refs.json', '[{"id": "smith", "type": "book"}, {"id":"doe"}]'],
    ['refs.yaml', 'references:\n- id: smith\n  type: book\n- type: book\n  id: "doe"\n'],
    ['refs.yml', "- id: 'smith'\n- id: doe\n"],
  ]) {
    it(`reads the ids of ${name}`, function () {
      const built = index({ 'a.md': doc(name), [name]: content })
      expect(cited(built)).to.deep.equal(['doe', 'smith'])
      expect(missing(built)).to.deep.equal([])
      expect(built.references.bibKeys.map(e => e.key)).to.have.members([
        'smith',
        'doe',
      ])
    })
  }

  for (const [why, docs] of [
    ['a CSL file that is not a document', { 'a.md': doc('refs.json') }],
    ['another format', { 'a.md': doc('refs.ris'), 'refs.ris': 'TY  - BOOK' }],
    [
      'a CSL file that is too large',
      { 'a.md': doc('refs.json'), 'refs.json': ' '.repeat(513 * 1024) },
    ],
    [
      'a Quarto project setting',
      { 'a.qmd': 'See @smith.', '_quarto.yml': 'bibliography: refs.json\n' },
    ],
  ]) {
    it(`claims nothing is missing with ${why}`, function () {
      expect(missing(index(docs))).to.deep.equal([])
    })
  }

  it('reads entries written in the front matter', function () {
    const built = index({
      'a.md': '---\nreferences:\n- id: smith\n  type: book\n---\n[@smith]',
    })
    expect(missing(built)).to.deep.equal([])
    expect(built.references.bibKeys.map(e => e.key)).to.deep.equal(['smith'])
  })

  it('still reports a key that no .bib file has', function () {
    const built = index({ 'a.md': doc('refs.bib'), 'refs.bib': BIB })
    expect(missing(index({ 'a.md': '[@nobody]', 'refs.bib': BIB }))).to.deep.equal(
      ['nobody']
    )
    expect(missing(built)).to.deep.equal([])
  })
})

describe('an entry the document cites is never uncited', function () {
  const uncited = built =>
    built.references.bibKeys
      .map(e => e.key)
      .filter(key => !cited(built).includes(key))

  for (const [name, text] of [
    ['a.md', 'x _@smith_ y'],
    ['main.tex', '\\cite{doe,\n smith}'],
    ['main.tex', '\\cite{doe,% why\n smith}'],
    ['main.tex', '\\cite\n{smith}'],
    ['main.tex', '\\citeA{smith} \\Citep{doe}'],
    ['main.tex', '\\cites{doe}{smith}'],
    ['main.tex', '\\volcite{2}{smith}'],
    ['main.tex', '\\citenum{smith}'],
    ['main.tex', '\\parencite*[see \\S[2]]{smith}'],
    ['main.tex', '\\nocite{*}'],
    ['main.Rnw', '\\Sexpr{citet("smith")}'],
  ]) {
    it(`${name}: ${JSON.stringify(text)}`, function () {
      const built = index({ [name]: text, 'refs.bib': '@book{smith,\n}' })
      expect(uncited(built)).to.deep.equal([])
    })
  }

  it('does not count a comment or a plain word', function () {
    const built = index({
      'main.tex': '% \\citeA{smith}\nsmith {smith} \\cite{doe}',
      'refs.bib': '@book{smith,\n}',
    })
    expect(uncited(built)).to.deep.equal(['smith'])
  })

  it('counts many \\nocite{*} once', function () {
    const built = index({
      'a.sty': '\\nocite{*}\n'.repeat(500),
      'refs.bib': '@book{smith,\n}\n@book{jones,\n}',
    })
    expect(uncited(built)).to.deep.equal([])
    expect(
      built.references.citations.filter(({ key }) => key === 'smith')
    ).to.have.length(1)
  })

  it('stays linear on unclosed arguments', function () {
    const started = Date.now()
    index({ 'main.tex': '\\citeA['.repeat(70000), 'refs.bib': '@book{smith,\n}' })
    index({ 'main.tex': '\\citeA{'.repeat(70000), 'refs.bib': '@book{smith,\n}' })
    expect(Date.now() - started).to.be.lessThan(3000)
  })
})

describe('proseInChunk', () => {
  it('finds a heading only as the last text of a chunk', () => {
    const before = '```{r}\nx <- 1\n```\n'
    expect(proseInChunk(before, '```{r}\nx <- 1\n\n## Results\n\n```\n')).to.deep.equal({
      close: 3,
    })
    expect(proseInChunk(before, '```{r}\n\n## Results\nx <- 1\n```\n')).to.equal(null)
  })

  it('stays fast on long runs of backticks and headings', () => {
    const start = performance.now()
    proseInChunk('', `${'`'.repeat(100_000)}\r`)
    proseInChunk('', `\`\`\`{r}\n${'\n## Title a'.repeat(40_000)}\nx\n\`\`\`\n`)
    expect(performance.now() - start).to.be.below(2000)
  })
})
