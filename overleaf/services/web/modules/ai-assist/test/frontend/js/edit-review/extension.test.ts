import { expect } from 'chai'
import { EditorState, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  editReviewField,
  extension,
  placeChange,
} from '../../../../frontend/js/features/ai-assist/edit-review/extension'
import {
  decideChange,
  getChangeDecisions,
  registerPendingEdit,
} from '../../../../frontend/js/features/ai-assist/edit-review/store'

let count = 0
let editId: string
let view: EditorView | undefined
let unregisters: Array<() => void>

function create(doc: string, docId = 'doc1') {
  view = new EditorView({
    state: EditorState.create({ doc, extensions: extension(docId) }),
    parent: document.body,
  })
  return view
}

function register(
  changes: Array<{ id: string; startLine: number; oldLines: string[]; newLines: string[] }>,
  docId = 'doc1'
) {
  unregisters.push(
    registerPendingEdit(
      { id: editId, docId, path: 'main.tex', changes },
      async () => true
    )
  )
}

function buttons(name: string) {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(`button[aria-label="${name}"]`)
  )
}

const TWO_CHANGES = [
  { id: 'c1', startLine: 1, oldLines: ['one'], newLines: ['ONE'] },
  { id: 'c2', startLine: 3, oldLines: ['three'], newLines: ['THREE'] },
]

describe('edit review extension', function () {
  beforeEach(function () {
    count += 1
    editId = `edit-ext-${count}`
    unregisters = []
  })

  afterEach(function () {
    for (const unregister of unregisters) unregister()
    view?.destroy()
    view = undefined
    document.body.innerHTML = ''
  })

  it('does not show changes of another document', function () {
    register(TWO_CHANGES, 'doc2')
    const v = create('one\ntwo\nthree')
    expect(v.state.field(editReviewField)).to.have.length(0)
    expect(v.dom.querySelectorAll('.ai-edit-review')).to.have.length(0)
  })

  it('marks replaced lines and shows the new lines with buttons', function () {
    register(TWO_CHANGES)
    const v = create('one\ntwo\nthree')
    expect(v.dom.querySelectorAll('.ai-edit-review-del')).to.have.length(2)
    const widgets = v.dom.querySelectorAll('.ai-edit-review')
    expect(widgets).to.have.length(2)
    expect(widgets[0].textContent).to.include('ONE')
    expect(buttons('Accept change 1 of 2')).to.have.length(1)
    expect(buttons('Reject change 2 of 2')).to.have.length(1)
  })

  it('records an accept without changing the document', function () {
    register(TWO_CHANGES)
    const v = create('one\ntwo\nthree')
    buttons('Accept change 1 of 2')[0].click()
    expect(getChangeDecisions(editId)).to.deep.equal({ c1: 'accepted' })
    expect(v.state.doc.toString()).to.equal('one\ntwo\nthree')
  })

  it('takes a rejected change out of the editor', async function () {
    register(TWO_CHANGES)
    const v = create('one\ntwo\nthree')
    await decideChange(editId, 'c1', 'rejected')
    expect(v.dom.querySelectorAll('.ai-edit-review-del')).to.have.length(1)
    expect(buttons('Accept change 1 of 2')).to.have.length(0)
    expect(buttons('Accept change 2 of 2')).to.have.length(1)
  })

  it('keeps showing an accepted change, without its buttons', async function () {
    register(TWO_CHANGES)
    const v = create('one\ntwo\nthree')
    await decideChange(editId, 'c1', 'accepted')
    const [first] = v.dom.querySelectorAll('.ai-edit-review')
    expect(first.textContent).to.equal('ONEAccepted')
    expect(first.querySelectorAll('button')).to.have.length(0)
  })

  it('follows text typed above the change', function () {
    register(TWO_CHANGES)
    const v = create('one\ntwo\nthree')
    v.dispatch({ changes: { from: 0, insert: 'X\n' } })
    const [first] = v.state.field(editReviewField)
    expect(first.found).to.be.true
    expect(v.state.sliceDoc(first.from, first.to)).to.equal('one')
  })

  it('hides a change edited inside its old lines and shows it again when undone', function () {
    register(TWO_CHANGES)
    const v = create('one\ntwo\nthree')
    v.dispatch({ changes: { from: 1, to: 2 } })
    expect(v.state.field(editReviewField)[0].found).to.be.false
    expect(v.dom.querySelectorAll('.ai-edit-review')).to.have.length(1)

    v.dispatch({ changes: { from: 1, insert: 'n' } })
    expect(v.state.field(editReviewField)[0].found).to.be.true
    expect(v.dom.querySelectorAll('.ai-edit-review')).to.have.length(2)
  })

  it('does not show a change whose old lines do not match', function () {
    register([{ id: 'c1', startLine: 1, oldLines: ['other'], newLines: ['X'] }])
    const v = create('one\ntwo')
    expect(v.state.field(editReviewField)).to.have.length(0)
    expect(v.dom.querySelectorAll('.ai-edit-review')).to.have.length(0)
  })

  it('shows an insertion after the last line', function () {
    register([{ id: 'c1', startLine: 3, oldLines: [], newLines: ['three'] }])
    const v = create('one\ntwo')
    expect(v.dom.querySelectorAll('.ai-edit-review')).to.have.length(1)
    expect(v.dom.querySelector('.ai-edit-review')!.textContent).to.include('three')
  })

  it('shows nothing in a read-only editor', function () {
    register(TWO_CHANGES)
    view = new EditorView({
      state: EditorState.create({
        doc: 'one\ntwo\nthree',
        extensions: [extension('doc1'), EditorState.readOnly.of(true)],
      }),
      parent: document.body,
    })
    expect(view.dom.querySelectorAll('.ai-edit-review')).to.have.length(0)
    expect(view.dom.querySelectorAll('.ai-edit-review-del')).to.have.length(0)
  })

  it('shows an edit registered after the view exists, and removes it on unregister', function () {
    const v = create('one\ntwo\nthree')
    expect(v.dom.querySelectorAll('.ai-edit-review')).to.have.length(0)

    register(TWO_CHANGES)
    expect(v.dom.querySelectorAll('.ai-edit-review')).to.have.length(2)

    unregisters.pop()!()
    expect(v.dom.querySelectorAll('.ai-edit-review')).to.have.length(0)
  })
})

describe('placeChange', function () {
  it('places an insertion after the last line at the end of the document', function () {
    expect(
      placeChange(Text.of(['one', 'two']), { id: 'c1', startLine: 3, oldLines: [], newLines: ['x'] })
    ).to.deep.equal({ from: 7, to: 7, atEnd: true })
  })
})
