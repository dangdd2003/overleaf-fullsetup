import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { expect } from 'chai'
import { extension as symbolPalette } from '@modules/symbol-palette/frontend/js/entry/extension-symbol-palette'

function insertAlpha() {
  window.dispatchEvent(
    new CustomEvent('editor:insert-symbol', { detail: { command: '\\alpha' } })
  )
}

describe('Symbol palette insertion', function () {
  let view: EditorView

  afterEach(function () {
    view.destroy()
  })

  it('replaces each selection with the raw command and leaves the cursor after it', function () {
    view = new EditorView({
      doc: 'A + B',
      selection: EditorSelection.create([
        EditorSelection.range(0, 1),
        EditorSelection.range(4, 5),
      ]),
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        symbolPalette(),
      ],
    })
    insertAlpha()
    expect(view.state.doc.toString()).to.equal('\\alpha + \\alpha')
    expect(
      view.state.selection.ranges.map(range => [range.from, range.to])
    ).to.deep.equal([
      [6, 6],
      [15, 15],
    ])
  })

  it('leaves a read-only document unchanged', function () {
    view = new EditorView({
      doc: 'original',
      extensions: [EditorState.readOnly.of(true), symbolPalette()],
    })
    insertAlpha()
    expect(view.state.doc.toString()).to.equal('original')
  })
})
