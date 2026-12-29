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
const { findProblems } = await import('../../../app/src/Problems.mjs')

async function problemsOf(index = 0) {
  const { problems } = await findProblems(PROJECT_ID, project.docs[index].docId)
  return problems.map(({ problem, name, path, line }) =>
    [problem, name, path, line].filter(Boolean).join(' ')
  )
}

describe('Problems', () => {
  beforeEach(() => {
    reset()
    clearCache()
  })

  it('finds references and citations to nothing, at their place', async () => {
    const text = '\\ref{a}\\ref{b} \\cite{k,\n m}'
    addDoc('/main.tex', text)
    addDoc('/other.tex', '\\label{b}')
    addDoc('/refs.bib', '@book{k,}')
    const { length, problems } = await findProblems(
      PROJECT_ID,
      project.docs[0].docId
    )
    expect(length).to.equal(text.length)
    expect(problems).to.deep.equal([
      { type: 'label', problem: 'undefined', name: 'a', from: 5, to: 6 },
      { type: 'citation', problem: 'undefined', name: 'm', from: 25, to: 26 },
    ])
    expect(text.slice(25, 26)).to.equal('m')
  })

  it.each([
    ['a label in the same file', '\\ref{a}\\label{a}'],
    ['a label of a macro', '\\newcommand{\\l}[1]{\\label{#1}}\\l{a}\\ref{a}'],
    ['a label of a package', '\\pageref{LastPage}'],
    ['a label in another document', '\\externaldocument{x}\\ref{a}'],
    [
      'a label in a listing that escapes to LaTeX',
      '\\begin{lstlisting}\nx (*@\\label{a}@*)\n\\end{lstlisting}\\ref{a}',
    ],
    ['a tcolorbox theorem', '\\newtcbtheorem{t}{T}{}{th}\\ref{th:a}'],
    ['a key in a project without a bibliography', '\\cite{k}'],
    ['all keys', '\\bibitem{x}\\nocite{*}'],
    ['a comment', '% \\ref{a}'],
    ['a label in each branch', '\\ifx\\label{a}\\else\\label{a}\\fi'],
    ['a label in each argument', '\\iftoggle{x}{\\label{a}}{\\label{a}}'],
    ['the look of items', '\\begin{itemize}[label=x]\\end{itemize}'.repeat(2)],
    ['a link to an anchor', '\\hypertarget{x}{y}\\hyperlink{x}{z}'],
    ['a zref document', '\\zexternaldocument{x}\\ref{a}'],
    [
      'a \\label that does more',
      '\\renewcommand\\label[1]{\\ref{#1}}\\label{a}',
    ],
    [
      'keys when the bibliography is on the web',
      '\\bibitem{x}\\addbibresource[location=remote]{http://a/b.bib}\\cite{k}',
    ],
    ['keys of a shared bibliography', '\\bibitem{x}\\bibliography{b}\\cite{k}'],
  ])('says nothing about %s', async (_, text) => {
    addDoc('/main.tex', text)
    expect(await problemsOf()).to.deep.equal([])
  })

  it('says nothing of labels when knitr makes them', async () => {
    addDoc('/main.Rnw', '\\ref{fig:chunk}')
    expect(await problemsOf()).to.deep.equal([])
  })

  it('says nothing of citations when a .bib file cannot be read', async () => {
    addDoc('/main.tex', '\\cite{k}')
    addDoc('/a.bib', '@book{a,}')
    addFile('/bad.bib', 'broken')
    expect(await problemsOf()).to.deep.equal([])
  })

  it('finds a name that is defined twice in a file', async () => {
    addDoc('/main.tex', '\\label{a}\n\\label{a}\\iffalse\\label{a}\\fi')
    addDoc('/refs.bib', '@book{k,}\n\n@book{k,}')
    expect(await problemsOf()).to.deep.equal(['duplicate a main.tex 1'])
    expect(await problemsOf(1)).to.deep.equal(['duplicate k refs.bib 1'])
  })

  it('finds a label in two files only if they are typeset together', async () => {
    addDoc(
      '/main.tex',
      '\\documentclass{a}\\input{ch/one}\\include{ch/two.tex}'
    )
    addDoc('/ch/one.tex', '\\label{a}')
    addDoc('/ch/two.tex', '\\input{deep}')
    addDoc('/ch/deep.tex', '\\label{a}')
    addDoc('/old.tex', '\\documentclass{a}\\label{a}')
    expect(await problemsOf(1)).to.deep.equal(['duplicate a ch/deep.tex'])
    expect(await problemsOf(3)).to.deep.equal(['duplicate a ch/one.tex'])
    expect(await problemsOf(4)).to.deep.equal([])
  })

  it('warns of a key when it has read the whole bibliography', async () => {
    addDoc('/main.tex', '\\bibliography{IEEEabrv, ch/refs}\\cite{k}')
    addDoc('/ch/refs.bib', '@book{a,}')
    expect(await problemsOf()).to.deep.equal(['undefined k'])
  })

  it('says nothing of a label twice when a condition chooses', async () => {
    addDoc(
      '/main.tex',
      '\\documentclass{a}\\ifx\\input{one}\\else\\input{two}\\fi\\input{three}\\label{b}'
    )
    addDoc('/one.tex', '\\label{a}')
    addDoc('/two.tex', '\\label{a}')
    addDoc('/three.tex', '\\ifx\\label{b}\\fi')
    for (const index of [0, 1, 2, 3]) {
      expect(await problemsOf(index)).to.deep.equal([])
    }
  })

  it('survives files that include each other', async () => {
    addDoc('/main.tex', '\\documentclass{a}\\input{b}\\label{a}')
    addDoc('/b.tex', '\\input{main}\\input{b}')
    expect(await problemsOf()).to.deep.equal([])
  })

  it('leaves packages and unknown documents alone', async () => {
    addDoc('/x.sty', '\\ref{a}')
    expect(await problemsOf()).to.deep.equal([])
    const unknown = await findProblems(PROJECT_ID, 'f'.repeat(24))
    expect(unknown.problems).to.deep.equal([])
  })
})
