import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import ReferencePickerDialog from '../../../../frontend/js/citations/reference-picker-dialog'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import { LanguageSupport } from '@codemirror/language'
import { LaTeXLanguage } from '@/features/source-editor/languages/latex/latex-language'
import { setProjectEntries } from '../../../../frontend/js/citations/project-entries'
import { clearSearchCaches } from '../../../../frontend/js/citations/search'
import type { CitationHit } from '../../../../frontend/js/citations/types'
import type { ReferencesProvider } from '../../../../types'

const hits: CitationHit[] = [
  {
    source: 'project',
    key: 'alpha',
    fields: { title: 'First study', author: 'Ann Lee', year: '2020' },
  },
  {
    source: 'project',
    key: 'beta',
    fields: { title: 'Second study', author: 'Bo Chen', year: '2021' },
  },
]

function renderPicker(
  doc: string,
  cursor: number,
  {
    anchor = cursor,
    providers = [],
    includeLibrary = false,
  }: {
    anchor?: number
    providers?: ReferencesProvider[]
    includeLibrary?: boolean
  } = {}
) {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.range(anchor, cursor),
      extensions: new LanguageSupport(LaTeXLanguage),
    }),
  })
  const onClose = sinon.spy()
  render(
    <SplitTestProvider>
      <ReferencePickerDialog
        view={view}
        providers={providers}
        includeLibrary={includeLibrary}
        indexed={0}
        isProjectKey={key => hits.some(hit => hit.key === key)}
        onClose={onClose}
      />
    </SplitTestProvider>
  )
  return { view, onClose }
}

const isSelected = (index: number) =>
  screen.getAllByRole('option')[index].getAttribute('aria-selected')

describe('reference picker', function () {
  let toasts: Record<string, unknown>[]
  const recordToast = (event: Event) => {
    const { handle, ...toast } = (event as CustomEvent).detail
    toasts.push(toast)
  }

  beforeEach(function () {
    clearSearchCaches()
    setProjectEntries(hits)
    toasts = []
    window.addEventListener('ide:show-toast', recordToast)
  })

  afterEach(function () {
    window.removeEventListener('ide:show-toast', recordToast)
    setProjectEntries([])
    fetchMock.removeRoutes().clearHistory()
  })

  it('lists My Library before anything is typed', async function () {
    fetchMock.get('/library/references/search?q=', {
      hits: [{ source: 'library', key: 'gamma', fields: { title: 'Third' } }],
    })
    renderPicker('', 0, { includeLibrary: true })
    await waitFor(() => expect(screen.getAllByRole('option')).to.have.length(3))
    expect(screen.getByText('From My Library')).to.exist
  })

  it('still lists the project when My Library fails to load', async function () {
    fetchMock.get('/library/references/search?q=', 500)
    renderPicker('', 0, { includeLibrary: true })
    await waitFor(() => expect(screen.getAllByRole('option')).to.have.length(2))
  })

  it('adds live results of each linked reference manager', async function () {
    for (const provider of ['zotero', 'mendeley']) {
      fetchMock.get(`/references/${provider}/search?q=live`, {
        hits: [
          { source: provider, id: '1', key: `${provider}1`, fields: {} },
        ],
      })
    }
    renderPicker('', 0, { providers: ['zotero', 'mendeley'] })
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'live' },
    })
    await screen.findByText('From Zotero')
    await screen.findByText('From Mendeley')
    await waitFor(() => expect(screen.getAllByRole('option')).to.have.length(2))
  })

  it('says why a reference manager could not be searched', async function () {
    fetchMock.get('/references/zotero/search?q=live', {
      status: 403,
      body: { error: 'relink' },
    })
    renderPicker('', 0, { providers: ['zotero'] })
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'live' },
    })
    await screen.findByText(/please re-link your account/)
  })

  it('shows each place when it answers, and how the others are doing', async function () {
    let answer = (_hits: unknown) => {}
    fetchMock.get('/references/zotero/search?q=live', () =>
      new Promise(resolve => {
        answer = hits => resolve({ hits })
      })
    )
    fetchMock.get('/references/mendeley/search?q=live', {
      hits: [{ source: 'mendeley', id: '1', key: 'm1', fields: {} }],
    })
    renderPicker('', 0, { providers: ['zotero', 'mendeley'] })
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'live' },
    })
    await screen.findByText('m1')
    expect(screen.getAllByTestId('ol-spinner')).to.have.length(1)
    answer([{ source: 'zotero', id: '1', key: 'z1', fields: {} }])
    await screen.findByText('z1')
    expect(screen.queryByTestId('ol-spinner')).to.be.null
  })

  it('lists a work the project has only under the project', async function () {
    fetchMock.get('/library/references/search?q=', {
      hits: [
        { source: 'library', id: '1', key: 'other', fields: hits[0].fields },
      ],
    })
    const { view, onClose } = renderPicker('', 0, { includeLibrary: true })
    await waitFor(() =>
      expect(fetchMock.callHistory.called('/library/references/search?q=')).to
        .be.true
    )
    await waitFor(() =>
      expect(screen.getAllByRole('option')).to.have.length(hits.length)
    )
    expect(screen.queryByText('other')).to.be.null
    expect(screen.queryByText('Already in your project')).to.be.null
    fireEvent.click(screen.getAllByRole('option')[0])
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }))
    await waitFor(() => expect(onClose.calledOnce).to.be.true)
    expect(view.state.doc.toString()).to.equal('\\cite{alpha}')
  })

  it('copies only the chosen entries, each under a key of its own', async function () {
    fetchMock.get('/library/references/search?q=', {
      hits: ['One', 'Two'].map((title, id) => ({
        source: 'library',
        id: `${id}`,
        key: 'alpha',
        fields: { title },
      })),
    })
    fetchMock.post(/\/references\/add/, ({ options }) => ({
      path: '/references.bib',
      key: JSON.parse(options.body as string).key,
      added: true,
    }))
    const { view, onClose } = renderPicker('', 0, { includeLibrary: true })
    await waitFor(() => expect(screen.getAllByRole('option')).to.have.length(4))
    fireEvent.click(screen.getAllByRole('option')[2])
    fireEvent.click(screen.getAllByRole('option')[3])
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }))
    await waitFor(() => expect(onClose.calledOnce).to.be.true)
    const bodies = fetchMock.callHistory
      .calls(/\/references\/add/)
      .map(({ options }) => JSON.parse(options.body as string))
    expect(bodies.map(({ source, id }) => `${source}/${id}`)).to.deep.equal([
      'library/0',
      'library/1',
    ])
    expect(new Set(['alpha', ...bodies.map(({ key }) => key)]).size).to.equal(3)
    expect(view.state.doc.toString()).to.equal(
      `\\cite{${bodies.map(({ key }) => key).join(', ')}}`
    )
    expect(toasts).to.deep.equal([
      { key: 'references-added', filePath: '/references.bib', count: 2 },
    ])
  })

  for (const { name, answers, expected } of [
    {
      name: 'names the source when only one entry was added',
      answers: [{ added: true }, { added: false }],
      expected: [
        {
          key: 'reference-added-library',
          filePath: '/references.bib',
          provider: 'library',
        },
      ],
    },
    {
      name: 'shows nothing when the project had every entry',
      answers: [{ added: false }, { added: false }],
      expected: [],
    },
    {
      name: 'still says what was added before one failed',
      answers: [{ added: true }, { added: true }, null],
      expected: [
        { key: 'reference-not-saved' },
        { key: 'references-added', filePath: '/references.bib', count: 2 },
      ],
    },
  ]) {
    it(name, async function () {
      fetchMock.get('/library/references/search?q=', {
        hits: answers.map((_, id) => ({
          source: 'library',
          id: `${id}`,
          key: `new${id}`,
          fields: { title: `Title ${id}` },
        })),
      })
      fetchMock.post(/\/references\/add/, ({ options }) => {
        const { id, key } = JSON.parse(options.body as string)
        const answer = answers[Number(id)]
        return answer ? { path: '/references.bib', key, ...answer } : 500
      })
      renderPicker('', 0, { includeLibrary: true })
      await waitFor(() =>
        expect(screen.getAllByRole('option')).to.have.length(2 + answers.length)
      )
      answers.forEach((_, id) =>
        fireEvent.click(screen.getAllByRole('option')[2 + id])
      )
      const insert = screen.getByRole('button', { name: 'Insert' })
      fireEvent.click(insert)
      await waitFor(() =>
        expect(
          fetchMock.callHistory.calls(/\/references\/add/)
        ).to.have.length(answers.length)
      )
      await fetchMock.callHistory.flush(true)
      await waitFor(() => expect(toasts).to.deep.equal(expected))
    })
  }

  it('always shows a reference manager, and says why it has no rows', async function () {
    fetchMock.get('/library/references/search?q=', { hits: [] })
    const work = { title: 'Same', year: '2020' }
    fetchMock.get('/library/references/search?q=same', {
      hits: [{ source: 'library', id: '1', key: 'mine', fields: work }],
    })
    fetchMock.get('/library/references/search?q=none', { hits: [] })
    fetchMock.get('/references/zotero/search?q=same', {
      hits: [{ source: 'zotero', id: '1', key: 'theirs', fields: work }],
    })
    fetchMock.get('/references/zotero/search?q=none', { hits: [] })
    renderPicker('', 0, { providers: ['zotero'], includeLibrary: true })
    const type = (value: string) =>
      fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
    await screen.findByText('From Zotero')
    await screen.findByText('Type at least 2 characters')
    type('same')
    await screen.findByText('Already in the list')
    type('none')
    await screen.findByText('No matches')
    expect(screen.getByText('From Zotero')).to.exist
  })

  it('tells an unlinked account from a refused or an expired one', async function () {
    const reasons: [object, RegExp][] = [
      [{ error: 'relink', reason: 'not_linked' }, /Not linked/],
      [{ error: 'relink', reason: 'forbidden' }, /Could not load references/],
      [{ error: 'relink' }, /Zotero token expired/],
      [{ error: 'timeout' }, /reach Zotero/],
    ]
    for (const [body, message] of reasons) {
      clearSearchCaches()
      fetchMock.removeRoutes()
      fetchMock.get('/references/zotero/search?q=live', { status: 403, body })
      renderPicker('', 0, { providers: ['zotero'] })
      fireEvent.change(screen.getByRole('searchbox'), {
        target: { value: 'live' },
      })
      await screen.findByText(message)
      expect(screen.getByText('From Zotero')).to.exist
      cleanup()
    }
  })

  it('has the selected keys above the results only when there are any', async function () {
    renderPicker('', 0)
    await waitFor(() => expect(screen.getAllByRole('option')).to.have.length(2))
    const selectedKeys = () =>
      document.querySelector('.references-search-selected-keys')
    expect(selectedKeys()).to.be.null
    fireEvent.click(screen.getAllByRole('option')[0])
    expect(selectedKeys()?.textContent).to.contain('alpha')
    fireEvent.click(screen.getAllByRole('option')[0])
    expect(selectedKeys()).to.be.null
  })

  it('moves with the arrows, picks with Space and inserts with Enter', async function () {
    const { view, onClose } = renderPicker('', 0)
    await waitFor(() => expect(screen.getAllByRole('option')).to.have.length(2))
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getAllByRole('option')[0], { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getAllByRole('option')[1], { key: ' ' })
    expect(isSelected(0)).to.equal('false')
    expect(isSelected(1)).to.equal('true')

    fireEvent.keyDown(screen.getAllByRole('option')[1], { key: 'Enter' })
    await waitFor(() => expect(onClose.calledOnce).to.be.true)
    expect(view.state.doc.toString()).to.equal('\\cite{beta}')
  })

  it('starts with the selected keys and replaces them', async function () {
    const { view } = renderPicker('See \\citep{alpha} here', 16, { anchor: 11 })
    await waitFor(() => expect(isSelected(0)).to.equal('true'))
    fireEvent.click(screen.getAllByRole('option')[0])
    fireEvent.click(screen.getAllByRole('option')[1])
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await waitFor(() =>
      expect(view.state.doc.toString()).to.equal('See \\citep{beta} here')
    )
  })

  it('changes nothing when cancelled', async function () {
    const { view, onClose } = renderPicker('\\cite{alpha}', 11, { anchor: 6 })
    await waitFor(() => expect(isSelected(0)).to.equal('true'))
    fireEvent.click(screen.getAllByRole('option')[1])
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose.calledOnce).to.be.true
    expect(view.state.doc.toString()).to.equal('\\cite{alpha}')
  })
})
