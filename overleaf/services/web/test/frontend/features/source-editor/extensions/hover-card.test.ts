import { expect } from 'chai'
import sinon from 'sinon'
import { Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  closeContextMenuEffect,
  contextMenuStateField,
  openContextMenuEffect,
} from '@/features/source-editor/extensions/context-menu'
import { hoverCard } from '@/features/source-editor/extensions/hover-card'

const DOC = 'one two three'

describe('hover card', function () {
  let clock: sinon.SinonFakeTimers
  let view: EditorView
  let load: sinon.SinonStub

  beforeEach(function () {
    clock = sinon.useFakeTimers()
    load = sinon.stub().callsFake(async ({ from, to }) => () => {
      const element = document.createElement('p')
      element.textContent = DOC.slice(from, to)
      return {
        elements: [element],
        note: 'note',
        actions: [{ icon: 'link', label: 'Open', run: sinon.stub() }],
      }
    })
    view = new EditorView({
      doc: DOC,
      extensions: [
        hoverCard({ find: (state, pos) => state.wordAt(pos), load }),
        contextMenuStateField,
      ],
      parent: document.body,
    })
    // jsdom has no layout: every character is 10 pixels wide
    sinon
      .stub(view, 'posAtCoords')
      .callsFake((({ x }: { x: number }) =>
        Math.min(Math.floor(x / 10), DOC.length)) as any)
    sinon
      .stub(view, 'coordsAtPos')
      .callsFake(
        pos => ({ left: pos * 10, right: pos * 10, top: 0, bottom: 10 }) as any
      )
    sinon.stub(view, 'defaultCharacterWidth').get(() => 10)
    sinon.stub(view, 'defaultLineHeight').get(() => 16)
  })

  afterEach(function () {
    view.destroy()
    clock.restore()
    sinon.restore()
  })

  // The card waits for its content too
  const tick = async (ms: number) => {
    for (let passed = 0; passed < ms; passed += 10) {
      clock.tick(10)
      for (let i = 0; i < 5; i++) await Promise.resolve()
    }
  }

  const move = (text: string, clientY = 5, buttons = 0) =>
    view.contentDOM.dispatchEvent(
      new MouseEvent('mousemove', {
        bubbles: true,
        clientX: DOC.indexOf(text) * 10 + 5,
        clientY,
        buttons,
      })
    )
  const card = () => document.querySelector('.ol-cm-hover-card')
  const shown = () => card()?.querySelector('p')?.textContent ?? null

  it('opens while the mouse keeps moving on the text', async function () {
    for (let i = 0; i < 5; i++) {
      move(i % 2 ? 'two' : 'wo')
      await tick(30)
    }
    expect(shown()).to.equal('two')
    expect(load).to.have.been.calledOnce
  })

  it('opens between the lines, but not far from the text', async function () {
    move('two', 40)
    await tick(200)
    expect(shown()).to.equal(null)
    move('two', 16)
    await tick(200)
    expect(shown()).to.equal('two')
  })

  it('opens nothing for text that is only passed', async function () {
    move('two')
    await tick(50)
    view.contentDOM.dispatchEvent(new MouseEvent('mouseleave'))
    await tick(1000)
    expect(shown()).to.equal(null)
  })

  it('opens nothing while text is selected', async function () {
    move('two', 5, 1)
    await tick(500)
    expect(load).not.to.have.been.called
  })

  it('stays open for a slip, and for the mouse on the card', async function () {
    move('two')
    await tick(200)
    move('two', 80)
    await tick(150)
    const opened = card()
    move('two')
    await tick(500)
    expect(card()).to.equal(opened)
    move('three')
    await tick(50)
    const tooltip = card()!.closest('.cm-tooltip')!
    tooltip.dispatchEvent(new MouseEvent('mouseenter'))
    await tick(1000)
    expect(shown()).to.equal('two')
    tooltip.dispatchEvent(new MouseEvent('mouseleave'))
    await tick(500)
    expect(shown()).to.equal(null)
  })

  it('goes on to the card of other text', async function () {
    move('two')
    await tick(200)
    move('three')
    await tick(200)
    expect(shown()).to.equal('three')
    expect(document.querySelectorAll('.ol-cm-hover-card')).to.have.length(1)
  })

  it('closes on Escape, until the mouse comes back', async function () {
    move('two')
    await tick(200)
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
    expect(shown()).to.equal(null)
    move('wo')
    await tick(500)
    expect(shown()).to.equal(null)
    move('one')
    move('two')
    await tick(200)
    expect(shown()).to.equal('two')
  })

  it('closes on typing, but not on what others type elsewhere', async function () {
    move('two')
    await tick(200)
    view.dispatch({
      changes: { from: 0, insert: 'x' },
      annotations: Transaction.remote.of(true),
    })
    expect(shown()).to.equal('two')
    view.dispatch({ changes: { from: 0, insert: 'x' } })
    expect(shown()).to.equal(null)
  })

  it('makes way for the right-click menu', async function () {
    move('two')
    await tick(200)
    expect(shown()).to.equal('two')
    view.contentDOM.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true })
    )
    expect(shown()).to.equal(null)

    // Also when the menu opens while the card is loading
    move('one')
    const menu = openContextMenuEffect.of({ pos: 0, x: 0, y: 0 })
    view.dispatch({ effects: menu })
    await tick(200)
    move('three')
    await tick(200)
    expect(shown()).to.equal(null)

    view.dispatch({ effects: closeContextMenuEffect.of(null) })
    move('three')
    await tick(200)
    expect(shown()).to.equal('three')
  })

  it('closes for its actions, which have names', async function () {
    move('two')
    await tick(200)
    const button = card()!.querySelector('button')!
    expect(button.ariaLabel).to.equal('Open')
    button.click()
    expect(shown()).to.equal(null)
  })
})
