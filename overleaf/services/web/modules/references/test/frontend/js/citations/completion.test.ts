import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import { waitFor } from '@testing-library/react'
import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  moveCompletionSelection,
  startCompletion,
  type CompletionContext,
} from '@codemirror/autocomplete'
import { LanguageSupport } from '@codemirror/language'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { LaTeXLanguage } from '@/features/source-editor/languages/latex/latex-language'
import { isInCite } from '../../../../frontend/js/citations/cite-target'
import { isLiveSearch } from '../../../../frontend/js/citations/live-search'
import { extension } from '../../../../frontend/js/entry/extension-reference-picker'
import { setProjectEntries } from '../../../../frontend/js/citations/project-entries'
import { clearSearchCaches } from '../../../../frontend/js/citations/search'
import { createLiveReferenceSearch } from '../../../../frontend/js/entry/live-reference-search'
import {
  type LiveReferenceSearch,
  type Metadata,
  metadataState,
} from '@/features/source-editor/extensions/language'
import type { UserSettings } from '../../../../../../types/user-settings'

const WINDOW = '.cm-tooltip-autocomplete'
const BOX = '.ol-cm-references-search-hint'

const fieldsOf = (title: string) => ({
  title,
  author: 'Knuth, Donald E.',
  year: '1986',
})

const project = [
  { source: 'project' as const, key: 'alpha', fields: fieldsOf('Metafont') },
  { source: 'project' as const, key: 'beta', fields: fieldsOf('Other') },
]

const userSettings = {
  referencesSearchMode: 'advanced',
  zotero: { enabled: true },
  mendeley: { enabled: true },
} as UserSettings

describe('citation completion', function () {
  let view: EditorView
  // What the editor's scope gives the completion
  let searchLive: LiveReferenceSearch | undefined

  function createView(doc: string, cursor: number) {
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(cursor),
        extensions: [
          new LanguageSupport(LaTeXLanguage, [
            // In place of upstream's source
            LaTeXLanguage.data.of({
              autocomplete: ({ state, pos }: CompletionContext) =>
                isInCite(state)
                  ? {
                      from: 6,
                      to: pos,
                      options: [{ label: 'alpha' }, { label: 'beta' }],
                      validFor: /\w*/,
                    }
                  : null,
            }),
          ]),
          // As in the editor
          autocompletion({
            icons: false,
            defaultKeymap: false,
            interactionDelay: 0,
            unfilteredResultsAtEnd: true,
          } as Parameters<typeof autocompletion>[0]),
          keymap.of([
            { key: 'Escape', run: closeCompletion },
            { key: 'ArrowDown', run: moveCompletionSelection(true) },
            { key: 'ArrowUp', run: moveCompletionSelection(false) },
            { key: 'Ctrl-Space', run: startCompletion },
          ]),
          extension(),
          metadataState.init(
            () =>
              ({
                searchLiveReferences: (...args) =>
                  searchLive?.(...args) ?? Promise.resolve(undefined),
              }) as Metadata
          ),
        ],
      }),
    })
    view.focus()
  }

  const press = (key: string, ctrlKey = false) => {
    const event = new KeyboardEvent('keydown', {
      key,
      code: key === ' ' ? 'Space' : key,
      ctrlKey,
      bubbles: true,
      cancelable: true,
    })
    view.contentDOM.dispatchEvent(event)
  }
  const type = (text: string) => {
    const { head } = view.state.selection.main
    view.dispatch({
      changes: { from: head, insert: text },
      selection: { anchor: head + text.length },
      userEvent: 'input.type',
    })
  }
  const rows = () =>
    [...document.querySelectorAll(`${WINDOW} ul > *`)].map(row =>
      row.nodeName === 'LI'
        ? [...row.querySelectorAll('.ol-cm-live-search-row span')]
            .map(part => part.textContent)
            .join('|') || row.querySelector('.cm-completionLabel')?.textContent
        : `[${row.querySelector('span')?.textContent ?? row.textContent}]`
    )

  beforeEach(function () {
    clearSearchCaches()
    window.metaAttributesCache.set('ol-ExposedSettings', {
      references: {
        citeAutocomplete: true,
        referencePicker: true,
        library: true,
        liveReferenceSearch: true,
        providers: { zotero: true, mendeley: true },
        linked: { zotero: true, mendeley: true },
      },
    } as any)
    setProjectEntries(project)
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(/\/library\/references\/search/, {
      hits: [
        {
          source: 'library',
          id: '1',
          key: 'lib1',
          fields: fieldsOf('Metapost'),
        },
      ],
    })
    for (const provider of ['zotero', 'mendeley']) {
      fetchMock.get(new RegExp(`/references/${provider}/search`), {
        hits: [
          {
            source: provider,
            id: '1',
            key: `${provider}1`,
            fields: fieldsOf(`Meta ${provider}`),
          },
          // In My Library as well
          {
            source: provider,
            id: '2',
            key: 'lib2',
            fields: fieldsOf('Metapost'),
          },
        ],
      })
    }
    searchLive = createLiveReferenceSearch(userSettings)
  })

  afterEach(function () {
    view.destroy()
    setProjectEntries([])
    fetchMock.removeRoutes().clearHistory()
  })

  const ROWS = {
    project: 'alpha|Metafont|Donald E. Knuth, 1986',
    library: 'lib1|Metapost|Donald E. Knuth, 1986',
    zotero: 'zotero1|Meta zotero|Donald E. Knuth, 1986',
    mendeley: 'mendeley1|Meta mendeley|Donald E. Knuth, 1986',
  }
  const selected = () =>
    document.querySelector(`${WINDOW} [aria-selected]`)?.textContent
  const rowOf = (text: string) =>
    [...document.querySelectorAll(`${WINDOW} li`)].find(row =>
      row.textContent?.includes(text)
    )!
  const mousedown = (element: Element) =>
    element.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    )
  const settle = (ms = 500) => new Promise(resolve => setTimeout(resolve, ms))

  const start = async (doc = '\\cite{}', cursor = 6) => {
    createView(doc, cursor)
    press(' ', true)
    await waitFor(() => expect(rows()[0]).to.match(/^\[/))
  }

  it('lists the keys under a heading for each place with results', async function () {
    await start()
    await waitFor(() =>
      expect(rows()).to.deep.equal([
        '[From your project]',
        'alpha',
        'beta',
        '[From My Library]',
        'lib1',
      ])
    )
  })

  it('leaves the popup as it is while typing, with the box under it', async function () {
    createView('\\cite{}', 6)
    for (const [text, labels] of [
      ['al', ['alpha']],
      ['pha', ['alpha']],
    ] as const) {
      type(text)
      await waitFor(() => expect(rows()).to.deep.equal(labels))
      const popup = document.querySelector(WINDOW)!
      expect(popup.classList.contains('ol-cm-live-search')).to.be.false
      expect(popup.querySelector(BOX)).to.be.null
      expect(document.querySelectorAll(BOX)).to.have.length(1)
    }
    expect(isLiveSearch(view.state)).to.be.false
    await settle()
    expect(fetchMock.callHistory.calls()).to.have.length(0)
  })

  it('is switched to live search and back, with the box in both', async function () {
    createView('\\cite{}', 6)
    type('a')
    await waitFor(() => expect(rows()).to.deep.equal(['alpha']))
    press(' ', true)
    await waitFor(() => expect(rows()[0]).to.equal('[From your project]'))
    expect(document.querySelectorAll(WINDOW)).to.have.length(1)
    expect(document.querySelectorAll(BOX)).to.have.length(1)
    press(' ', true)
    await waitFor(() => expect(rows()).to.deep.equal(['alpha']))
    expect(document.querySelectorAll(BOX)).to.have.length(1)
    expect(view.state.doc.toString()).to.equal('\\cite{a}')
  })

  it('ends when the popup is dismissed or an entry is picked', async function () {
    const ends = [
      () => press('Escape'),
      () => view.contentDOM.dispatchEvent(new Event('blur')),
      () => view.dispatch({ selection: { anchor: 9 } }),
      () => acceptCompletion(view),
    ]
    for (const end of ends) {
      await start('\\cite{} text', 6)
      expect(isLiveSearch(view.state)).to.be.true
      end()
      expect(isLiveSearch(view.state)).to.be.false
      await waitFor(() => expect(document.querySelector(WINDOW)).to.be.null)
      view.destroy()
    }
  })

  it('shows it for a complete key as well', async function () {
    await start('\\cite{alpha}', 11)
    expect(rows()).to.include(ROWS.project)
    expect(document.querySelector(BOX)).to.exist
  })

  it('adds the results of the reference managers and lists a work once', async function () {
    await start()
    type('meta')
    await waitFor(() =>
      expect(rows()).to.deep.equal([
        '[From your project]',
        ROWS.project,
        '[From My Library]',
        ROWS.library,
        '[From Zotero]',
        ROWS.zotero,
        '[From Mendeley]',
        ROWS.mendeley,
      ])
    )
    expect(document.querySelector(`${WINDOW} mark`)?.textContent).to.equal(
      'Meta'
    )
  })

  it('opens with the reference managers when nothing else matches', async function () {
    fetchMock.removeRoutes()
    fetchMock.get(/\/library\/references\/search/, { hits: [] })
    fetchMock.get(/\/references\/zotero\/search/, {
      hits: [
        {
          source: 'zotero',
          id: '1',
          key: 'zotero1',
          fields: fieldsOf('Meta zotero'),
        },
        {
          source: 'zotero',
          id: '2',
          key: 'twice',
          fields: fieldsOf('Metapost'),
        },
      ],
    })
    fetchMock.get(/\/references\/mendeley\/search/, {
      hits: [
        // The same work as in Zotero
        {
          source: 'mendeley',
          id: '3',
          key: 'again',
          fields: fieldsOf('Metapost'),
        },
      ],
    })
    createView('\\cite{nomatch}', 13)
    press(' ', true)
    await waitFor(() =>
      expect(rows()).to.deep.equal([
        '[From Zotero]',
        ROWS.zotero,
        'twice|Metapost|Donald E. Knuth, 1986',
      ])
    )
    expect(
      fetchMock.callHistory.calls(/\/references\/zotero\/search/)[0].url
    ).to.include('q=nomatch')
  })

  it('asks no reference manager the user does not search', async function () {
    searchLive = createLiveReferenceSearch({
      ...userSettings,
      mendeley: { enabled: false },
    } as UserSettings)
    await start()
    type('meta')
    await waitFor(() => expect(rows()).to.include(ROWS.zotero))
    expect(rows()).to.not.include(ROWS.mendeley)
    expect(
      fetchMock.callHistory.calls(/\/references\/mendeley/)
    ).to.have.length(0)
  })

  it('leaves out what the project has', async function () {
    await start()
    setProjectEntries([
      { source: 'project', key: 'mine', fields: fieldsOf('Metapost') },
    ])
    searchLive = undefined
    type('metap')
    await waitFor(() =>
      expect(rows()).to.deep.equal([
        '[From your project]',
        'mine|Metapost|Donald E. Knuth, 1986',
      ])
    )
  })

  it('asks no reference manager without live search', async function () {
    searchLive = undefined
    await start()
    type('meta')
    await waitFor(() => expect(rows()).to.include(ROWS.library))
    await settle()
    expect(
      fetchMock.callHistory.calls(/\/references\/(zotero|mendeley)/)
    ).to.have.length(0)
  })

  it('searches words with a space and after a comma', async function () {
    await start('\\cite{alpha, }', 13)
    expect(rows()).to.not.include('alpha')
    type('knuth 19')
    await waitFor(() =>
      expect(rows()[1]).to.equal('beta|Other|Donald E. Knuth, 1986')
    )
  })

  it('goes to the next source with the arrows of a heading', async function () {
    await start()
    await waitFor(() => expect(rows()).to.include('lib1'))
    expect(selected()).to.contain('alpha')
    mousedown(
      document.querySelector(
        `${WINDOW} .ol-cm-live-search-arrows button:last-child`
      )!
    )
    expect(selected()).to.contain('lib1')
  })

  it('inserts the key and copies an outside entry', async function () {
    fetchMock.post(/\/references\/add/, {
      path: '/references.bib',
      key: 'zotero1',
      added: true,
    })
    await start()
    type('meta')
    await waitFor(() => expect(rows()).to.include(ROWS.zotero))
    mousedown(rowOf('zotero1'))
    expect(view.state.doc.toString()).to.equal('\\cite{zotero1}')
    await waitFor(() =>
      expect(fetchMock.callHistory.calls(/\/references\/add/)).to.have.length(1)
    )
    expect(document.querySelector(WINDOW)).to.be.null
  })

  it('follows the citation to give it the key the entry got', async function () {
    let answer: (response: object) => void
    fetchMock.post(
      /\/references\/add/,
      () =>
        new Promise(resolve => {
          answer = resolve
        })
    )
    await start('\\cite{} \\cite{zotero1}', 6)
    type('meta')
    await waitFor(() => expect(rows()).to.include(ROWS.zotero))
    mousedown(rowOf('zotero1'))
    await waitFor(() => expect(answer).to.exist)
    view.dispatch({ changes: { from: 0, insert: 'Text ' } })
    answer!({ path: '/references.bib', key: 'zotero1a', added: true })
    await waitFor(() =>
      expect(view.state.doc.toString()).to.equal(
        'Text \\cite{zotero1a} \\cite{zotero1}'
      )
    )
  })

  it('replaces the search with the chosen project key', async function () {
    await start()
    type('metaf')
    await waitFor(() => expect(rows()[1]).to.equal(ROWS.project))
    acceptCompletion(view)
    expect(view.state.doc.toString()).to.equal('\\cite{alpha}')
  })

  it('searches again when text is deleted', async function () {
    await start()
    type('metap')
    await waitFor(() => expect(rows()).to.not.include('[From your project]'))
    const { head } = view.state.selection.main
    view.dispatch({
      changes: { from: head - 1, to: head },
      userEvent: 'delete.backward',
    })
    await waitFor(() => expect(rows()).to.include('[From your project]'))
  })

  describe('with a slow reference manager', function () {
    let answer: (response: object) => void

    beforeEach(async function () {
      await start()
      fetchMock.removeRoutes()
      fetchMock.get(/\/library\/references\/search/, { hits: [] })
      fetchMock.get(/\/references\/mendeley\/search/, {
        status: 403,
        body: { error: 'relink' },
      })
      fetchMock.get(
        /\/references\/zotero\/search/,
        () =>
          new Promise(resolve => {
            answer = resolve
          })
      )
    })

    const hits = ['One', 'Two'].map((title, id) => ({
      source: 'zotero',
      id: `${id}`,
      key: `zotero${id}`,
      fields: fieldsOf(title),
    }))
    const asked = () =>
      fetchMock.callHistory.calls(/\/references\/zotero/).map(({ url }) => url)

    it('shows nothing about waiting or errors, and keeps the selected row', async function () {
      type('knuth')
      const local = [
        '[From your project]',
        ROWS.project,
        'beta|Other|Donald E. Knuth, 1986',
      ]
      await waitFor(() => expect(rows()).to.deep.equal(local))
      await waitFor(() => expect(asked()).to.have.length(1))
      await settle(100)
      expect(rows()).to.deep.equal(local)
      press('ArrowDown')
      expect(selected()).to.contain('beta')
      answer({ hits })
      await waitFor(() => expect(rows()).to.have.length(6))
      expect(selected()).to.contain('beta')
      press('ArrowDown')
      expect(selected()).to.contain('zotero0')
    })

    it('waits for the reference managers when nothing else matches', async function () {
      type('nothing')
      await waitFor(() => expect(asked()).to.have.length(1))
      // CodeMirror's own way of waiting: nothing listed before can be picked
      expect(document.querySelector(WINDOW)?.classList).to.satisfy(
        (classes?: DOMTokenList) =>
          !classes || classes.contains('cm-tooltip-autocomplete-disabled')
      )
      expect(acceptCompletion(view)).to.be.false
      answer({ hits })
      await waitFor(() => expect(rows()[0]).to.equal('[From Zotero]'))
      expect(document.querySelector(BOX)).to.exist
    })

    it('stays closed when nothing comes', async function () {
      type('nothing')
      await waitFor(() => expect(asked()).to.have.length(1))
      answer({ hits: [] })
      await settle(200)
      expect(document.querySelector(WINDOW)).to.be.null
    })

    it('does not open again after Escape', async function () {
      type('knuth')
      await waitFor(() => expect(asked()).to.have.length(1))
      press('Escape')
      answer({ hits })
      await settle(200)
      expect(document.querySelector(WINDOW)).to.be.null
    })

    it('drops a request when the search goes on', async function () {
      type('me')
      await waitFor(() => expect(asked()).to.have.length(1))
      type('ta')
      await waitFor(() => expect(asked()).to.have.length(2))
      const signals = fetchMock.callHistory
        .calls(/\/references\/zotero/)
        .map(({ options }) => options.signal as AbortSignal)
      expect(signals.map(({ aborted }) => aborted)).to.deep.equal([true, false])
    })
  })

  it('asks nothing while moving through the list', async function () {
    await start()
    type('meta')
    await waitFor(() => expect(rows()).to.include(ROWS.mendeley))
    const before = fetchMock.callHistory.calls().length
    for (let i = 0; i < 4; i++) press('ArrowDown')
    await settle()
    expect(fetchMock.callHistory.calls()).to.have.length(before)
  })

  it('leaves other completions alone', async function () {
    createView('\\cite{} text', 12)
    press(' ', true)
    await settle(200)
    expect(isLiveSearch(view.state)).to.be.false
    expect(document.querySelector(WINDOW)).to.be.null
    expect(fetchMock.callHistory.calls()).to.have.length(0)
  })

  it('stays off when autocomplete is', async function () {
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: '\\cite{}',
        selection: EditorSelection.cursor(6),
        extensions: [new LanguageSupport(LaTeXLanguage), extension()],
      }),
    })
    press(' ', true)
    type('meta')
    await settle()
    expect(document.querySelector(WINDOW)).to.be.null
  })
})

describe('createLiveReferenceSearch', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-ExposedSettings', {
      references: {
        liveReferenceSearch: true,
        providers: { zotero: true, mendeley: true },
        linked: { zotero: true, mendeley: false },
      },
    } as any)
  })

  it('searches nothing in simple mode', function () {
    expect(
      createLiveReferenceSearch({
        ...userSettings,
        referencesSearchMode: 'simple',
      } as UserSettings)
    ).to.be.undefined
  })

  it('searches nothing without live search', function () {
    window.metaAttributesCache.set('ol-ExposedSettings', {
      references: { liveReferenceSearch: false },
    } as any)
    expect(createLiveReferenceSearch(userSettings)).to.be.undefined
  })

  it('finds nothing in a reference manager that is not linked', async function () {
    const search = createLiveReferenceSearch(userSettings)!
    expect(
      await search('mendeley', 'meta', new AbortController().signal)
    ).to.deep.equal([])
  })
})
