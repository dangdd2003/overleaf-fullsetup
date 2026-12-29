import { setTimeout } from 'node:timers/promises'
import { expect } from 'chai'
import sinon from 'sinon'
import { EditorView } from '@codemirror/view'
import { findSyntaxErrors } from '@/features/source-editor/languages/typst/linter/parser'
import { createTypstLinter } from '@/features/source-editor/languages/typst/linter/typst-linter'

describe('Typst linter', function () {
  const checkedTexts: string[] = []
  let reply: (() => void) | undefined
  let holdBack = false
  let linter: ReturnType<typeof createTypstLinter>

  // Runs the check here instead of in another thread
  class FakeWorker extends EventTarget {
    terminate() {}

    postMessage({ text }: { text: string }) {
      checkedTexts.push(text)
      const send = () =>
        this.dispatchEvent(
          new window.MessageEvent('message', {
            data: { errors: findSyntaxErrors(text) },
          })
        )
      if (holdBack) reply = send
      else queueMicrotask(send)
    }
  }

  beforeEach(function () {
    checkedTexts.length = 0
    holdBack = false
    const worker = new FakeWorker() as unknown as Worker
    linter = createTypstLinter(async () => worker)
  })

  // "|" is the cursor
  const viewOf = (text: string) => {
    const anchor = text.indexOf('|')
    return new EditorView({
      doc: text.replace('|', ''),
      selection: { anchor: Math.max(anchor, 0) },
    })
  }

  const lint = async (view: EditorView) =>
    (await linter(view)).map(({ from, to, severity, message }) => ({
      from,
      to,
      severity,
      message,
    }))

  it('shows an error', async function () {
    expect(await lint(viewOf('|Hello\n#let x = \nfoo'))).to.deep.equal([
      { from: 14, to: 14, severity: 'error', message: 'expected expression' },
    ])
  })

  it('shows the hint below the message', async function () {
    const [{ message }] = await lint(viewOf('|Hello\n#let if = 1'))
    expect(message).to.equal(
      'expected pattern, found keyword `if`\nhint: keyword `if` is not allowed as an identifier; try `if_` instead'
    )
  })

  it('marks only the first line of what is not closed', async function () {
    expect(await lint(viewOf('|\n```py\na\nb'))).to.deep.equal([
      { from: 1, to: 6, severity: 'error', message: 'unclosed raw text' },
    ])
  })

  it('waits while the user types there', async function () {
    const view = viewOf('Hello\n#let x = |\nfoo')
    expect(await lint(view)).to.deep.equal([])
    view.dispatch({ selection: { anchor: 0 } })
    expect(await lint(view)).to.have.length(1)
    // moving the cursor does not check the text again
    expect(checkedTexts).to.have.length(1)
  })

  it('checks one text at a time and skips those that are old', async function () {
    holdBack = true
    const view = viewOf('|\n#let a =')
    const type = (insert: string) =>
      view.dispatch({ changes: { from: 0, insert } })
    const first = lint(view)
    await setTimeout(0)
    type('1')
    const second = lint(view)
    type('2')
    const third = lint(view)
    await setTimeout(0)
    expect(checkedTexts).to.deep.equal(['\n#let a ='])

    holdBack = false
    reply!()
    expect(await first).to.deep.equal([])
    expect(await second).to.deep.equal([])
    expect(await third).to.have.length(1)
    expect(checkedTexts).to.deep.equal(['\n#let a =', '21\n#let a ='])
  })

  it('replaces a worker that failed', async function () {
    // one that did not load stays silent after its error
    class DeadWorker extends EventTarget {
      dead = false
      terminate() {}
      postMessage() {
        if (this.dead) return
        this.dead = true
        queueMicrotask(() => this.dispatchEvent(new window.Event('error')))
      }
    }
    const workers = [new DeadWorker(), new FakeWorker()]
    const load = sinon.spy(async () => workers.shift() as unknown as Worker)
    linter = createTypstLinter(load)
    const view = viewOf('|\n#let a =')

    expect(await lint(view)).to.deep.equal([])
    view.dispatch({ changes: { from: 0, insert: '1' } })
    expect(await lint(view)).to.have.length(1)
    view.dispatch({ changes: { from: 0, insert: '2' } })
    expect(await lint(view)).to.have.length(1)
    expect(load).to.have.been.calledTwice
  })

  it('never holds back the automatic compile', async function () {
    const listener = sinon.stub()
    window.addEventListener('editor:lint', listener)
    await lint(viewOf('|\n#let a ='))
    window.removeEventListener('editor:lint', listener)
    expect(listener).not.to.have.been.called
  })
})
