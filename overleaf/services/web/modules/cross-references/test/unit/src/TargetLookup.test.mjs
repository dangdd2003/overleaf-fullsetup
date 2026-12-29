import { beforeEach, describe, expect, it } from 'vitest'
import {
  addDoc,
  addFile,
  mockProject,
  PROJECT_ID,
  project,
  reset,
} from './helpers.mjs'

mockProject()
const { clearCache } = await import('../../../app/src/ProjectIndex.mjs')
const { describeLabel, findTarget, plainText } =
  await import('../../../app/src/TargetLookup.mjs')

const describeAt = text => describeLabel(text, text.indexOf('here'))

describe('TargetLookup', () => {
  beforeEach(() => {
    reset()
    clearCache()
  })

  it.each([
    'equation',
    'align*',
    'gather',
    'multline',
    'eqnarray',
    'flalign',
    'alignat',
  ])('gives the whole %s as maths, without the label', env => {
    const text = `x\n\\begin{${env}}\n  a % no\n\n\\label{here}\n\\end{${env}}`
    expect(describeAt(text)).to.deep.equal({
      kind: 'equation',
      math: `\\begin{${env}}\n  a\n\\end{${env}}`,
    })
  })

  it('reads \\[ \\] and subequations', () => {
    expect(describeAt('\\[ x\\label{here} \\]').math).to.equal('\\[ x \\]')
    const sub =
      '\\begin{subequations}\\label{here}\\begin{align}a\\end{align}\\end{subequations}'
    expect(describeAt(sub).math).to.equal('\\begin{align}a\\end{align}')
  })

  it('takes the caption of a figure or table', () => {
    const figure = [
      '\\begin{figure}',
      '\\begin{subfigure}\\caption{Part}\\end{subfigure}',
      "\\caption[S]{The \\textbf{big}~Caf\\'e}\\label{here}",
      '\\end{figure}',
    ].join('\n')
    expect(describeAt(figure)).to.deep.equal({
      kind: 'figure',
      title: 'The big Café',
    })
    const table =
      '\\begin{longtable}{c}\\label{here}\\caption{Data}\\end{longtable}'
    expect(describeAt(table)).to.deep.equal({ kind: 'table', title: 'Data' })
  })

  it('takes the heading before the label, or says other', () => {
    const text = '\\section{One}\n\\subsection*{Two $\\alpha$}\n\\label{here}'
    expect(describeAt(text)).to.deep.equal({ kind: 'section', title: 'Two α' })
    expect(describeAt('text \\label{here}')).to.deep.equal({ kind: 'other' })
  })

  it.each([
    [
      '\\begin{theorem}[Fermat]\\label{here} No $x^n$.\\end{theorem}',
      { kind: 'other', title: 'Fermat', text: 'No x^n.' },
    ],
    [
      '\\begin{enumerate}\\item One\\item\\label{here} Two\\item Three\\end{enumerate}',
      { kind: 'other', text: 'Two' },
    ],
    [
      '\\begin{lstlisting}[label=here,caption={Sort it}]\nx\n\\end{lstlisting}',
      { kind: 'other', title: 'Sort it' },
    ],
    [
      '\\begin{algorithm}[htbp]\\caption{Sort}\\label{here}\\end{algorithm}',
      { kind: 'other', title: 'Sort' },
    ],
    [
      '\\begin{sidewaysfigure}\\caption{Wide}\\label{here}\\end{sidewaysfigure}',
      { kind: 'figure', title: 'Wide' },
    ],
    [
      '\\begin{center}\\captionof{table}{Pic}\\label{here}\\end{center}',
      { kind: 'table', title: 'Pic' },
    ],
    ['text\\footnote{\\label{here}A note}', { kind: 'other', text: 'A note' }],
    [
      '\\begin{figure}\\subfloat[Part\\label{here}]{x}\\caption{All}\\end{figure}',
      { kind: 'figure', title: 'Part' },
    ],
    [
      '\\begin{frame}[fragile,label=here]{My slide}x\\end{frame}',
      { kind: 'other', title: 'My slide' },
    ],
    [
      '\\begin{dmath}x=1\\label{here}\\end{dmath}',
      { kind: 'equation', math: '\\begin{dmath}x=1\\end{dmath}' },
    ],
    [
      '\\begin{center}\\captionof{figure}{Pic}\\end{center}\n\nText\\label{here}',
      { kind: 'section', title: 'Intro' },
    ],
    [
      '\\begin{mybox}\\subsection{Inner}\\label{here}\\end{mybox}',
      { kind: 'section', title: 'Inner' },
    ],
  ])('describes the label in %s', (text, expected) => {
    const found = describeAt(`\\section{Intro}\n${text}`)
    expect(JSON.parse(JSON.stringify(found))).to.deep.equal(expected)
  })

  it('shows the call of a macro that makes the label', async () => {
    addDoc('/main.tex', '\\newcommand{\\fig}[2]{\\caption{#1}\\label{#2}}')
    addDoc('/a.tex', '\\section{S}\n\\fig{A plot}{f:x}')
    const target = await findTarget(PROJECT_ID, 'label', 'f:x')
    expect(target).to.include({
      path: 'a.tex',
      line: 2,
      kind: 'other',
      text: '\\fig{A plot}{f:x}',
    })
  })

  it('finds a target in another file, with the macros it needs', async () => {
    addDoc('/main.tex', 'see \\eqref{eq:a}')
    addDoc(
      '/chapters/a.tex',
      'x\n\\begin{equation}\\label{eq:a}\\R^n\\end{equation}'
    )
    addDoc(
      '/macros.sty',
      '\\newcommand{\\R}{\\bb{R}}\n\\def\\bb#1{\\mathbb{#1}}\n\\def\\unused{}'
    )
    expect(await findTarget(PROJECT_ID, 'label', 'eq:a')).to.deep.equal({
      type: 'label',
      name: 'eq:a',
      path: 'chapters/a.tex',
      line: 2,
      column: 23,
      kind: 'equation',
      math: '\\begin{equation}\\R^n\\end{equation}',
      definitions: '\\def\\bb#1{\\mathbb{#1}}\n\\newcommand{\\R}{\\bb{R}}',
    })
  })

  it('reads a citation from an uploaded bib file', async () => {
    addDoc('/main.tex', '\\cite{k}')
    addFile(
      '/refs.bib',
      [
        '% x',
        '@article{k,',
        '  author = {G{\\"o}del, Kurt and Turing, Alan},',
        '  title = {On {UNIX}},',
        '  date = {1931-01-02},',
        '}',
        '@book{z, title={no}}',
      ].join('\n')
    )
    expect(await findTarget(PROJECT_ID, 'citation', 'k')).to.deep.equal({
      type: 'citation',
      name: 'k',
      path: 'refs.bib',
      line: 2,
      column: 9,
      author: 'Gödel, Kurt; Turing, Alan',
      title: 'On UNIX',
      year: '1931',
    })
  })

  it('reads a bibitem', async () => {
    addDoc('/main.tex', '\\bibitem{k} A.~Person, Book.\n\\bibitem{l} Other')
    const target = await findTarget(PROJECT_ID, 'citation', 'k')
    expect(target.title).to.equal('A. Person, Book.')
  })

  it('finds a label that was moved or written a moment ago', async () => {
    addDoc('/a.tex', '\\label{x}')
    addDoc('/b.tex', '')
    expect((await findTarget(PROJECT_ID, 'label', 'x')).path).to.equal('a.tex')
    Object.assign(project.docs[0], { lines: [''], version: 2 })
    Object.assign(project.docs[1], { lines: ['\\label{x}\\label{y}'] })
    project.docs[1].version = 2
    await new Promise(resolve => setTimeout(resolve, 5))
    expect((await findTarget(PROJECT_ID, 'label', 'x')).path).to.equal('b.tex')
    expect((await findTarget(PROJECT_ID, 'label', 'y')).path).to.equal('b.tex')
  })

  it('prefers the files that are typeset with the open one', async () => {
    addDoc('/a_old.tex', '\\documentclass{a}\\label{x}')
    const main = addDoc('/main.tex', '\\documentclass{a}\\ifx\\input{sec}\\fi')
    addDoc('/sec.tex', '\\label{x}')
    const pathFrom = async docId =>
      (await findTarget(PROJECT_ID, 'label', 'x', docId)).path
    expect(await pathFrom(main.docId)).to.equal('sec.tex')
    expect(await pathFrom(project.docs[0].docId)).to.equal('a_old.tex')
    expect(await pathFrom(undefined)).to.equal('a_old.tex')
  })

  it('finds the macros of the project, not those it only redefines', async () => {
    addDoc('/a.tex', '\\renewcommand{\\foo}{y}')
    addDoc('/b.sty', '\n\\newcommand{\\foo}{x}\\renewcommand{\\vec}{x}')
    expect(await findTarget(PROJECT_ID, 'macro', '\\foo')).to.deep.equal({
      type: 'macro',
      name: '\\foo',
      path: 'b.sty',
      line: 2,
      column: 12,
    })
    expect(await findTarget(PROJECT_ID, 'macro', '\\vec')).to.equal(null)
  })

  it('shows maths with the last definition of a macro', async () => {
    addDoc(
      '/main.tex',
      '\\def\\a{1}\\renewcommand{\\a}{2}\\providecommand{\\a}{3}\n\\[\\a\\label{x}\\]'
    )
    const { definitions } = await findTarget(PROJECT_ID, 'label', 'x')
    expect(definitions).to.equal('\\renewcommand{\\a}{2}')
  })

  it('knows nothing of an unknown name', async () => {
    addDoc('/main.tex', '\\ref{nope}')
    expect(await findTarget(PROJECT_ID, 'label', 'nope')).to.equal(null)
  })

  it.each([
    ['in $\\R^n$', 'in R^n'],
    ['{\\LaTeX}: A System', 'LaTeX: A System'],
    ['\\Large Bolzano--Weierstrass', 'Bolzano–Weierstrass'],
  ])('reads %s as %s', (latex, text) => {
    expect(plainText(latex)).to.equal(text)
  })
})
