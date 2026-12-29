import {
  autocompletion,
  closeCompletion,
  currentCompletions,
  getCompletionTooltip,
  pickedCompletion,
  setSelectedCompletion,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSection,
  type CompletionSource,
} from '@codemirror/autocomplete'
import {
  Compartment,
  type EditorState,
  type Extension,
  Prec,
} from '@codemirror/state'
import { EditorView, keymap, ViewPlugin } from '@codemirror/view'
import i18n from 'i18next'
import { BibtexNameList } from '@shared/bibtex/bibtex-name.mts'
import { dispatchOpenRailModal } from '@/features/ide-react/context/rail-context'
import { extendRequiredParameter } from '@/features/source-editor/languages/latex/completions/apply'
import { isTypst } from '@/features/source-editor/languages/typst/state'
import { metadataState } from '@/features/source-editor/extensions/language'
import type { ReferencesProvider } from '../../../types'
import { PROVIDERS } from '../library/providers'
import { getReferencesAccess } from '../providers/references-access'
import { isInCite, typedAt } from './cite-target'
import { citeFromOutside } from './completion'
import { completionPopup } from './completion-popup'
import { decodeLatex } from './latex-text'
import { highlightSegments, yearOf } from './match'
import { comparedToProject, searchProject } from './project-entries'
import { createLibrarySearch } from './search'
import { applyTypstKey } from './typst-cite'
import { WorkIndex } from '../shared/same-reference'
import { type CitationHit, type CitationSource, idOf } from './types'

// Advanced reference search inside the braces of a cite command, or the key of
// a Typst citation. Ctrl-Space or Alt-Space switches the completion popup to it:
// the project's entries, My Library, Zotero and Mendeley, each under a heading when it has results. Until
// then, and once it has ended, the popup and its completions are upstream's.

const liveMode = new Compartment()

export function isLiveSearch(state: EditorState) {
  const extension = liveMode.get(state)
  return Array.isArray(extension) && extension.length > 0
}

function stopLiveSearch(view: EditorView) {
  // First, or upstream's sources would take over the open popup
  closeCompletion(view)
  view.dispatch({ effects: liveMode.reconfigure([]) })
}

/** The shortcuts: to live search, and back while its results are shown. */
function toggleLiveSearch(view: EditorView) {
  const popup = getCompletionTooltip(view.state)
  // Undefined when the user has turned autocomplete off
  if (popup === undefined || view.state.readOnly || !isInCite(view.state)) {
    return false
  }
  if (!isLiveSearch(view.state)) {
    closeCompletion(view)
    view.dispatch({ effects: liveMode.reconfigure(createLiveMode(view)) })
  } else if (popup) {
    stopLiveSearch(view)
  }
  startCompletion(view)
  return true
}

type LiveCompletion = Completion & { hit: CitationHit; query: string }

const isLiveCompletion = (
  completion: Completion
): completion is LiveCompletion => 'hit' in completion

const SOURCES: CitationSource[] = ['project', 'library', ...PROVIDERS]

function headingOf(source: CitationSource) {
  switch (source) {
    case 'project':
      return i18n.t('from_your_project')
    case 'library':
      return i18n.t('cite_from_my_library')
    case 'zotero':
      return i18n.t('cite_from_zotero')
    case 'mendeley':
      return i18n.t('cite_from_mendeley')
  }
}

/** Selects the first result of the source above or below. */
function selectSource(view: EditorView, source: CitationSource, step: number) {
  const completions = currentCompletions(view.state)
  const isFirstOf = (name: CitationSource) => (completion: Completion) =>
    isLiveCompletion(completion) && completion.hit.source === name
  const target = (
    step < 0
      ? SOURCES.slice(0, SOURCES.indexOf(source)).reverse()
      : SOURCES.slice(SOURCES.indexOf(source) + 1)
  ).find(name => completions.some(isFirstOf(name)))
  if (!target) return
  view.dispatch({
    effects: setSelectedCompletion(
      completions.findIndex(isFirstOf(target))
    ),
  })
  completionPopup(view)
    ?.querySelector('[aria-selected]')
    ?.previousElementSibling?.scrollIntoView({ block: 'nearest' })
}

function createButton(icon: string, label: string, onPress: () => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.tabIndex = -1
  button.title = label
  button.setAttribute('aria-label', label)
  const symbol = document.createElement('span')
  symbol.className = 'material-symbols'
  symbol.setAttribute('aria-hidden', 'true')
  symbol.textContent = icon
  button.append(symbol)
  // On mousedown, so the editor keeps its focus and the window stays open
  button.addEventListener('mousedown', event => {
    event.preventDefault()
    event.stopPropagation()
    onPress()
  })
  return button
}

function createHeading(view: EditorView, source: CitationSource) {
  const heading = document.createElement('div')
  heading.className = 'ol-cm-live-search-heading'
  const name = document.createElement('span')
  name.textContent = headingOf(source)
  const arrows = document.createElement('span')
  arrows.className = 'ol-cm-live-search-arrows'
  arrows.append(
    createButton('keyboard_arrow_up', i18n.t('search_previous'), () =>
      selectSource(view, source, -1)
    ),
    createButton('keyboard_arrow_down', i18n.t('search_next'), () =>
      selectSource(view, source, 1)
    )
  )
  heading.append(
    name,
    createButton('settings', i18n.t('reference_search_settings'), () => {
      closeCompletion(view)
      dispatchOpenRailModal('reference-search')
    }),
    arrows
  )
  return heading
}

function createText(className: string, text: string, query: string) {
  const element = document.createElement('span')
  element.className = className
  for (const { text: part, highlighted } of highlightSegments(text, query)) {
    if (highlighted) {
      const mark = document.createElement('mark')
      mark.textContent = part
      element.append(mark)
    } else {
      element.append(part)
    }
  }
  return element
}

const authorsOf = ({ author, editor }: CitationHit['fields']) =>
  new BibtexNameList(decodeLatex(author || editor || '')).joinPlain()

/** The key, and once something is typed, the title, the authors and the year. */
function renderRow(completion: Completion) {
  if (!isLiveCompletion(completion)) return null
  const { hit, query } = completion
  const row = document.createElement('div')
  row.className = 'ol-cm-live-search-row'
  const first = document.createElement('div')
  first.append(createText('ol-cm-live-search-key', hit.key, query))
  row.append(first)
  if (query) {
    if (hit.fields.title) {
      first.append(
        createText('ol-cm-live-search-title', hit.fields.title, query)
      )
    }
    const details = [authorsOf(hit.fields), yearOf(hit.fields)]
      .filter(Boolean)
      .join(', ')
    if (details) {
      row.append(createText('ol-cm-live-search-details', details, query))
    }
  }
  return row
}

/**
 * A completion source for each place that is searched, each waited for, so the
 * popup opens with a reference manager's results even when nothing else has
 * any. `reset` forgets and cancels everything, for when the text changes or the
 * popup is dismissed.
 */
function createSources(view: EditorView) {
  const sections = new Map<CitationSource, CompletionSection>(
    SOURCES.map((source, rank) => [
      source,
      {
        name: headingOf(source),
        rank,
        header: () => createHeading(view, source),
      },
    ])
  )
  const cancels: (() => void)[] = []
  // The search each source is still running, cancelled as the user types or
  // when the source is asked again
  const running = new Map<CitationSource, AbortController>()
  // What each source has answered for the text. The same rows are given again,
  // so that the selected one stays selected.
  const answers = new Map<CitationSource, CompletionResult | null>()
  // What each source lists, as a work is only listed by the first source in
  // SOURCES' order, whichever answers first
  const shown = new Map<CitationSource, CitationHit[]>()
  const rankOf = (source: CitationSource) => SOURCES.indexOf(source)

  const withoutShown = (source: CitationSource, hits: CitationHit[]) => {
    const above = [...shown]
      .filter(([other]) => rankOf(other) < rankOf(source))
      .flatMap(([, listed]) => listed)
    const works = new WorkIndex(above)
    const rest = hits.filter(hit => {
      if (works.find(hit.fields)) return false
      works.add(hit)
      return true
    })
    shown.set(source, rest)
    // A source below that answered first and lists one of these works again
    // is asked again; one that lists none keeps its rows and the selection
    const below = [...answers.keys()].filter(
      other =>
        rankOf(other) > rankOf(source) &&
        (shown.get(other) ?? []).some(hit => works.find(hit.fields))
    )
    for (const other of below) {
      answers.delete(other)
      shown.delete(other)
    }
    return { rest, askAgain: below.length > 0 }
  }

  const createSource =
    (
      source: CitationSource,
      search: (
        query: string,
        signal: AbortSignal
      ) => CitationHit[] | undefined | Promise<CitationHit[] | undefined>
    ): CompletionSource =>
    async context => {
      const answer = answers.get(source)
      if (answer !== undefined) return answer
      const controller = new AbortController()
      // CodeMirror would let an old search finish before it asks again
      context.addEventListener('abort', () => controller.abort(), {
        onDocChange: true,
      })
      const typed = typedAt(context.state, context.pos)
      if (!typed) return null
      const query = typed.text.trim()
      running.get(source)?.abort()
      running.set(source, controller)
      let found
      try {
        found = await search(query, controller.signal)
      } finally {
        if (running.get(source) === controller) running.delete(source)
      }
      if (!found || context.aborted) return null
      const { rest: hits, askAgain } =
        source === 'project'
          ? { rest: found, askAgain: false }
          : withoutShown(
              source,
              found
                .map(comparedToProject)
                .filter(({ projectKey }) => projectKey === undefined)
            )
      const options = hits
        .filter(({ key }) => !typed.otherKeys.includes(key))
        .map(
          (hit): LiveCompletion => ({
            type: 'reference',
            // Not shown; CodeMirror drops a row with the label of the one before
            label: idOf(hit),
            section: sections.get(source),
            hit,
            query,
            ...(source !== 'project'
              ? { apply: citeFromOutside(hit) }
              : isTypst(context.state)
                ? { apply: applyTypstKey(hit.key) }
                : { extend: extendRequiredParameter }),
          })
        )
      const result =
        options.length > 0
          ? { from: typed.from, filter: false, options }
          : null
      answers.set(source, result)
      // The sources below are asked again, without what this one lists
      if (askAgain) window.setTimeout(() => startCompletion(view))
      return result
    }

  // Given by the editor, for the reference managers the user searches
  const searchLive =
    (provider: ReferencesProvider) =>
    async (query: string, signal: AbortSignal) => {
      const metadata = view.state.field(metadataState, false)
      if (!metadata?.searchLiveReferences) return undefined
      const hits = await metadata.searchLiveReferences(provider, query, signal)
      return hits as CitationHit[] | undefined
    }

  const library = createLibrarySearch()
  cancels.push(library.cancel)
  cancels.push(() => {
    running.forEach(controller => controller.abort())
    running.clear()
  })

  return {
    sources: [
      createSource('project', searchProject),
      ...(getReferencesAccess()?.library
        ? [createSource('library', library.search)]
        : []),
      ...PROVIDERS.map(provider =>
        createSource(provider, searchLive(provider))
      ),
    ],
    reset() {
      answers.clear()
      shown.clear()
      cancels.forEach(cancel => cancel())
    },
  }
}

const createLiveMode = (
  view: EditorView,
  { sources, reset } = createSources(view)
): Extension[] => [
  // Merged with upstream's options
  autocompletion({
    override: sources,
    addToOptions: [{ render: renderRow, position: 10 }],
    tooltipClass: () => 'ol-cm-live-search',
    icons: false,
    defaultKeymap: false,
    interactionDelay: 0,
    // What has been found is shown without waiting for the rest
    updateSyncTime: 0,
  }),
  // Nothing is still asked for once the mode has ended
  ViewPlugin.define(() => ({ destroy: reset })),
  // Not a key binding, as upstream's Escape may come first
  EditorView.domEventObservers({
    keydown(event, view) {
      if (event.key === 'Escape') stopLiveSearch(view)
    },
    blur(event, view) {
      stopLiveSearch(view)
    },
  }),
  EditorView.updateListener.of(update => {
    const { view, state, startState, transactions } = update
    if (!isLiveSearch(state)) return
    if (!update.docChanged && !update.selectionSet) return
    reset()
    if (
      !update.docChanged ||
      !isInCite(state) ||
      transactions.some(tr => tr.annotation(pickedCompletion))
    ) {
      stopLiveSearch(view)
    } else if (
      transactions.some(tr => tr.isUserEvent('delete')) &&
      getCompletionTooltip(startState)
    ) {
      // CodeMirror would only ask the sources that had results
      startCompletion(view)
    }
  }),
]

const liveSearchTheme = EditorView.baseTheme({
  '.cm-tooltip.ol-cm-live-search': {
    // Rendered by renderRow instead
    '& .cm-completionLabel, & .ol-cm-completionType': {
      display: 'none',
    },
    '& > ul > li[role="option"]': {
      padding: 'var(--spacing-01) var(--spacing-02)',
    },
    '& mark': {
      padding: 0,
      background: 'none',
      fontWeight: 'bold',
    },
  },
  // More than CodeMirror's 10em, as the rows have two lines
  '.cm-tooltip.cm-tooltip-autocomplete.ol-cm-live-search > ul': {
    maxHeight: '16em',
  },
  '&light .cm-tooltip.ol-cm-live-search mark': {
    color: '#1e6b94',
  },
  '&dark .cm-tooltip.ol-cm-live-search mark': {
    color: '#89cfe9',
  },
  '.ol-cm-live-search-heading': {
    display: 'flex',
    alignItems: 'center',
    gap: 'var(--spacing-02)',
    padding: 'var(--spacing-01) var(--spacing-02)',
    fontFamily: 'var(--bs-body-font-family)',
    fontSize: 'var(--font-size-02)',
    lineHeight: 'var(--line-height-02)',
    textTransform: 'uppercase',
    '& > span:first-child': {
      flex: 1,
    },
    '& button': {
      display: 'flex',
      padding: 0,
      border: 0,
      background: 'none',
      color: 'inherit',
      cursor: 'pointer',
    },
    '& .material-symbols': {
      fontSize: '16px',
      lineHeight: 1,
    },
  },
  '.ol-cm-live-search-arrows': {
    display: 'flex',
    flexDirection: 'column',
    opacity: 0.6,
    '& button': {
      height: '9px',
      alignItems: 'center',
      overflow: 'hidden',
    },
  },
  '.ol-cm-live-search-row': {
    minWidth: 0,
    '& > div': {
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    },
  },
  '.ol-cm-live-search-key': {
    padding: '0 var(--spacing-02)',
    borderRadius: 'var(--border-radius-base)',
    fontWeight: 'bold',
  },
  '&light .ol-cm-live-search-key': {
    backgroundColor: 'var(--neutral-10)',
  },
  '&light li[aria-selected] .ol-cm-live-search-key': {
    backgroundColor: 'var(--white)',
  },
  '&dark .ol-cm-live-search-key': {
    backgroundColor: 'var(--neutral-70)',
  },
  '.ol-cm-live-search-title': {
    marginLeft: 'var(--spacing-03)',
    fontFamily: 'var(--bs-body-font-family)',
    fontStyle: 'italic',
  },
  '.ol-cm-live-search-details': {
    display: 'block',
    overflow: 'hidden',
    paddingLeft: 'var(--spacing-02)',
    fontFamily: 'var(--bs-body-font-family)',
    opacity: 0.8,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
})

export const liveSearch = (): Extension =>
  getReferencesAccess()?.citeAutocomplete
    ? [
        liveMode.of([]),
        liveSearchTheme,
        Prec.highest(
          keymap.of([
            { key: 'Ctrl-Space', run: toggleLiveSearch },
            { key: 'Alt-Space', run: toggleLiveSearch },
          ])
        ),
      ]
    : []
