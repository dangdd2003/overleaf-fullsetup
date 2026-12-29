import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CITE_COMMANDS,
  LABEL_COMMANDS,
  mask,
  occurrencesOf,
  REF_COMMANDS,
  scan,
} from '../../../shared/latex-scanner.mjs'

const names = list => list.map(item => item.name)
const tex = text => scan(text, '/main.tex')

function atItsOffset(text, list) {
  for (const { name, start, end } of list) {
    expect(text.slice(start, end)).to.equal(name)
  }
}

describe('LatexScanner', () => {
  it('knows every command name that the editor knows', () => {
    const source = fs.readFileSync(
      new URL(
        '../../../../../frontend/js/features/source-editor/lezer-latex/tokens.mjs',
        import.meta.url
      ),
      'utf8'
    )
    const set = name =>
      [
        ...source
          .match(new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]`))[1]
          .matchAll(/'\\\\([a-zA-Z]+)'/g),
      ].map(match => match[1])
    const missing = (list, known) => list.filter(name => !known.has(name))
    expect(set('refCommands').length).to.be.greaterThan(20)
    const refs = [...set('refCommands'), ...set('refStarrableCommands')]
    expect(missing(refs, REF_COMMANDS)).to.deep.equal([])
    const cites = [...set('citeCommands'), ...set('citeStarredCommands')]
    expect(missing(cites, CITE_COMMANDS)).to.deep.equal([])
    expect(missing(set('labelCommands'), LABEL_COMMANDS)).to.deep.equal([])
  })

  it('masks comments and verbatim text without moving anything', () => {
    const text = [
      'a \\% \\ref{a} % \\ref{no1}',
      '\\verb|\\ref{no2}| \\verb*+\\ref{no3}+',
      '\\begin{verbatim}',
      '\\ref{no4}',
      '\\end{verbatim}',
      '\\begin{lstlisting}[label=lst:one]',
      '\\ref{no5}',
      '\\end{lstlisting}',
      '\\begin{minted}{python}',
      '\\ref{no6}',
      '\\end{minted}',
      '\\begin{comment}\\ref{no7}\\end{comment}',
      '\\url{http://x.org/a%20b} \\ref{b}',
      '\\\\ref{no8}',
    ].join('\n')
    expect(mask(text)).to.have.length(text.length)
    expect(mask(text).split('\n')).to.have.length(text.split('\n').length)
    const result = tex(text)
    expect(names(result.labelUses)).to.deep.equal(['a', 'b'])
    expect(names(result.labelDefs)).to.deep.equal(['lst:one'])
    atItsOffset(text, result.labelDefs)
  })

  it('finds labels, also in optional arguments', () => {
    const text = [
      '\\label{ sec:a } \\label[thm]{b} \\zlabel{c}',
      '\\begin{frame}<1->[fragile,label={d e}]',
      '\\lstinputlisting[label = f, caption={x}]{f.py}',
      '\\label{sec:#1} \\begin{enumerate}[label=\\alph*]',
    ].join('\n')
    const { labelDefs } = tex(text)
    expect(names(labelDefs)).to.deep.equal(['sec:a', 'b', 'c', 'd e', 'f'])
    atItsOffset(text, labelDefs)
  })

  it('finds references: lists, ranges, options and several lines', () => {
    const text = [
      '\\cref{a,b,',
      '  c} \\ref*{d} \\zcref[S]{e, f}',
      '\\crefrange{g}{h} \\hyperref[i]{text} \\vpageref[x][y]{j}',
      '\\eqref % why',
      '{k}',
    ].join('\n')
    const { labelUses } = tex(text)
    expect(names(labelUses)).to.deep.equal('abcdefghijk'.split(''))
    atItsOffset(text, labelUses)
  })

  it('finds citations with options and several key groups', () => {
    const text = [
      '\\cite[see][p.~3]{a, b} \\citep*{c} \\nocite{*} \\nocite{d}',
      '\\cites(pre)(post)[1]{e}[2]{f}{g} and {no}',
      '\\citeA<see>{h} \\parencite',
      '  [chap. {1}]{i}',
      '\\cite{j,',
      '% no',
      'k}',
    ].join('\n')
    const { citeUses } = tex(text)
    expect(names(citeUses)).to.deep.equal('abcdefghijk'.split(''))
    atItsOffset(text, citeUses)
  })

  it('finds bib keys and cross references in bib files', () => {
    const text = [
      '@string{x = "y"}',
      '@preamble{"\\newcommand{\\a}{}"}',
      '@Comment{ @book{no, } }',
      '@article{Knuth:84,',
      '  crossref = {proc}, url = {http://a/%7e}}',
      '@book ( other-key ,',
      '  title = {T})',
    ].join('\n')
    const result = scan(text, 'refs.bib')
    expect(names(result.bibKeys)).to.deep.equal(['Knuth:84', 'other-key'])
    expect(names(result.citeUses)).to.deep.equal(['proc'])
    atItsOffset(text, result.bibKeys)
  })

  it('finds bib entries in filecontents, and bibitems', () => {
    const text = [
      '\\begin{filecontents*}{r.bib}',
      '@misc{inline, title={50%}}',
      '\\end{filecontents*}',
      '\\bibitem[K]{item} Text',
    ].join('\n')
    const result = tex(text)
    expect(names(result.bibKeys)).to.deep.equal(['inline'])
    expect(names(result.bibItems)).to.deep.equal(['item'])
    atItsOffset(text, result.bibKeys)
  })

  it('finds macro definitions', () => {
    const text = [
      '\\newcommand{\\a}[1]{x#1} \\renewcommand*\\b{}',
      '\\providecommand {\\c}{} \\DeclareMathOperator*{\\d}{d}',
      '\\NewDocumentCommand{\\e}{m}{#1} \\def\\f#1{#1} \\let\\g=\\f',
      '\\DeclareRobustCommand{\\h}{h}',
    ].join('\n')
    const { macroDefs } = tex(text)
    expect(names(macroDefs)).to.deep.equal(
      'abcdefgh'.split('').map(name => `\\${name}`)
    )
    expect(
      macroDefs.map(def => text.slice(def.defStart, def.defEnd))
    ).to.include.members([
      '\\newcommand{\\a}[1]{x#1}',
      '\\def\\f#1{#1}',
      '\\let\\g=\\f',
    ])
    // \c is LaTeX's own cedilla, which \providecommand leaves alone
    expect(names(macroDefs.filter(def => def.renews))).to.deep.equal([
      '\\b',
      '\\c',
    ])
  })

  it('reads the volume citations and commands of biblatex', () => {
    const text = [
      '\\footcites{a}{b} \\footcitetexts{c} \\citefield{d}{title}',
      '\\volcite{2}{e} \\ftvolcite[see]{3}[p. 1]{f} \\volcites{1}{g}{2}{h}',
    ].join('\n')
    const { citeUses } = tex(text)
    expect(names(citeUses)).to.deep.equal('abcdefgh'.split(''))
    atItsOffset(text, citeUses)
  })

  it.each(['tikz', 'inc', 'latex', 'clo', 'lbx'])('reads .%s files', type => {
    const { labelDefs, citeUses } = scan('\\label{a}\\cite{b}', `/x.${type}`)
    expect(names([...labelDefs, ...citeUses])).to.deep.equal(['a', 'b'])
  })

  it('leaves out \\iffalse text, up to its own \\fi or \\else', () => {
    const text = [
      '\\iffalse \\label{no} \\ifx\\a\\b \\fi \\label{no2} \\fi \\label{a}',
      '\\iffalse \\label{no3} \\else \\label{b} \\fi',
      '\\iffalse % \\fi',
      '\\label{no4} \\fi',
      '\\iffalse \\label{open}',
    ].join('\n')
    expect(names(tex(text).labelDefs)).to.deep.equal(['a', 'b', 'open'])
  })

  it('takes the ids of a bib entry as its names', () => {
    const text = '@book{a, ids={b, c}}\n@book{d, ids = {e}}'
    const { bibKeys } = scan(text, 'r.bib')
    expect(names(bibKeys).sort()).to.deep.equal(['a', 'b', 'c', 'd', 'e'])
    expect(bibKeys.find(key => key.name === 'e').entryStart).to.equal(
      text.indexOf('@book{d')
    )
    atItsOffset(text, bibKeys)
  })

  describe('macros that pass names on', () => {
    const passed = (definition, call) => {
      const wrappers = new Map(tex(definition).wrappers)
      const result = scan(call, '/b.tex', { wrappers })
      return [...result.labelDefs, ...result.labelUses, ...result.citeUses].map(
        ({ name, start, end }) => [name, call.slice(start, end)]
      )
    }

    it.each([
      ['\\newcommand{\\f}[1]{Fig.~\\ref{#1}}', '\\f{a} \\f*{b}', 'a b'],
      ['\\newcommand\\f[1]{\\cref{#1}}', '\\f{a, b}', 'a b'],
      ['\\newcommand{\\f}[2][x]{\\cite[#1]{#2}}', '\\f{a} \\f[p]{b}', 'a b'],
      ['\\def\\f#1#2{\\ref{#2}}', '\\f{no}{a}', 'a'],
      ['\\NewDocumentCommand{\\f}{s O{x} m}{\\ref{#3}}', '\\f*[y]{a}', 'a'],
      ['\\newcommand{\\f}[1]{\\label{#1}}', '\\f{a}', 'a'],
      [
        '\\newenvironment{eq}[1]{\\begin{equation}\\label{#1}}{\\end{equation}}',
        '\\begin{eq}{a}',
        'a',
      ],
    ])('follows %s', (definition, call, expected) => {
      expect(passed(definition, call).map(([name]) => name)).to.deep.equal(
        expected.split(' ')
      )
    })

    it('completes a name that the macro builds', () => {
      const definition = '\\newcommand{\\fref}[1]{\\ref{fig:#1}}'
      // \fref is also a command of a package
      expect(passed(definition, '\\fref{a}')).to.deep.equal([['fig:a', 'a']])
    })

    it('adds its part to the ends of a list only, as LaTeX does', () => {
      const definition = '\\newcommand{\\f}[1]{\\cref{fig:#1}}'
      expect(passed(definition, '\\f{a, fig:b}')).to.deep.equal([
        ['fig:a', 'a'],
        ['fig:b', 'fig:b'],
      ])
    })

    it('follows a label at the end of an environment', () => {
      const definition =
        '\\NewDocumentEnvironment{fg}{m}{\\begin{figure}}{\\label{#1}\\end{figure}}'
      expect(passed(definition, '\\begin{fg}{a}')).to.deep.equal([['a', 'a']])
    })

    it('takes nothing from the definition itself, or a missing argument', () => {
      const definition = '\\newcommand{\\f}[1]{\\ref{#1}}'
      expect(passed(definition, `${definition} \\f`)).to.deep.equal([])
    })

    it('ignores macros without names', () => {
      const { wrappers } = tex(
        '\\newcommand{\\b}[1]{\\textbf{#1}} \\newcommand{\\c}{\\ref{a}}'
      )
      expect(wrappers).to.deep.equal([])
    })
  })

  it('knows a label from the way that items look', () => {
    const text = [
      '\\begin{enumerate}[label=(a)]\\end{enumerate}',
      '\\begin{itemize}[label=x]\\end{itemize}',
      '\\begin{minted}[label=code]{c}\n\\end{minted}',
      '\\begin{Verbatim}[label=text]\n\\end{Verbatim}',
      '\\begin{theorem}[label=thm:a]\\end{theorem}',
    ].join('\n')
    expect(names(tex(text).labelDefs)).to.deep.equal(['thm:a'])
  })

  it('finds the labels and entries of other packages', () => {
    const text = '\\linelabel{a}\\nllabel{b}\\bib{k}{book}{title={T}}\\bib{x}'
    const { labelDefs, bibItems } = tex(text)
    expect(names(labelDefs)).to.deep.equal(['a', 'b'])
    expect(names(bibItems)).to.deep.equal(['k'])
  })

  it('marks what only some versions of the document have', () => {
    const maybe = text =>
      tex(text)
        .labelDefs.filter(def => def.conditional)
        .map(def => def.name)
        .join('')
    const nested =
      '\\ifx\\label{b}\\ifnum1=1 \\fi\\label{c}\\else\\label{d}\\fi'
    expect(maybe(`\\label{a}${nested}\\label{e}`)).to.equal('bcd')
    const branches = '\\iftoggle{t}{\\label{b}}{\\label{c}}'
    expect(maybe(`\\label{a}${branches}\\label{d}`)).to.equal('bc')
    expect(maybe('\\only<1>{\\label{a}}\\label{b}')).to.equal('a')
    expect(maybe('\\newif\\ifdraft\\label{a}')).to.equal('')
    expect(maybe('\\let\\ifdraft\\iftrue\\label{a}')).to.equal('')
    expect(maybe('$a \\iff b$\\label{a}')).to.equal('')
  })

  it('leaves the name of a definition out of the uses', () => {
    const { citeUses, macroDefs } = tex('\\renewcommand\\cite[1]{x}\\cite{a}')
    expect(names(citeUses)).to.deep.equal(['a'])
    expect(names(macroDefs)).to.deep.equal(['\\cite'])
  })

  it('still finds a label when \\label does more', () => {
    const text = '\\renewcommand{\\label}[1]{\\old{#1}\\ref{#1}}\n\\label{a}'
    const { wrappers } = tex(text)
    const result = scan(text, 'a.tex', { wrappers: new Map(wrappers) })
    expect(names(result.labelDefs)).to.deep.equal(['a'])
    expect(names(result.labelUses)).to.deep.equal([])
  })

  it('masks more kinds of code and addresses', () => {
    const text = [
      '\\mintinline{tex}|\\ref{no1}| \\Verb+\\ref{no2}+',
      '\\begin{BVerbatim}\\ref{no3}\\end{BVerbatim}',
      '\\href[pdfnewwindow]{http://a/%20}{x}\\ref{a}',
      '\\path{a%b}\\ref{b} \\nolinkurl{a%b}\\ref{c}',
    ].join('\n')
    expect(names(tex(text).labelUses)).to.deep.equal(['a', 'b', 'c'])
  })

  it('reads the uses in a bib entry, but no labels', () => {
    const text = '@book{a, note = {See \\cite{b}, \\ref{c}, \\label{d}}}'
    const { citeUses, labelUses, labelDefs } = scan(text, 'a.bib')
    expect(names(citeUses)).to.deep.equal(['b'])
    expect(names(labelUses)).to.deep.equal(['c'])
    expect(names(labelDefs)).to.deep.equal([])
  })

  it('tells what a file includes', () => {
    const result = tex(
      '\\documentclass{a}\\input{x}\\include{ch/y}\\import{d}{z}\\newtcbtheorem{t}{T}{}{th}'
    )
    expect(result.includes).to.deep.equal(['x', 'ch/y', 'd/z'])
    expect(result.isRoot).to.equal(true)
    expect(result.labelPrefixes).to.deep.equal(['th:'])
  })

  it('never takes a longer command for a shorter one', () => {
    const text = '\\foo \\foobar \\foo{} \\foo_1 \\\\foo \\verb|\\foo|'
    const result = scan(text, 'a.tex', { macros: new Set(['\\foo']) })
    expect(occurrencesOf(result, 'macro', '\\foo')).to.have.length(3)
  })

  it('counts @ as a letter in packages and after \\makeatletter', () => {
    const macros = new Set(['\\my'])
    const count = (text, path) => scan(text, path, { macros }).macroUses.length
    expect(count('\\my@x \\my', 'a.sty')).to.equal(1)
    expect(count('\\my@x', 'a.tex')).to.equal(1)
    const region = '\\makeatletter \\my@x \\makeatother \\my@y'
    expect(count(region, 'a.tex')).to.equal(1)
  })

  it.each([
    ['{', 'a.tex'],
    ['\\ref{', 'a.tex'],
    ['\\ref{\\ref{', 'a.tex'],
    ['}\\cites[[', 'a.tex'],
    ['\\newcommand\\a{', 'a.tex'],
    ['\\begin{a}[label={', 'a.tex'],
    ['\\begin{verbatim}', 'a.tex'],
    ['\\verb', 'a.tex'],
    ['\\url{', 'a.tex'],
    ['\\def\\a ', 'a.tex'],
    ['% ', 'a.tex'],
    ['@ ', 'a.bib'],
    ['@a{ ', 'a.bib'],
    ['crossref={', 'a.bib'],
  ])('reads a megabyte of %j quickly', (part, path) => {
    const text = part.repeat(Math.ceil((1024 * 1024) / part.length))
    const start = performance.now()
    scan(text, path, { macros: new Set(['\\a']) })
    expect(performance.now() - start).to.be.lessThan(2000)
  })
})
