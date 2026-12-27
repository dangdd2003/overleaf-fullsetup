import { expect } from 'chai'
import sinon from 'sinon'
import { waitFor } from '@testing-library/react'
import { autocompletion, startCompletion } from '@codemirror/autocomplete'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { LanguageSupport } from '@codemirror/language'
import { LaTeXLanguage } from '@/features/source-editor/languages/latex/latex-language'
import { registerCitationPicker } from '@/features/source-editor/extensions/citation-picker-bus'
import { citationPickerTooltip } from '../../../../frontend/js/citations/picker-tooltip'

const BOX = '.ol-cm-references-search-hint'
const WINDOW = '.cm-tooltip-autocomplete'

describe('advanced reference search box', function () {
  let view: EditorView

  function createView(doc: string, cursor: number, labels: string[]) {
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(cursor),
        extensions: [
          autocompletion({
            override: [
              ({ pos }) => ({
                from: pos,
                options: labels.map(label => ({ label })),
              }),
            ],
          }),
          new LanguageSupport(LaTeXLanguage),
          citationPickerTooltip(),
        ],
      }),
    })
    view.focus()
    startCompletion(view)
  }

  const settle = () => new Promise(resolve => setTimeout(resolve, 300))

  beforeEach(function () {
    window.metaAttributesCache.set('ol-ExposedSettings', {
      references: { referencePicker: true, citeAutocomplete: true },
    } as any)
  })

  afterEach(function () {
    view.destroy()
  })

  it('leaves the completion popup as it is without the box', async function () {
    createView('\\cite{}', 6, ['alpha'])
    await waitFor(() => expect(document.querySelector(BOX)).to.exist)
    const popup = document.querySelector(WINDOW)!
    expect([...popup.children].map(child => child.nodeName)).to.deep.equal([
      'UL',
    ])
    expect(document.querySelector(BOX)!.parentElement).to.equal(
      popup.parentElement
    )
  })

  it('names the shortcuts of live search', async function () {
    createView('\\cite{}', 6, ['alpha'])
    await waitFor(() => expect(document.querySelector(BOX)).to.exist)
    const text = document.querySelector(BOX)!.textContent
    expect(text).to.contain('Open advanced reference search')
    expect(text).to.contain('Ctrl-Space')
    expect(text).to.contain('Alt-Space')
  })

  const type = (text: string) => {
    const { head } = view.state.selection.main
    view.dispatch({
      changes: { from: head, insert: text },
      selection: { anchor: head + text.length },
      userEvent: 'input.type',
    })
  }

  it('stays when nothing matches what is typed, until the cursor moves', async function () {
    createView('\\cite{}', 6, [])
    type('vas')
    await settle()
    expect(document.querySelector(WINDOW)).to.be.null
    expect(document.querySelector(BOX)).to.exist
    view.dispatch({ selection: { anchor: 7 } })
    expect(document.querySelector(BOX)).to.be.null
  })

  it('is dismissed with Escape and comes back when typing goes on', async function () {
    createView('\\cite{}', 6, [])
    type('vas')
    expect(document.querySelector(BOX)).to.exist
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    )
    await settle()
    expect(document.querySelector(BOX)).to.be.null
    type('w')
    expect(document.querySelector(BOX)).to.exist
  })

  it('opens the picker', async function () {
    const open = sinon.spy()
    const unregister = registerCitationPicker(open)
    createView('\\cite{}', 6, ['alpha'])
    await waitFor(() =>
      expect(document.querySelector(BOX)).to.exist
    )
    document
      .querySelector(BOX)!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(open.calledOnceWith(view)).to.be.true
    unregister()
  })

  it('is not shown before anything is typed or completed', async function () {
    createView('\\cite{}', 6, [])
    await settle()
    expect(document.querySelector(BOX)).to.be.null
  })

  it('is not added to the completions of other commands', async function () {
    createView('\\ref{}', 5, ['sec:one'])
    await waitFor(() => expect(document.querySelector(WINDOW)).to.exist)
    await settle()
    expect(document.querySelector(BOX)).to.be.null
  })
})
