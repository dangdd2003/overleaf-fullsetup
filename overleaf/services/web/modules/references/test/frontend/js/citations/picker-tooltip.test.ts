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
      references: { referencePicker: true },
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

  it('is not shown without completions', async function () {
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
