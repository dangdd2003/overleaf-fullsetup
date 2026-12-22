import { useState } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect } from 'chai'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  CodeMirrorStateContext,
  CodeMirrorViewContext,
} from '@/features/source-editor/components/codemirror-context'
import { EditorProviders } from '../../../../../../test/frontend/helpers/editor-providers'
import BibEditor from '../../../../frontend/js/bib-editor/bib-editor'

const SOURCE = `@misc{Vaswani2017,
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki},
  title = {Attention Is All You Need},
  year = {2017},
}
@article{lecun2015,
  title = {Deep learning},
}
`

let view: EditorView

function Host({ doc }: { doc: string }) {
  const [state, setState] = useState(() => EditorState.create({ doc }))
  const [instance] = useState(() => {
    view = new EditorView({
      state,
      dispatchTransactions: transactions => {
        view.update(transactions)
        setState(view.state)
      },
    })
    return view
  })
  return (
    <CodeMirrorStateContext.Provider value={state}>
      <CodeMirrorViewContext.Provider value={instance}>
        <BibEditor />
      </CodeMirrorViewContext.Provider>
    </CodeMirrorStateContext.Provider>
  )
}

const setup = (doc = SOURCE) =>
  render(
    <EditorProviders>
      <Host doc={doc} />
    </EditorProviders>
  )

const panel = () => screen.getByRole('region', { name: 'Edit reference' })
const text = () => view.state.doc.toString()

describe('visual .bib editor', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-ExposedSettings', {
      references: { library: false, visualBibEditor: true },
    } as any)
  })

  it('has the search field and a count, also in an empty file', function () {
    setup('')
    expect(screen.getByPlaceholderText(/^Search/)).to.exist
    expect(screen.getByText('0 references')).to.exist
    const all = screen.getByRole('checkbox', { name: 'Select all entries' })
    expect((all as HTMLInputElement).disabled).to.be.true
  })

  it('adds by pasting or by hand, without an upload', function () {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Add/ }))
    expect(
      screen.getAllByRole('menuitem').map(item => item.textContent)
    ).to.deep.equal(['Paste referencesBibTeX, DOI', 'Enter manually'])
  })

  it('previews pasted BibTeX and appends what is ticked', async function () {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Add/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Paste references/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Reference'), {
      target: {
        value:
          '@book{knuth, title = {TAOCP}}\n@misc{other, title = {Deep {Learning}}}',
      },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Preview' }))
    expect(await within(dialog).findByText('Already in your project')).to.exist
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'other' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await screen.findByText('TAOCP')
    expect(text().startsWith(SOURCE)).to.be.true
    expect(text().match(/@book/g)).to.have.length(1)
  })

  it('edits only the changed field when the form loses the focus', async function () {
    setup()
    fireEvent.click(screen.getByText('Attention Is All You Need'))
    expect(panel().className).to.contain('bibtex-entry-preview-panel-open')
    const title = within(panel()).getByLabelText('Title')
    fireEvent.change(title, { target: { value: 'New title' } })
    await act(async () => {
      fireEvent.blur(title)
    })
    expect(text()).to.equal(SOURCE.replace('Attention Is All You Need', 'New title'))
  })

  it('stays on the entry when its key is edited', async function () {
    setup()
    fireEvent.click(screen.getByText('Attention Is All You Need'))
    const key = within(panel()).getByLabelText('Citation key')
    fireEvent.change(key, { target: { value: 'attention' } })
    await act(async () => {
      fireEvent.blur(key)
    })
    expect(text()).to.contain('@misc{attention,')
    // The same field, so a click that moved the focus is not lost
    expect(within(panel()).getByLabelText('Citation key')).to.equal(key)
  })

  it('keeps a change someone else makes to another field', async function () {
    setup()
    fireEvent.click(screen.getByText('Attention Is All You Need'))
    const title = within(panel()).getByLabelText('Title')
    fireEvent.change(title, { target: { value: 'New title' } })
    const at = text().indexOf('2017}')
    act(() => view.dispatch({ changes: { from: at, to: at + 4, insert: '2018' } }))
    await act(async () => {
      fireEvent.blur(title)
    })
    expect(text()).to.contain('New title')
    expect(text()).to.contain('year = {2018}')
  })

  it('names the required fields that are missing', function () {
    setup()
    fireEvent.click(screen.getByText('Deep learning'))
    expect(within(panel()).getByText('Required fields missing')).to.exist
    expect(within(panel()).getAllByText(/Journal/).length).to.be.greaterThan(0)
  })

  it('marks entries that have the same key', function () {
    setup(SOURCE + SOURCE)
    expect(screen.getAllByText('error')).to.have.length(4)
    expect(
      screen.getAllByText(/^This citation key is used by another entry/)
    ).to.have.length(4)
  })

  it('deletes the selected references', function () {
    setup()
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select entry' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(text()).to.not.contain('Vaswani')
    expect(screen.getByText('1 reference')).to.exist
  })
})
