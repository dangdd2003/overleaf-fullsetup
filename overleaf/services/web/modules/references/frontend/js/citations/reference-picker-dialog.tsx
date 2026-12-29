import {
  FC,
  Fragment,
  KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { EditorView } from '@codemirror/view'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import OLTag from '@/shared/components/ol/ol-tag'
import MaterialIcon from '@/shared/components/material-icon'
import { useFeatureFlag } from '@/shared/context/split-test-context'
import LibraryLoadError, { noRowsMessage } from '../providers/library-load-error'
import { addReferenceToProject, showAddedToast } from './add-reference'
import { citeTargetAt, insertKeys } from './cite-target'
import { addReferences, typstCitations } from '@/features/source-editor/languages/typst/commands'
import { isTypst } from '@/features/source-editor/languages/typst/state'
import { highlightSegments, journalOf, yearOf } from './match'
import {
  moveActive,
  PickerSelection,
  removeSelection,
  toggleSelection,
} from './picker-state'
import {
  comparedToProject,
  searchProject,
  withoutRepeats,
} from './project-entries'
import { createLibrarySearch, createLiveSearch } from './search'
import type { ReferencesProvider } from '../../../types'
import { type CitationHit, type CitationSource, idOf } from './types'
import '../../stylesheets/reference-picker.scss'

type OutsideSource = Exclude<CitationSource, 'project'>

/** What a place outside the project has answered, or is doing. */
type SourceResult = { hits: CitationHit[]; waiting?: boolean; error?: unknown }

const Highlighted: FC<{ text: string; query: string }> = ({ text, query }) => (
  <>
    {highlightSegments(text, query).map((segment, index) =>
      segment.highlighted ? (
        <mark key={index}>{segment.text}</mark>
      ) : (
        segment.text
      )
    )}
  </>
)

export default function ReferencePickerDialog({
  view,
  providers,
  includeLibrary,
  isProjectKey,
  indexed,
  onClose,
}: {
  view: EditorView
  // Reference managers to search live
  providers: ReferencesProvider[]
  includeLibrary: boolean
  isProjectKey: (text: string) => boolean
  // Changes when the project's entries do
  indexed: number
  onClose: () => void
}) {
  const { t } = useTranslation()
  const themed = useFeatureFlag('themed-modals')
  const [initialTarget] = useState(() => citeTargetAt(view.state, isProjectKey))
  const initialSelection = useMemo<PickerSelection>(
    () =>
      (initialTarget?.keys ?? []).map(key => ({
        source: 'project',
        key,
        fields: {},
      })),
    [initialTarget]
  )
  const [query, setQuery] = useState(initialTarget?.typed ?? '')
  const [results, setResults] = useState<
    Partial<Record<OutsideSource, SourceResult>>
  >({})
  const [selection, setSelection] = useState(initialSelection)
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const rowRefs = useRef<(HTMLLIElement | null)[]>([])
  const [searches] = useState(() => ({
    library: includeLibrary ? createLibrarySearch() : null,
    live: providers.map(provider => ({
      provider,
      ...createLiveSearch(provider),
    })),
  }))

  // Each place is shown as soon as it answers, whatever the others do
  useEffect(() => {
    let current = true
    const show = (source: OutsideSource, result: Partial<SourceResult>) =>
      setResults(previous => ({
        ...previous,
        [source]: { hits: previous[source]?.hits ?? [], ...result },
      }))
    setActive(0)
    searches.library?.search(query).then(hits => {
      if (current && hits) show('library', { hits })
    })
    for (const { provider, peek, search } of searches.live) {
      const known = peek(query)
      show(provider, known ?? { waiting: true })
      if (known) continue
      search(query).then(result => {
        if (current && result) show(provider, result)
      })
    }
    return () => {
      current = false
      searches.library?.cancel()
      searches.live.forEach(({ cancel }) => cancel())
    }
  }, [query, searches])

  const groups = useMemo(() => {
    const outside = [
      ...(includeLibrary ? (['library'] as const) : []),
      ...providers,
    ]
    const lists = withoutRepeats(
      outside.map(source => results[source]?.hits ?? [])
    )
    const all: (SourceResult & { source: CitationSource })[] = [
      { source: 'project', hits: searchProject(query) },
      ...outside.map((source, index) => ({
        ...results[source],
        source,
        // A work the project has is only listed under the project, as in
        // the completion popup
        hits: lists[index]
          .map(comparedToProject)
          .filter(({ projectKey }) => projectKey === undefined),
      })),
    ]
    return all
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, results, includeLibrary, providers, indexed])
  const rows = groups.flatMap(({ hits }) => hits)

  const close = useCallback(() => {
    onClose()
    view.focus()
  }, [onClose, view])

  const insert = useCallback(async () => {
    if (busy) return
    setBusy(true)
    const chosen = new Set<string>()
    const added: Parameters<typeof showAddedToast>[0] = []
    for (const selected of selection) {
      // Compared again: the ones before it are in the project now
      const hit =
        selected.source === 'project' ? selected : comparedToProject(selected)
      const projectKey = hit.source === 'project' ? hit.key : hit.projectKey
      if (projectKey !== undefined) {
        chosen.add(projectKey)
        continue
      }
      const result = await addReferenceToProject(hit)
      if (!result) {
        // The ones before it are in the project already
        showAddedToast(added)
        setBusy(false)
        return
      }
      if (result.added) added.push({ source: hit.source, path: result.path })
      chosen.add(result.key)
    }
    showAddedToast(added)
    const keys = [...chosen]
    // Read again: others may have edited the document meanwhile
    const target = citeTargetAt(view.state, isProjectKey)
    if (target) {
      view.dispatch(insertKeys(view.state, target, keys))
    } else if (keys.length > 0) {
      view.dispatch(
        isTypst(view.state)
          ? addReferences(view.state, typstCitations(keys))
          : view.state.replaceSelection(`\\cite{${keys.join(', ')}}`)
      )
    }
    close()
  }, [busy, close, isProjectKey, selection, view])

  const focusRow = (index: number) => {
    setActive(index)
    rowRefs.current[index]?.focus()
  }

  const handleInputKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' && rows.length > 0) {
      event.preventDefault()
      focusRow(0)
    } else if (event.key === 'Enter' && selection.length > 0) {
      event.preventDefault()
      insert()
    }
  }

  const handleRowKeyDown = (event: KeyboardEvent, index: number) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        focusRow(moveActive(index, 1, rows.length))
        break
      case 'ArrowUp':
        event.preventDefault()
        if (index === 0) {
          inputRef.current?.focus()
        } else {
          focusRow(index - 1)
        }
        break
      case ' ':
        event.preventDefault()
        setSelection(current => toggleSelection(current, rows[index]))
        break
      case 'Enter':
        event.preventDefault()
        insert()
        break
    }
  }

  const headings: Record<CitationSource, string> = {
    project: t('from_your_project'),
    library: t('cite_from_my_library'),
    zotero: t('cite_from_zotero'),
    mendeley: t('cite_from_mendeley'),
  }
  const showHeadings = includeLibrary || providers.length > 0
  const title = showHeadings
    ? t('search_references_and_other_sources')
    : t('search_references')

  return (
    <OLModal show onHide={close} size="lg" themed={themed}>
      <OLModalHeader>
        <OLModalTitle>{title}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody className="references-search-modal">
        <OLFormGroup>
          <OLFormControl
            ref={inputRef}
            type="search"
            // eslint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
            value={query}
            placeholder={t('search_by_citekey_author_year_title')}
            aria-label={title}
            prepend={<MaterialIcon type="search" />}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
          />
        </OLFormGroup>
        {selection.length > 0 && (
          <div className="references-search-selected-keys">
            {selection.map(hit => (
              <OLTag
                key={idOf(hit)}
                closeBtnProps={{
                  'aria-label': t('remove'),
                  onClick: () =>
                    setSelection(current => removeSelection(current, hit)),
                }}
              >
                {hit.projectKey ?? hit.key}
              </OLTag>
            ))}
          </div>
        )}
        <div className="search-results">
          <ul
            className="list-unstyled search-results-scroll-container"
            role="listbox"
            aria-label={t('references')}
            aria-multiselectable
          >
            {groups.map(({ source, hits, waiting, error }) => {
              const provider = providers.find(name => name === source)
              // Set by the first search
              const result = provider && results[provider]
              return (
                <Fragment key={source}>
                  {showHeadings && (hits.length > 0 || provider) ? (
                    <li className="references-search-source" role="presentation">
                      {headings[source]}
                      {waiting && <OLSpinner size="sm" />}
                    </li>
                  ) : null}
                  {hits.map(hit => {
                    const index = rows.indexOf(hit)
                    return (
                      <ReferenceRow
                        key={idOf(hit)}
                        hit={hit}
                        query={query}
                        selected={selection.some(
                          item => idOf(item) === idOf(hit)
                        )}
                        tabIndex={index === active ? 0 : -1}
                        rowRef={element => {
                          rowRefs.current[index] = element
                        }}
                        onClick={() => {
                          setActive(index)
                          setSelection(current => toggleSelection(current, hit))
                        }}
                        onKeyDown={event => handleRowKeyDown(event, index)}
                      />
                    )
                  })}
                  {provider && error ? (
                    <li role="presentation">
                      <LibraryLoadError provider={provider} error={error} />
                    </li>
                  ) : null}
                  {result && hits.length === 0 && !waiting && !error && (
                    <li
                      className="references-search-present px-3"
                      role="presentation"
                    >
                      {noRowsMessage(t, query, result.hits.length)}
                    </li>
                  )}
                </Fragment>
              )
            })}
          </ul>
          {rows.length === 0 && providers.length === 0 && (
            <div className="no-results-message">{t('no_references_found')}</div>
          )}
        </div>
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={close}>
          {t('cancel')}
        </OLButton>
        <OLButton
          variant="primary"
          disabled={
            busy || (selection.length === 0 && initialSelection.length === 0)
          }
          isLoading={busy}
          onClick={insert}
        >
          {initialSelection.length > 0 ? t('search_replace') : t('insert')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}

function ReferenceRow({
  hit,
  query,
  selected,
  tabIndex,
  rowRef,
  onClick,
  onKeyDown,
}: {
  hit: CitationHit
  query: string
  selected: boolean
  tabIndex: number
  rowRef: (element: HTMLLIElement | null) => void
  onClick: () => void
  onKeyDown: (event: KeyboardEvent) => void
}) {
  const { fields } = hit
  const details = [
    fields.author || fields.editor || '',
    journalOf(fields),
    yearOf(fields),
  ].filter(Boolean)
  return (
      <li
        ref={rowRef}
        role="option"
        aria-selected={selected}
        tabIndex={tabIndex}
        className={
          selected
            ? 'search-result-hit selected-search-result-hit'
            : 'search-result-hit'
        }
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        <div className="d-flex justify-content-between gap-3">
          <span className="hit-title">
            <Highlighted text={fields.title ?? ''} query={query} />
          </span>
          <span>
            <Highlighted text={hit.projectKey ?? hit.key} query={query} />
          </span>
        </div>
        <div>
          {details.map((detail, index) => (
            <span key={index}>
              {index > 0 && ' — '}
              <Highlighted text={detail} query={query} />
            </span>
          ))}
        </div>
      </li>
  )
}
