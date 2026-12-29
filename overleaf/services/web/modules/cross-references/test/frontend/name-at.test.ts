import { expect } from 'chai'
import { EditorState } from '@codemirror/state'
import { nameAt, referenceAt } from '../../frontend/js/extension/name-at'

// "|" marks the position
function at(marked: string, path = 'main.tex') {
  const pos = marked.indexOf('|')
  const doc = marked.slice(0, pos) + marked.slice(pos + 1)
  const found = nameAt(EditorState.create({ doc }), pos, path)
  if (!found) return null
  const { type, name, isDefinition } = found
  return `${isDefinition ? 'source' : 'use'} ${type} ${name}`
}

describe('cross-references: name under a position', function () {
  const cases: Record<string, [string, string | null][]> = {
    'references are never the source': [
      ['\\ref{fig:|a}', 'use label fig:a'],
      ['\\ref{|fig:a}', 'use label fig:a'],
      ['\\ref{fig:a|}', 'use label fig:a'],
      ['\\ref{fig:a}|', 'use label fig:a'],
      ['|\\ref{fig:a}', 'use label fig:a'],
      ['\\re|f{fig:a}', 'use label fig:a'],
      ['\\ref*|{fig:a}', 'use label fig:a'],
      ['text $x = \\eqref{e|q}$', 'use label eq'],
      ['\\cref{a,b|b}', 'use label bb'],
      ['\\cref{aa, % note, here\n  b|b}', 'use label bb'],
      ['\\crefrange{a}{b|b}', 'use label bb'],
      ['\\Autoref{a|a}', 'use label aa'],
      ['\\subcaptionref{a|a}', 'use label aa'],
      ['\\hyperref[sec:|x]{the section}', 'use label sec:x'],
      ['\\hyper|ref[sec:x]{the section}', 'use label sec:x'],
      ['$\\hyperref[e|q]{x}$', 'use label eq'],
      ['\\hyperref[sec:x]{the sec|tion}', null],
    ],
    'citations are never the source': [
      ['\\cite{k1, k|2}', 'use citation k2'],
      ['\\ci|te{k1,k2}', 'use citation k1'],
      ['\\cite[p.~|2]{k1,k2}', 'use citation k1'],
      ['\\cite{k1,k2}|', 'use citation k2'],
      ['\\citet*{ k|ey }', 'use citation key'],
      ['\\Citet{k|ey}', 'use citation key'],
      ['\\autocites{a}[3]{b|b}', 'use citation bb'],
      ['\\volcite{2}{k|ey}', 'use citation key'],
      ['\\citefield{k|ey}{title}', 'use citation key'],
      ['\\nocite{*|}', null],
      ['\\no|cite{*}', null],
    ],
    'what defines a name is the source': [
      ['\\label{sec:|x}', 'source label sec:x'],
      ['\\la|bel{sec:x}', 'source label sec:x'],
      ['\\label{sec:x}|', 'source label sec:x'],
      ['\\label[eq]{x|x}', 'source label xx'],
      [
        '\\begin{lstlisting}[label=l|st]\n\\end{lstlisting}',
        'source label lst',
      ],
      ['\\bibitem[K]{k|ey} Text', 'source citation key'],
      ['\\bib|item{key} Text', 'source citation key'],
    ],
    'the innermost command counts': [
      ['\\cite[see \\ref{a|a}]{key}', 'use label aa'],
      ['\\cite[see \\fo|o]{key}', 'use macro \\foo'],
      ['\\caption{See \\ref{aa} and \\label{b|b}}', 'source label bb'],
      ['\\ref{aa}|\\foo', 'use macro \\foo'],
      ['\\foo|\\ref{aa}', 'use label aa'],
    ],
    macros: [
      ['\\fo|o{x}', 'use macro \\foo'],
      ['\\foo|', 'use macro \\foo'],
      ['$a + \\ve|c$', 'use macro \\vec'],
      ['\\newcommand{\\fo|o}[1]{#1}', 'source macro \\foo'],
      ['\\newcommand*{\\fo|o}[1]{#1}', 'source macro \\foo'],
      ['\\providecommand{\\fo|o}{x}', 'source macro \\foo'],
      ['\\def\\fo|o{x}', 'source macro \\foo'],
      ['\\renewcommand{\\ve|c}{x}', 'use macro \\vec'],
      ['\\renewcommand\\ci|te[1]{x}', 'use macro \\cite'],
      ['\\newcommand{\\a}{\\fo|o}', 'use macro \\foo'],
    ],
    'macros that pass a name on': [
      ['\\newcommand{\\f}[1]{\\ref{#1}}\\f{a|a}', 'use label aa'],
      ['\\newcommand{\\f}[1]{\\ref{fig:#1}}\\f{a|a}', 'use label fig:aa'],
      ['\\newcommand{\\foo}[1]{\\ref{#1}}\\fo|o{aa}', 'use macro \\foo'],
      ['\\newcommand{\\f}[1]{\\label{#1}}\\f{a|a}', 'source label aa'],
    ],
    'nothing to look up': [
      ['\\\\|', null],
      ['50\\%|', null],
      ['% \\ref{a|b}', null],
      ['\\verb+\\ref{a|b}+', null],
      ['\\iffalse \\ref{a|b} \\fi', null],
      ['\\ref{a|b', null],
      ['\\ref{#|1}', null],
      ['plain te|xt', null],
      ['\\textbf{bo|ld}', null],
    ],
  }

  for (const [title, list] of Object.entries(cases)) {
    describe(title, function () {
      for (const [marked, expected] of list) {
        it(`finds ${expected} in ${JSON.stringify(marked)}`, function () {
          expect(at(marked)).to.equal(expected)
        })
      }
    })
  }

  it('tells the source from the uses in a .bib document', function () {
    for (const [marked, expected] of [
      ['@article{knu|th84,\n  title = {TeX},\n}', 'source citation knuth84'],
      ['@article{a, crossref = {b|b}}', 'use citation bb'],
      ['@article{a, ids = {b|b}}', 'source citation bb'],
      ['@article{a, note = {See \\cite{b|b}}}', 'use citation bb'],
      ['@article{a, title = {T|eX}}', null],
    ] as const) {
      expect(at(marked, 'refs.bib'), marked).to.equal(expected)
    }
  })

  it('reads an @ as a letter in packages only', function () {
    expect(at('\\my@fo|o', 'a.sty')).to.equal('use macro \\my@foo')
    expect(at('\\m|y@foo')).to.equal('use macro \\my')
  })

  it('reads the document again after a change', function () {
    const state = EditorState.create({ doc: '\\ref{a}' })
    expect(nameAt(state, 5, 'main.tex')?.name).to.equal('a')
    const next = state.update({ changes: { from: 5, insert: 'b' } }).state
    expect(nameAt(next, 5, 'main.tex')?.name).to.equal('ba')
  })
})

describe('cross-references: the reference under the mouse', function () {
  const at = (doc: string, text: string, offset = 0) => {
    const state = EditorState.create({ doc })
    return (
      referenceAt(state, doc.indexOf(text) + offset, 'main.tex')?.name ?? null
    )
  }

  it('takes the whole command as the name', function () {
    const doc = 'See \\ref{a} or.'
    for (const [text, offset] of [
      ['\\ref', 0],
      ['ref', 1],
      ['{a', 0],
      ['a}', 0],
      ['a}', 2],
    ] as const) {
      expect(at(doc, text, offset), text).to.equal('a')
    }
    expect(at(doc, 'See')).to.equal(null)
    expect(at(doc, 'or.')).to.equal(null)
  })

  it('takes the nearest name of a list', function () {
    const doc = '\\cite[p. 3]{first,second}'
    expect(at(doc, 'cite')).to.equal('first')
    expect(at(doc, 'p. 3', 1)).to.equal('first')
    expect(at(doc, 'first', 2)).to.equal('first')
    expect(at(doc, 'second', 2)).to.equal('second')
    expect(at(doc, '}', 1)).to.equal('second')
  })

  it('leaves out definitions and other commands', function () {
    expect(at('\\label{a}', 'a}')).to.equal(null)
    expect(at('\\label{a}', 'label', 2)).to.equal(null)
    expect(at('\\foo{a}', 'foo', 1)).to.equal(null)
    expect(at('\\caption{See \\foo, \\ref{a}}', 'foo', 1)).to.equal(null)
  })
})

describe('cross-references: name under a position in Typst', function () {
  const cases: [string, string | null][] = [
    ['See @fi|g:a.', 'use label fig:a'],
    ['= A <se|c>', 'source label sec'],
    ['#link(<se|c>)[x]', 'use label sec'],
    ['#cite(<k|ey>)', 'use citation key'],
    ['#let fo|o(x) = x', 'source macro foo'],
    ['#import "a.typ": foo\n#fo|o[x]', 'use macro foo'],
    ['#let foo = 1\n#let f(foo) = fo|o', null],
    ['`@fi|g`', null],
    ['plain te|xt', null],
  ]
  for (const [marked, expected] of cases) {
    it(`finds ${expected} in ${JSON.stringify(marked)}`, function () {
      expect(at(marked, 'main.typ')).to.equal(expected)
    })
  }
})
