import { expect } from 'chai'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import { FC, PropsWithChildren } from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { EditorState } from '@codemirror/state'
import { foldedRanges } from '@codemirror/language'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import getMeta from '@/utils/meta'
import { UnsavedDocsContext } from '@/features/ide-react/context/unsaved-docs-context'
import * as abortSignal from '@/utils/abort-signal'
import { EditorViewContext } from '@/features/ide-react/context/editor-view-context'
import { FileTreePathContext } from '@/features/file-tree/contexts/file-tree-path'
import {
  commandDefinitionFilter,
  contextMenuItems,
} from '@/features/source-editor/extensions/context-menu'
import { EditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import { keymaps } from '@/features/source-editor/extensions/keymaps'
import { LaTeXLanguage } from '@/features/source-editor/languages/latex/latex-language'
import { renderWithEditorContext } from '../../../../test/frontend/helpers/render-with-context'
import { makeEditorOpenDocProvider } from '../../../../test/frontend/helpers/editor-providers'
import CrossReferences from '../../frontend/js/entry/component-cross-references'
import RenameDialog from '../../frontend/js/components/rename-dialog'
import UsagesDialog from '../../frontend/js/components/usages-dialog'

const unsaved = {
  unsavedDocs: new Map(),
  isSavingStalled: false,
  isLocked: false,
} as any

const RENAME_URL = '/project/project123/cross-references/rename'

const preview = {
  total: 3,
  files: [
    {
      docId: 'd1',
      path: 'main.tex',
      version: 4,
      count: 2,
      edits: [
        {
          line: 2,
          before: '\\label{a} <b>x</b>',
          after: '\\label{z} <b>x</b>',
        },
        { line: 9, before: '\\ref{a}', after: '\\ref{z}' },
      ],
    },
    {
      docId: 'd2',
      path: 'ch/one.tex',
      version: 1,
      count: 1,
      edits: [{ line: 1, before: 'see \\ref{a}', after: 'see \\ref{z}' }],
    },
  ],
}

function setFlag(crossReferences: boolean | undefined) {
  window.metaAttributesCache.set('ol-ExposedSettings', {
    ...getMeta('ol-ExposedSettings'),
    validRootDocExtensions: ['tex'],
    crossReferences,
  } as any)
}

describe('cross-references: editor', function () {
  let view: EditorView
  let dispatch: sinon.SinonSpy
  let focus: sinon.SinonSpy
  let awaitBufferedOps: sinon.SinonStub
  let openDocWithId: sinon.SinonSpy
  let openFileWithId: sinon.SinonSpy

  beforeEach(function () {
    setFlag(true)
    view = new EditorView({
      doc: '\\ref{a}',
      extensions: [LaTeXLanguage],
      selection: { anchor: 6 },
      parent: document.body,
    })
    dispatch = sinon.spy(view, 'dispatch')
    // jsdom doesn't tell which element has the focus of the window
    focus = sinon.spy(view, 'focus')
    awaitBufferedOps = sinon.stub().resolves()
    openDocWithId = sinon.spy()
    openFileWithId = sinon.spy()
    // jsdom's signals can't be combined with Node's
    sinon
      .stub(abortSignal, 'signalWithTimeout')
      .callsFake(signal => signal ?? new AbortController().signal)
  })

  afterEach(function () {
    view.destroy()
    sinon.restore()
    fetchMock.removeRoutes().clearHistory()
  })

  function render(
    element: React.ReactElement,
    {
      permissionsLevel = 'owner' as const,
      openDocName = 'main.tex',
      userSettings = {},
    } = {}
  ) {
    const ViewProvider: FC<PropsWithChildren> = ({ children }) => (
      <EditorViewContext.Provider value={{ view, setView: () => {} }}>
        {children}
      </EditorViewContext.Provider>
    )
    const manager = {
      openDocs: { awaitBufferedOps },
      openDocWithId,
      openFileWithId,
    } as any
    const paths = {
      findEntityByPath: (path: string) =>
        path.endsWith('.bib')
          ? { type: 'fileRef', entity: { _id: path } }
          : { type: 'doc', entity: { _id: path } },
    } as any
    const PathProvider: FC<PropsWithChildren> = ({ children }) => (
      <FileTreePathContext.Provider value={paths}>
        {children}
      </FileTreePathContext.Provider>
    )
    const ManagerProvider: FC<PropsWithChildren> = ({ children }) => (
      <EditorManagerContext.Provider value={manager}>
        {children}
      </EditorManagerContext.Provider>
    )
    return renderWithEditorContext(element, {
      permissionsLevel,
      userSettings,
      projectFeatures: { trackChanges: true },
      providers: {
        // Its timer needs more of the editor than these tests have
        UnsavedDocsProvider: ({ children }) => (
          <UnsavedDocsContext.Provider value={unsaved}>
            {children}
          </UnsavedDocsContext.Provider>
        ),
        EditorViewProvider: ViewProvider,
        FileTreePathProvider: PathProvider,
        EditorManagerProvider: ManagerProvider,
        EditorOpenDocProvider: makeEditorOpenDocProvider({
          currentDocumentId: 'd1' as any,
          openDocName,
          currentDocument: {
            doc_id: 'd1',
            getSnapshot: () => '',
            hasBufferedOps: () => false,
            on: () => {},
            off: () => {},
          } as any,
        }),
      },
    })
  }

  const press = (shiftKey: boolean) =>
    runScopeHandlers(
      view,
      new KeyboardEvent('keydown', { key: 'F2', shiftKey }),
      'editor'
    )
  const pressRename = () => press(true)

  const added = () => waitFor(() => expect(dispatch).to.have.been.called)

  const pause = () => new Promise(resolve => setTimeout(resolve, 100))

  describe('in the editor', function () {
    it('adds nothing when the flag is off', async function () {
      setFlag(undefined)
      render(<CrossReferences />)
      await pause()
      expect(dispatch).not.to.have.been.called
      expect(pressRename()).to.equal(false)
    })

    it('adds nothing to other kinds of files', async function () {
      render(<CrossReferences />, { openDocName: 'script.py' })
      await pause()
      expect(dispatch).not.to.have.been.called
    })

    it('opens the rename dialog with Shift+F2', async function () {
      render(<CrossReferences />)
      await added()
      expect(pressRename()).to.equal(true)
      await screen.findByText('Rename label')
      expect(
        screen.getByLabelText<HTMLInputElement>('New name').value
      ).to.equal('a')
    })

    it("works next to Overleaf's own keys, which keep folding on F2", async function () {
      view.setState(
        EditorState.create({
          doc: '\\begin{document}\n\\ref{a}\n\\end{document}',
          extensions: [LaTeXLanguage, keymaps],
          selection: { anchor: 22 },
        })
      )
      render(<CrossReferences />)
      await added()
      expect(press(false)).to.equal(true)
      expect(foldedRanges(view.state).size).to.equal(1)
      expect(screen.queryByRole('dialog')).to.equal(null)
      expect(pressRename()).to.equal(true)
      await screen.findByText('Rename label')
    })

    it('lets the key through away from a name', async function () {
      render(<CrossReferences />)
      await added()
      view.dispatch({ changes: { from: 7, insert: ' text' } })
      view.dispatch({ selection: { anchor: 10 } })
      expect(pressRename()).to.equal(false)
    })

    it('renames only macros of the project with Shift+F2', async function () {
      fetchMock.get('express:/project/project123/cross-references/target', {
        target: null,
      })
      const toast = sinon.spy()
      window.addEventListener('ide:show-toast', toast)
      render(<CrossReferences />)
      await added()
      const press = (insert: string) => {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert },
          selection: { anchor: 2 },
        })
        return pressRename()
      }
      expect(press('\\textbf{a}')).to.equal(false)
      expect(press('\\toprule')).to.equal(true)
      await waitFor(() => expect(toast).to.have.been.calledOnce)
      window.removeEventListener('ide:show-toast', toast)
      expect(toast.firstCall.args[0].detail.name).to.equal('\\toprule')
      expect(screen.queryByRole('dialog')).to.equal(null)
      expect(press('\\def\\foo{}')).to.equal(false)
      expect(press('\\foo \\def\\foo{}')).to.equal(true)
      await screen.findByText('Rename macro')
    })

    it('gives viewers no rename', async function () {
      render(<CrossReferences />, { permissionsLevel: 'readOnly' as any })
      await added()
      await pause()
      expect(pressRename()).to.equal(false)
      expect(screen.queryByRole('dialog')).to.equal(null)
    })

    it('lets reviewers rename', async function () {
      render(<CrossReferences />, { permissionsLevel: 'review' as any })
      await added()
      await waitFor(() => expect(pressRename()).to.equal(true))
    })
  })

  describe('hover card', function () {
    const target = { type: 'label', name: 'a', path: 'main.tex', line: 2 }

    beforeEach(function () {
      fetchMock.get('express:/project/project123/cross-references/target', {
        target,
      })
      // jsdom has no layout
      sinon.stub(view, 'posAtCoords').returns(6 as any)
      sinon
        .stub(view, 'coordsAtPos')
        .returns({ left: 0, right: 0, top: 0, bottom: 10 } as any)
      sinon.stub(view, 'defaultCharacterWidth').get(() => 10)
      sinon.stub(view, 'defaultLineHeight').get(() => 16)
    })

    const hover = () =>
      view.contentDOM.dispatchEvent(
        new MouseEvent('mousemove', { bubbles: true })
      )
    const card = () => document.querySelector('.ol-cm-hover-card')

    it('opens on a reference', async function () {
      render(<CrossReferences />)
      await added()
      hover()
      await waitFor(() => expect(card()).to.exist)
    })

    it('stays closed when the setting is off, which leaves the rest', async function () {
      render(<CrossReferences />, { userSettings: { referencePreview: false } })
      await added()
      hover()
      // Longer than the card waits before it opens
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(card()).to.equal(null)
      expect(fetchMock.callHistory.called()).to.equal(false)
      expect(pressRename()).to.equal(true)
      await screen.findByText('Rename label')
    })
  })

  describe('going to a definition', function () {
    const TARGET = 'express:/project/project123/cross-references/target'
    const openTarget = (detail: string) =>
      window.dispatchEvent(
        new CustomEvent('editor:open-ref-target', { detail })
      )
    const place = { path: 'ch/one.tex', line: 4, column: 7 }

    it('opens the file of a label that is not in the open one', async function () {
      fetchMock.get(TARGET, { target: place })
      render(<CrossReferences />)
      await added()
      openTarget('a')
      await waitFor(() =>
        expect(openDocWithId).to.have.been.calledWith('ch/one.tex', {
          gotoLine: 4,
          gotoColumn: 7,
        })
      )
    })

    it('takes the label at the cursor, or else the first', async function () {
      fetchMock.get(TARGET, { target: null })
      view.dispatch({
        changes: { from: 0, to: 7, insert: '\\cref{a, b}' },
        selection: { anchor: 10 },
      })
      dispatch.resetHistory()
      render(<CrossReferences />)
      await added()
      openTarget('a, b')
      view.dispatch({ selection: { anchor: 2 } })
      openTarget('a, b')
      const names = () =>
        fetchMock.callHistory
          .calls()
          .filter(call => call.url.includes('/target'))
          .map(call => new URL(call.url).searchParams.get('name'))
      await waitFor(() => expect(names()).to.deep.equal(['b', 'a']))
    })

    it('says when there is no definition', async function () {
      fetchMock.get(TARGET, { target: null })
      const toast = sinon.spy()
      window.addEventListener('ide:show-toast', toast)
      render(<CrossReferences />)
      await added()
      openTarget('a')
      await waitFor(() => expect(toast).to.have.been.calledOnce)
      window.removeEventListener('ide:show-toast', toast)
      expect(toast.firstCall.args[0].detail).to.deep.equal({
        key: 'cross-references:not-found',
        name: 'a',
      })
      expect(openDocWithId).not.to.have.been.called
    })

    it('sends the latest edits first, and says when it fails', async function () {
      fetchMock.get(TARGET, 500)
      const toast = sinon.spy()
      window.addEventListener('ide:show-toast', toast)
      render(<CrossReferences />)
      await added()
      awaitBufferedOps.resetHistory()
      openTarget('a')
      await waitFor(() => expect(toast).to.have.been.calledOnce)
      window.removeEventListener('ide:show-toast', toast)
      expect(awaitBufferedOps).to.have.been.called
      expect(toast.firstCall.args[0].detail.key).to.equal(
        'cross-references:failed'
      )
    })
  })

  describe('context menu', function () {
    const labels = (pos: number) =>
      view.state
        .facet(contextMenuItems)
        .flatMap(items => items(view.state, pos))
        .map(({ label }) => label)

    const setDoc = (insert: string) =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } })

    const TARGET = 'express:/project/project123/cross-references/target'

    it('offers what fits the name', async function () {
      render(<CrossReferences />)
      await added()
      await waitFor(() => expect(labels(6)).to.have.length(3))
      const ofReference = ['Go to target', 'Find usages', 'Rename']
      const ofSource = ['Find usages', 'Rename']
      for (const [doc, pos, expected] of [
        ['\\ref{a}', 5, ofReference],
        ['\\ref{a}', 2, ofReference],
        ['\\cite{a}', 2, ofReference],
        ['\\label{a}', 8, ofSource],
        ['\\label{a}', 2, ofSource],
        ['\\bibitem{a}', 10, ofSource],
        ['\\newcommand{\\foo}{}', 14, ofSource],
        // LaTeX's own
        ['\\textbf{a}', 3, ['Find usages']],
        ['some text', 5, []],
      ] as const) {
        setDoc(doc)
        expect(labels(pos), doc).to.deep.equal(expected)
      }
    })

    it('asks whether a macro of another file is one of the project', async function () {
      fetchMock.get(TARGET, ({ url }) => ({
        target: url.includes('own') ? { path: 'a.tex', line: 1 } : null,
      }))
      render(<CrossReferences />)
      await added()
      const rename = () =>
        view.state
          .facet(contextMenuItems)
          .flatMap(items => items(view.state, 2))
          .find(({ item }) => item === 'rename')
      setDoc('\\own')
      await waitFor(() => expect(rename()).to.exist)
      expect(await rename()!.check!()).to.equal(true)
      setDoc('\\toprule')
      expect(await rename()!.check!()).to.equal(false)
      // No need to ask
      setDoc('\\def\\x{}\\x')
      expect(rename()?.check).to.equal(undefined)
    })

    it('hides the jump to a command definition where it finds none', async function () {
      render(<CrossReferences />)
      await added()
      await waitFor(() => expect(labels(6)).to.have.length(3))
      const allows = (doc: string, pos: number) => {
        setDoc(doc)
        return view.state
          .facet(commandDefinitionFilter)
          .every(filter => filter(view.state, pos))
      }
      expect(allows('\\ref{a}', 2)).to.equal(false)
      expect(allows('\\label{a}', 2)).to.equal(false)
      expect(allows('\\newcommand{\\foo}{}', 14)).to.equal(false)
      expect(allows('\\foo', 2)).to.equal(true)
      expect(allows('text', 2)).to.equal(true)
    })

    it('offers viewers no rename', async function () {
      render(<CrossReferences />, { permissionsLevel: 'readOnly' as any })
      await added()
      await waitFor(() =>
        expect(labels(6)).to.deep.equal(['Go to target', 'Find usages'])
      )
    })
  })

  describe('usages dialog', function () {
    const USAGES = 'express:/project/project123/cross-references/usages'
    let onClose: sinon.SinonSpy
    let onOpen: sinon.SinonSpy

    function open() {
      onClose = sinon.spy()
      onOpen = sinon.spy()
      render(
        <UsagesDialog
          view={view}
          projectId="project123"
          target={{ type: 'label', name: 'a', from: 0, to: 0 }}
          onOpen={onOpen}
          onClose={onClose}
        />
      )
    }

    const files = [
      {
        path: 'main.tex',
        usages: [
          {
            line: 2,
            column: 7,
            text: '\\label{a}',
            offset: 7,
            isDefinition: true,
          },
          {
            line: 9,
            column: 10,
            text: '  <b>\\ref{a}</b>',
            offset: 10,
            isDefinition: false,
          },
        ],
      },
      {
        path: 'ch/one.tex',
        usages: [
          {
            line: 1,
            column: 5,
            text: '\\ref{a}',
            offset: 5,
            isDefinition: false,
          },
        ],
      },
    ]

    it('lists the usages by file and opens one', async function () {
      fetchMock.get(USAGES, { total: 3, fileCount: 2, files })
      open()
      await screen.findByText('Usages of a')
      await screen.findByText('3 results in 2 files')
      expect(awaitBufferedOps).to.have.been.called
      expect(screen.getAllByText('Definition')).to.have.length(1)
      const [, usage] = screen.getAllByText('a', { selector: 'b' })
      expect(usage.parentElement!.textContent).to.equal('<b>\\ref{a}</b>')
      fireEvent.click(usage)
      expect(onClose).to.have.been.calledOnce
      expect(onOpen).to.have.been.calledWith({
        path: 'main.tex',
        line: 9,
        column: 10,
      })
    })

    it('says how much of a long list is shown', async function () {
      fetchMock.get(USAGES, { total: 1500, fileCount: 40, files })
      open()
      await screen.findByText(/Only the first 3 are listed/)
      screen.getByText(/in 40 files/)
    })

    it('says when there are none', async function () {
      fetchMock.get(USAGES, { total: 0, fileCount: 0, files: [] })
      open()
      await screen.findByText('No results found')
    })

    it('says when the request fails', async function () {
      fetchMock.get(USAGES, 500)
      open()
      await screen.findByText('Sorry, something went wrong')
    })
  })

  describe('rename dialog', function () {
    let onClose: sinon.SinonSpy

    function open(type: 'label' | 'macro' = 'label', name = 'a') {
      onClose = sinon.spy()
      render(
        <RenameDialog
          view={view}
          projectId="project123"
          target={{ type, name, from: 0, to: 0 }}
          onClose={onClose}
        />
      )
    }

    const rename = (value: string) =>
      fireEvent.change(screen.getByLabelText('New name'), {
        target: { value },
      })

    const submit = () =>
      fireEvent.submit(screen.getByLabelText('New name').closest('form')!)

    async function showChanges() {
      rename('z')
      fireEvent.click(screen.getByRole('button', { name: 'Show changes' }))
      await screen.findByText('Changes: 3, files: 2')
    }

    // The editor providers compile, which is asked for in the same history
    const calls = () =>
      fetchMock.callHistory
        .calls()
        .filter(call => call.url.includes('cross-references'))

    const body = (index: number) =>
      JSON.parse(calls()[index].options.body as string)

    it('waits for a new name', function () {
      open()
      const button = screen.getByRole('button', { name: 'Show changes' })
      expect(button.hasAttribute('disabled')).to.equal(true)
    })

    it('shows the changes by file, then applies them', async function () {
      fetchMock.post(`${RENAME_URL}/preview`, preview)
      fetchMock.post(RENAME_URL, { renamed: [], skipped: [] })
      open()
      awaitBufferedOps.resetHistory()
      await showChanges()
      expect(awaitBufferedOps).to.have.been.calledOnce
      expect(body(0)).to.deep.equal({ type: 'label', from: 'a', to: 'z' })
      expect(document.body.textContent).to.contain('main.tex')
      expect(document.body.textContent).to.contain('ch/one.tex')
      expect(document.body.textContent).to.contain('see \\ref{z}')
      const marks = [...document.querySelectorAll('mark')].slice(0, 2)
      expect(marks.map(mark => mark.textContent)).to.deep.equal(['a', 'z'])
      expect(document.body.textContent).to.contain('<b>x</b>')
      expect(screen.queryByText(/built inside a macro/)).to.equal(null)

      awaitBufferedOps.resetHistory()
      fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
      await waitFor(() => expect(onClose).to.have.been.calledOnce)
      expect(awaitBufferedOps).to.have.been.calledOnce
      expect(body(1)).to.deep.equal({
        type: 'label',
        from: 'a',
        to: 'z',
        files: [
          { docId: 'd1', version: 4 },
          { docId: 'd2', version: 1 },
        ],
      })
      await waitFor(() => expect(focus).to.have.been.called)
    })

    it('notes what a macro rename leaves out', async function () {
      fetchMock.post(`${RENAME_URL}/preview`, preview)
      open('macro', '\\a')
      await showChanges()
      // typed without the backslash
      expect(body(0)).to.deep.equal({ type: 'macro', from: '\\a', to: '\\z' })
      screen.getByText('Names that are built inside a macro are not renamed.')
    })

    it('clears the preview when the name changes', async function () {
      fetchMock.post(`${RENAME_URL}/preview`, preview)
      open()
      await showChanges()
      rename('y')
      expect(screen.queryByText('Changes: 3, files: 2')).to.equal(null)
      screen.getByRole('button', { name: 'Show changes' })
    })

    it('lists the files that were skipped', async function () {
      fetchMock.post(`${RENAME_URL}/preview`, preview)
      fetchMock.post(RENAME_URL, {
        renamed: [],
        skipped: [{ path: 'ch/one.tex' }],
      })
      open()
      await showChanges()
      submit()
      await screen.findByText(
        'These files changed in the meantime and were not renamed:'
      )
      screen.getByText('ch/one.tex')
      expect(onClose).not.to.have.been.called
    })

    it('goes on with the files that were skipped', async function () {
      fetchMock.post(`${RENAME_URL}/preview`, preview)
      fetchMock.post(RENAME_URL, {
        renamed: [],
        skipped: [{ path: 'ch/one.tex' }],
      })
      open()
      await showChanges()
      submit()
      await screen.findByText(/were not renamed/)
      fireEvent.click(screen.getByRole('button', { name: 'Show changes' }))
      await screen.findByText('Changes: 3, files: 2')
      expect(screen.queryByText(/were not renamed/)).to.equal(null)
      expect(body(2)).to.deep.equal({ type: 'label', from: 'a', to: 'z' })
    })

    const errors: [number, string, string][] = [
      [400, 'invalid_name', "This name has characters that can't be used."],
      [404, 'not_found', 'Nothing to rename was found.'],
      [409, 'name_taken', 'This name is already used in the project.'],
      [
        409,
        'read_only_file',
        "This key is in an uploaded or linked .bib file, which can't be edited here.",
      ],
      [
        409,
        'built_by_macro',
        "A macro builds part of this name, so it can't be renamed this way.",
      ],
      [500, 'other', 'Sorry, something went wrong'],
    ]

    it('explains an unresolved Typst name without blaming a LaTeX macro', async function () {
      fetchMock.post(`${RENAME_URL}/preview`, {
        status: 409,
        body: { error: 'built_by_macro', path: 'chapters/one.typ' },
      })
      open()
      rename('z')
      submit()
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).to.contain(
        'The editor can’t identify every use of this name, so it can’t rename it safely. (chapters/one.typ)'
      )
    })

    for (const [status, error, text] of errors) {
      it(`explains ${error}`, async function () {
        fetchMock.post(`${RENAME_URL}/preview`, { status, body: { error } })
        open()
        rename('z')
        submit()
        const alert = await screen.findByRole('alert')
        expect(alert.textContent).to.contain(text)
        rename('y')
        expect(screen.queryByRole('alert')).to.equal(null)
      })
    }

    it('disables the button while a request runs', async function () {
      fetchMock.post(`${RENAME_URL}/preview`, new Promise(() => {}))
      open()
      rename('z')
      submit()
      submit()
      const button = screen.getByRole('button', {
        name: /Show changes|Loading/,
      })
      expect(button.hasAttribute('disabled')).to.equal(true)
      await waitFor(() => expect(calls()).to.have.length(1))
    })

    it('stays open while the files are renamed', async function () {
      fetchMock.post(`${RENAME_URL}/preview`, preview)
      fetchMock.post(RENAME_URL, new Promise(() => {}))
      open()
      await showChanges()
      submit()
      await waitFor(() => expect(calls()).to.have.length(2))
      fireEvent.keyDown(screen.getByLabelText('New name'), {
        key: 'Escape',
        keyCode: 27,
        code: 'Escape',
      })
      fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }))
      expect(onClose).not.to.have.been.called
    })

    it('closes on Escape and focuses the editor', async function () {
      open()
      fireEvent.keyDown(screen.getByLabelText('New name'), {
        key: 'Escape',
        keyCode: 27,
        code: 'Escape',
      })
      expect(onClose).to.have.been.calledOnce
      // not before the dialog lets go of the focus
      expect(focus).not.to.have.been.called
      await waitFor(() => expect(focus).to.have.been.called)
    })
  })
})
