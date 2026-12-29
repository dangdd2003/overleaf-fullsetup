import { expect } from 'chai'
import sinon from 'sinon'
import { waitFor } from '@testing-library/react'
import { Diagnostic, setDiagnosticsEffect } from '@codemirror/lint'
import { EditorView } from '@codemirror/view'
import { problemWarnings } from '../../frontend/js/extension/problems'
import type { Problem, Problems } from '../../frontend/js/types'

const DOC = 'Some prose, see \\ref{a}.\nMore prose.'

const problem: Problem = {
  type: 'label',
  problem: 'undefined',
  name: 'a',
  from: 21,
  to: 22,
}

describe('cross-references: warnings', function () {
  let view: EditorView
  let diagnostics: readonly Diagnostic[]
  let check: sinon.SinonStub<[AbortSignal], Promise<Problems>>

  beforeEach(function () {
    diagnostics = []
    check = sinon.stub()
    check.callsFake(async () => ({
      length: view.state.doc.length,
      problems: [problem],
    }))
  })

  afterEach(function () {
    view.destroy()
  })

  function open() {
    view = new EditorView({
      doc: DOC,
      extensions: [
        problemWarnings({
          check,
          message: ({ problem, name }) => `${problem} ${name}`,
          delay: 10,
        }),
        // Overleaf shows warnings in the gutter only, which reads this effect
        EditorView.updateListener.of(update => {
          for (const { effects } of update.transactions) {
            for (const effect of effects) {
              if (effect.is(setDiagnosticsEffect)) diagnostics = effect.value
            }
          }
        }),
      ],
      parent: document.body,
    })
  }

  function shown() {
    return diagnostics.map(({ message, severity, from, to }) => [
      message,
      severity,
      view.state.sliceDoc(from, to),
    ])
  }

  const appears = () =>
    waitFor(() =>
      expect(shown()).to.deep.equal([['undefined a', 'warning', 'a']])
    )

  const pause = () => new Promise(resolve => setTimeout(resolve, 60))

  it('shows the problems at their place', async function () {
    open()
    await appears()
    expect(check).to.have.been.calledOnce
  })

  it('moves with the text, without asking again for prose', async function () {
    open()
    await appears()
    view.dispatch({ changes: { from: 0, insert: 'New text. ' } })
    await pause()
    await appears()
    expect(check).to.have.been.calledOnce
  })

  it('asks again when a name changes', async function () {
    open()
    await appears()
    check.callsFake(async () => ({
      length: view.state.doc.length,
      problems: [],
    }))
    view.dispatch({ changes: { from: 22, insert: 'b' } })
    await waitFor(() => expect(shown()).to.deep.equal([]))
    expect(check).to.have.been.calledTwice
  })

  it('waits for the end of the typing', async function () {
    open()
    view.dispatch({ changes: { from: 22, insert: 'b' } })
    view.dispatch({ changes: { from: 23, insert: 'c' } })
    await pause()
    expect(check).to.have.been.calledOnce
  })

  it('drops an answer for an older text, and asks again', async function () {
    let answer: (problems: Problems) => void = () => {}
    check.onFirstCall().returns(new Promise(resolve => (answer = resolve)))
    open()
    await waitFor(() => expect(check).to.have.been.calledOnce)
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    expect(check.firstCall.args[0].aborted).to.equal(true)
    answer({ length: DOC.length, problems: [{ ...problem, to: 24 }] })
    await waitFor(() => expect(check).to.have.been.calledTwice)
  })

  it('ignores an answer for another text', async function () {
    check.resolves({ length: 3, problems: [problem] })
    open()
    await pause()
    expect(shown()).to.deep.equal([])
  })

  it('shows nothing when the request fails', async function () {
    check.rejects(new Error('offline'))
    open()
    await pause()
    expect(shown()).to.deep.equal([])
    expect(check).to.have.been.calledOnce
  })
})
