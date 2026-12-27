import { expect } from 'chai'
import sinon from 'sinon'
import { EditorView } from '@codemirror/view'
import { showContentWhenParsed } from '@/features/source-editor/extensions/visual/visual'

describe('automatic editor focus', function () {
  let clock: sinon.SinonFakeTimers
  let view: EditorView
  let outside: HTMLElement

  const open = (element: HTMLElement) => {
    outside = element
    document.body.append(outside)
    outside.focus()
    view = new EditorView({
      extensions: showContentWhenParsed,
      parent: document.body,
    })
    clock.tick(0)
  }

  beforeEach(function () {
    clock = sinon.useFakeTimers()
  })

  afterEach(function () {
    view.destroy()
    outside.remove()
    clock.restore()
  })

  it('leaves focus in a text field outside the editor', function () {
    open(document.createElement('input'))
    expect(document.activeElement).to.equal(outside)
  })

  it('leaves focus in an editable element outside the editor', function () {
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    editable.tabIndex = 0
    open(editable)
    expect(document.activeElement).to.equal(outside)
  })

  it('focuses the editor from anywhere else', function () {
    open(document.createElement('button'))
    expect(document.activeElement).to.equal(view.contentDOM)
  })
})
