import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { closeSearchPanel, searchPanelOpen } from '@codemirror/search'
import OLButton from '@/shared/components/ol/ol-button'
import {
  useCodeMirrorStateContext,
  useCodeMirrorViewContext,
} from '@/features/source-editor/components/codemirror-context'
import { ToolbarLayout } from '@/features/source-editor/components/toolbar/toolbar-layout'
import { usePermissionsContext } from '@/features/ide-react/context/permissions-context'
import { useEditorOpenDocContext } from '@/features/ide-react/context/editor-open-doc-context'
import { parseBibtex } from '@/features/bibtex/bibtex-parser'
import { pickAvailableKey } from '@/features/bibtex/citation-key'
import { postJSON } from '@/infrastructure/fetch-json'
import { debugConsole } from '@/utils/debugging'
import getMeta from '@/utils/meta'
import type { LibraryEntry } from '../../../types'
import {
  AddEntryModal,
  type AddMode,
  AddReferencesButton,
  ImportReferencesModal,
} from '../library/add-references'
import BulkActionsBar, {
  DeleteAndDownload,
} from '../library/bulk-actions-bar'
import EntryCard from '../library/entry-card'
import EntryPreviewPanel from '../library/entry-preview-panel'
import { LibrarySearch } from '../library/library-parts'
import { getProjectEntries } from '../citations/project-entries'
import type { CitationHit } from '../citations/types'
import { downloadBib } from '../shared/bib-file-name'
import { foldLetters } from '../../../shared/fold-letters.mts'
import { escapeLatexValue } from '../../../shared/latex-escape.mts'
import { baseCitationKey } from '../shared/citation-key'
import type { EntryFormValue } from '../shared/entry-form'
import { duplicateKeys, entryProblem } from '../shared/entry-problems'
import { useBibtexLabels } from '../shared/fields'
import { plainText } from '../shared/format'
import type { ParseResult, PastedEntry } from '../shared/pasted-entry'
import { isSameReference } from '../shared/same-reference'
import {
  type BibEntryItem,
  entryFields,
  parseBibEntries,
} from './bib-entries'
import { changedValue } from './changed-value'
import {
  appendEntriesChange,
  deleteEntryChange,
  updateEntryChanges,
} from './edits'
import '../../stylesheets/library.scss'
import '../../stylesheets/bib-editor.scss'

// The list renders this many rows at a time, so a large file stays responsive
const PAGE_SIZE = 200

const MONTH = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)$/i

/** Plain BibTeX text in the notation this editor's fields use. */
const toEditable = (name: string, value: string) =>
  name === 'month' && MONTH.test(value)
    ? `#${value}#`
    : value.replaceAll('#', '##')

function searchTextOf(fields: Record<string, string>, key: string) {
  const text = [
    key,
    fields.author,
    fields.editor,
    fields.title,
    fields.journal,
    fields.journaltitle,
    fields.year,
    fields.date,
  ]
    .map(value => plainText(value))
    .join(' ')
  return foldLetters(text).toLowerCase()
}

/**
 * A value the user wrote with lone special characters escaped. In editable
 * text "##" is a "#" and "#name#" is a macro, which stays as it is.
 */
const escapeField = (name: string, value: string) => {
  // Text at the even places, macros at the odd ones. Read left to right with
  // "##" first, so that the second half of one never opens a macro.
  const parts = ['']
  for (const [token] of value.matchAll(/##|#[^#\s]+#|[^#]+|#/g)) {
    if (/^#[^#]+#$/.test(token)) parts.push(token, '')
    else parts[parts.length - 1] += token
  }
  return parts
    .map((part, index) =>
      index % 2
        ? part
        : escapeLatexValue(name, part.replaceAll('##', '#')).replaceAll(
            '#',
            '##'
          )
    )
    .join('')
}

/** The fields escaped, except those that are the same in `before`. */
const escapeFields = (
  fields: Record<string, string>,
  before: Record<string, string> = {}
) =>
  Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [
      name,
      value === before[name] ? value : escapeField(name, value),
    ])
  )

function downloadFileName(openDocName: string | null | undefined) {
  return (openDocName ?? '').split('/').pop() || 'references.bib'
}

const baseName = (path: string | null | undefined) =>
  (path ?? '').split('/').pop() ?? ''

/** An entry of the file, as the Library's components take it. */
const toCard = ({ entry }: BibEntryItem, fields: Record<string, string>) =>
  ({
    id: entry.id,
    source: 'manual',
    type: entry.type,
    key: entry.key,
    fields,
    createdAt: '',
    updatedAt: '',
  }) satisfies LibraryEntry

/** The visual mode of .bib files: the Library's list and panel for one file. */
export default function BibEditor() {
  const { t } = useTranslation()
  const labels = useBibtexLabels()
  const state = useCodeMirrorStateContext()
  const view = useCodeMirrorViewContext()
  const permissions = usePermissionsContext()
  const { openDocName } = useEditorOpenDocContext()
  const fileName = baseName(openDocName)
  const canEdit =
    !state.readOnly && (permissions.write || permissions.trackedWrite)
  const libraryOn = Boolean(getMeta('ol-ExposedSettings').references?.library)

  const doc = state.doc
  const text = useMemo(() => doc.toString(), [doc])
  const items = useMemo(() => parseBibEntries(text), [text])
  const cards = useMemo(
    () => items.map(item => toCard(item, entryFields(item.entry))),
    [items]
  )
  const searchable = useMemo(
    () => cards.map(({ fields, key }) => searchTextOf(fields, key)),
    [cards]
  )
  const takenKeys = useMemo(() => cards.map(({ key }) => key), [cards])
  const duplicates = useMemo(() => duplicateKeys(takenKeys), [takenKeys])

  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  // `panel` stays the same while the key, and so the id, of an entry is edited
  const [opened, setOpened] = useState({ id: null as string | null, panel: 0 })
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [adding, setAdding] = useState<'paste' | 'manual' | null>(null)
  const [projectEntries, setProjectEntries] = useState<CitationHit[]>([])
  const searchRef = useRef<HTMLInputElement>(null)

  // Edits that cannot be saved yet keep their panel open
  const invalidDraft = useRef(false)
  const open = (id: string | null) => {
    if (invalidDraft.current) return
    setOpened(({ panel }) => ({ id, panel: panel + 1 }))
  }
  const close = useCallback(
    () => setOpened(({ panel }) => ({ id: null, panel })),
    []
  )
  const closePanel = useCallback(() => {
    if (!invalidDraft.current) close()
  }, [close])

  // The toolbar's search button opens the code view's search, which is hidden
  const searchOpen = searchPanelOpen(state)
  useEffect(() => {
    if (!searchOpen) return
    closeSearchPanel(view)
    searchRef.current?.focus()
  }, [searchOpen, view])

  const filtered = useMemo(() => {
    const words = foldLetters(query)
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
    return cards.filter((_, index) =>
      words.every(word => searchable[index].includes(word))
    )
  }, [cards, searchable, query])
  const checkedIds = filtered
    .map(({ id }) => id)
    .filter(id => selected.has(id))

  const openIndex = cards.findIndex(({ id }) => id === opened.id)
  const openCard = openIndex === -1 ? null : cards[openIndex]
  const openPosition = openCard ? filtered.indexOf(openCard) : -1
  const otherKeys = useMemo(
    () => takenKeys.filter((_, index) => index !== openIndex),
    [takenKeys, openIndex]
  )

  const missingFields = (index: number) =>
    items[index].entry
      .getMissingFieldGroups()
      .map(group => group.map(labels.field).join(' / '))

  const problemOf = (index: number) =>
    entryProblem(t, duplicates.has(takenKeys[index]), missingFields(index))

  const toggle = (id: string) =>
    setSelected(previous => {
      const next = new Set(previous)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const saveEntry = async (
    { id }: LibraryEntry,
    value: EntryFormValue,
    before: EntryFormValue
  ) => {
    const index = cards.findIndex(card => card.id === id)
    if (!canEdit || index === -1) return
    const item = items[index]
    const next = changedValue(
      { ...value, fields: escapeFields(value.fields, before.fields) },
      before,
      cards[index]
    )
    const changes = updateEntryChanges(text, item, next)
    if (changes.length === 0) return
    view.dispatch({ changes })
    // Entries before this one keep their occurrence numbers, so the new id is known
    const occurrence = items.filter(
      other => other.from < item.from && other.entry.key === next.key
    ).length
    setOpened(current =>
      current.id === id
        ? { ...current, id: `${next.key}#${occurrence}` }
        : current
    )
  }

  const deleteEntries = (ids: string[]) => {
    if (!canEdit || ids.length === 0) return
    view.dispatch({
      changes: items
        .filter(({ entry }) => ids.includes(entry.id))
        .map(item => deleteEntryChange(text, item)),
    })
    // The ids of entries with the same key move up, so none is kept
    setSelected(new Set())
    if (opened.id !== null && ids.includes(opened.id)) close()
  }

  const startAdding = (mode: AddMode) => {
    if (mode === 'upload') return
    setAdding(mode)
    // The entries of the project's other .bib files
    setProjectEntries(getProjectEntries())
  }

  const isPresent = ({ key, fields }: PastedEntry) =>
    [...cards, ...projectEntries].some(
      other =>
        (key !== '' && other.key === key) ||
        isSameReference(fields, other.fields)
    )

  const addEntries = async (entries: PastedEntry[]) => {
    if (!canEdit) return
    const taken = [...takenKeys]
    const named = entries.map(entry => {
      const key =
        entry.key ||
        pickAvailableKey(baseCitationKey(entry.fields) || 'ref', taken)
      taken.push(key)
      return { ...entry, key, fields: escapeFields(entry.fields) }
    })
    const change = appendEntriesChange(text, named)
    if (change) view.dispatch({ changes: [change] })
  }

  const download = (ids: string[]) => {
    const chosen = items.filter(({ entry }) => ids.includes(entry.id))
    const content =
      chosen
        .map(({ from, to }) => text.slice(from, to))
        .join('\n\n') + '\n'
    downloadBib(content, chosen.map(({ entry }) => entry.key))
  }

  const parsePaste = async (input: string): Promise<ParseResult> => {
    const local = parseBibtex(input)
    const entries = local.entries.map(entry => ({
      type: entry.type,
      key: entry.key,
      fields: entryFields(entry),
    }))
    if (!libraryOn || local.junk.trim() === '') {
      return {
        entries,
        errors:
          local.junk.trim() === '' ? [] : [t('bib_paste_junk')],
      }
    }
    // Free text that is not BibTeX may be DOIs, which the server resolves
    const response = await postJSON<{
      entries: { type: string; key: string; fields: Record<string, string> }[]
      errors: { input: string }[]
    }>('/library/references/parse', { body: { text: input } })
    return {
      entries: response.entries.map(entry => ({
        ...entry,
        fields: Object.fromEntries(
          Object.entries(entry.fields).map(([name, value]) => [
            name,
            toEditable(name, value),
          ])
        ),
      })),
      errors: response.errors.map(({ input }) =>
        t('reference_not_found', { reference: input })
      ),
    }
  }

  const errorMessage = () => t('generic_something_went_wrong')
  const searchLabel = t('search_file_name', { fileName })

  return (
    <div className="bib-editor">
      <ToolbarLayout className="ol-cm-toolbar toolbar-editor bib-editor-toolbar">
        <ToolbarLayout.Left canEdit={canEdit} />
        <ToolbarLayout.Right canSearchInFile />
      </ToolbarLayout>

      <div className="bib-editor-actions">
        <LibrarySearch
          value={query}
          onChange={setQuery}
          label={searchLabel}
          placeholder={searchLabel}
          size="sm"
          inputRef={searchRef}
        />
        <AddReferencesButton
          onChoose={startAdding}
          canUpload={false}
          size="sm"
          disabled={!canEdit}
        />
      </div>

      <BulkActionsBar
        checkedCount={checkedIds.length}
        totalCount={filtered.length}
        onCheckAll={() =>
          setSelected(
            checkedIds.length === filtered.length
              ? new Set()
              : new Set(filtered.map(({ id }) => id))
          )
        }
        onClear={() => setSelected(new Set())}
      >
        <DeleteAndDownload
          deleteProps={{
            disabled: !canEdit,
            onClick: () => deleteEntries(checkedIds),
          }}
          downloadProps={{ onClick: () => download(checkedIds) }}
        />
      </BulkActionsBar>

      <div className="bib-editor-body">
        <div className="bib-editor-list">
          <div className="bibtex-entry-list-body" role="list">
            {filtered.slice(0, limit).map(card => (
              <div
                key={card.id}
                className="bibtex-entry-card-row"
                role="listitem"
              >
                <EntryCard
                  entry={card}
                  query={query}
                  checked={selected.has(card.id)}
                  previewing={card.id === opened.id}
                  problem={problemOf(cards.indexOf(card))}
                  onCheck={() => toggle(card.id)}
                  onOpen={() => open(card.id)}
                />
              </div>
            ))}
          </div>
          {query && filtered.length === 0 && (
            <p className="library-footer">
              {t('no_results_for_query', { query })}
            </p>
          )}
          {filtered.length > limit && (
            <div className="library-footer">
              <OLButton
                variant="link"
                onClick={() => setLimit(limit + PAGE_SIZE)}
              >
                {t('show_more')}
              </OLButton>
            </div>
          )}
        </div>

        <EntryPreviewPanel
          entry={openCard}
          entryKey={opened.panel}
          invalidDraft={invalidDraft}
          readOnly={!canEdit}
          takenKeys={otherKeys}
          missingFields={openCard ? missingFields(openIndex) : []}
          hasPrev={openPosition > 0}
          hasNext={openPosition !== -1 && openPosition < filtered.length - 1}
          onPrev={() => open(filtered[openPosition - 1].id)}
          onNext={() => open(filtered[openPosition + 1].id)}
          onClose={closePanel}
          onSave={saveEntry}
          onDelete={({ id }) => deleteEntries([id])}
          downloadProps={{
            as: 'button',
            onClick: () => openCard && download([openCard.id]),
          }}
          errorMessage={errorMessage}
        />
      </div>

      <AddEntryModal
        show={adding === 'manual'}
        takenKeys={takenKeys}
        isPresent={isPresent}
        presentLabel={t('already_in_your_project')}
        onHide={() => setAdding(null)}
        onSave={addEntries}
        errorMessage={errorMessage}
      />
      <ImportReferencesModal
        show={adding === 'paste'}
        isPresent={isPresent}
        presentLabel={t('already_in_your_project')}
        onParse={parsePaste}
        onHide={() => setAdding(null)}
        onSave={addEntries}
        errorMessage={errorMessage}
      />
    </div>
  )
}
