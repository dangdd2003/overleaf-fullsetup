import { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import getMeta from '@/utils/meta'
import { FetchError } from '@/infrastructure/fetch-json'
import DefaultNavbar from '@/shared/components/navbar/default-navbar'
import Footer from '@/shared/components/footer/footer'
import SystemMessages from '@/shared/components/system-messages'
import MaterialIcon from '@/shared/components/material-icon'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLCol from '@/shared/components/ol/ol-col'
import OLRow from '@/shared/components/ol/ol-row'
import { OLToast } from '@/shared/components/ol/ol-toast'
import { OLToastContainer } from '@/shared/components/ol/ol-toast-container'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import SidebarDsNav from '@/features/project-list/components/sidebar/sidebar-ds-nav'
import TrashPageTabs from '@/features/project-list/components/trash/trash-page-tabs'
import NavigationDropdown from '@/features/project-list/components/dropdown/navigation-dropdown'
import { useActiveOverallTheme } from '@/shared/hooks/use-active-overall-theme'
import overleafLogo from '@/shared/svgs/overleaf-a-ds-solution-mallard.svg'
import overleafLogoDark from '@/shared/svgs/overleaf-a-ds-solution-mallard-dark.svg'
import { matchesQuery } from '../citations/match'
import { downloadBib } from '../shared/bib-file-name'
import { baseCitationKey } from '../shared/citation-key'
import { generateCitationKey } from '../../../shared/generated-key.mts'
import {
  duplicateKeys,
  entryProblem,
  missingFieldGroups,
} from '../shared/entry-problems'
import { useBibtexLabels } from '../shared/fields'
import type { PastedEntry } from '../shared/pasted-entry'
import type { LibraryEntry } from '../../../types'
import {
  AddEntryModal,
  AddMode,
  AddReferencesButton,
  ImportReferencesModal,
} from './add-references'
import { libraryApi } from './api'
import BulkActionsBar, { DeleteAndDownload } from './bulk-actions-bar'
import EntryCard from './entry-card'
import EntryPreviewPanel from './entry-preview-panel'
import { isLibraryFull, libraryErrorMessage, megabytes } from './errors'
import {
  EmptyLibrary,
  EmptyTrash,
  LibraryInfoLink,
  LibrarySearch,
  NoResults,
} from './library-parts'
import { LibraryFullNotification, StorageUsageBar } from './storage-usage'
import SyncSettingsModal from './sync-settings-modal'
import {
  SyncButton,
  SyncSettingsMenu,
  SyncStatusBadges,
} from './sync-status'
import { useLibrary } from './use-library'
import '../../stylesheets/library.scss'

const PAGE_SIZE = 100

type Uploaded = Awaited<ReturnType<typeof libraryApi.parse>>

export default function LibraryPage({ trashed }: { trashed: boolean }) {
  const { t } = useTranslation()
  const labels = useBibtexLabels()
  const { list, failed, sync, reload, watchSync } = useLibrary(trashed)
  const [query, setQuery] = useState('')
  const [visible, setVisible] = useState(PAGE_SIZE)
  const [selected, setSelected] = useState(new Set<string>())
  const [previewId, setPreviewId] = useState<string | null>(null)
  const invalidDraft = useRef(false)
  const [adding, setAdding] = useState<'paste' | 'manual' | null>(null)
  const [uploaded, setUploaded] = useState<Uploaded | null>(null)
  const [showSyncSettings, setShowSyncSettings] = useState(false)
  const [deleting, setDeleting] = useState<LibraryEntry[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refused, setRefused] = useState(false)
  const [skippedSynced, setSkippedSynced] = useState(0)
  const [toasts, setToasts] = useState<{ id: number; count: number }[]>([])
  const toastId = useRef(0)
  const fileInput = useRef<HTMLInputElement>(null)

  const all = useMemo(() => list?.entries ?? [], [list])
  const entries = useMemo(
    () => all.filter(entry => matchesQuery(entry, query)),
    [all, query]
  )
  const takenKeys = useMemo(() => all.map(({ key }) => key), [all])
  // Checked as in the .bib editor: warned about, never changed
  const duplicates = useMemo(
    () => (trashed ? new Set<string>() : duplicateKeys(takenKeys)),
    [trashed, takenKeys]
  )
  const missingFields = (entry: LibraryEntry) =>
    trashed
      ? []
      : missingFieldGroups(entry.type, entry.fields).map(group =>
          group.map(labels.field).join(' / ')
        )
  const checkedEntries = entries.filter(({ id }) => selected.has(id))
  const previewIndex = entries.findIndex(({ id }) => id === previewId)
  // A search that leaves the open reference out keeps its panel, and its edits
  const previewing = all.find(({ id }) => id === previewId) ?? null

  const otherKeys = useMemo(
    () => all.filter(({ id }) => id !== previewId).map(({ key }) => key),
    [all, previewId]
  )

  const errorMessage = useCallback(
    (err: unknown) => libraryErrorMessage(err, t, list?.limitBytes),
    [t, list?.limitBytes]
  )

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      return true
    } catch (err) {
      if (isLibraryFull(err)) setRefused(true)
      else setError(errorMessage(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const forget = (removed: LibraryEntry[]) => {
    const ids = new Set(removed.map(({ id }) => id))
    setSelected(current => new Set([...current].filter(id => !ids.has(id))))
    if (previewId && ids.has(previewId)) setPreviewId(null)
    setRefused(false)
  }

  const addEntries = async (added: PastedEntry[]) => {
    const result = await libraryApi.add(added).catch(err => {
      setRefused(isLibraryFull(err))
      throw err
    })
    setRefused(false)
    await reload()
    const last = result.entries[result.entries.length - 1]
    if (last) openPreview(last.id)
  }

  // Whether the Library has the same paper is asked of the server, once for
  // each reference, a few at a time while one is typed
  const [matches, setMatches] = useState(new Map<string, boolean>())
  const pendingMatches = useRef(new Map<string, PastedEntry>())
  const askingMatches = useRef(new Set<string>())
  const matchTimer = useRef<number | null>(null)
  // Asked again once the Library changes
  useEffect(() => {
    setMatches(new Map())
  }, [all])

  const askMatches = () => {
    matchTimer.current = null
    const batch = [...pendingMatches.current]
    pendingMatches.current.clear()
    batch.forEach(([signature]) => askingMatches.current.add(signature))
    libraryApi
      .match(batch.map(([, entry]) => entry))
      .then(({ matches: found = [] }) =>
        setMatches(current => {
          const next = new Map(current)
          batch.forEach(([signature], i) =>
            next.set(signature, found[i] ?? false)
          )
          return next
        })
      )
      .catch(() => {})
      .finally(() =>
        batch.forEach(([signature]) => askingMatches.current.delete(signature))
      )
  }

  const isPresent = (entry: PastedEntry) => {
    if (entry.key !== '' && takenKeys.includes(entry.key)) return true
    const { doi, author, title, year, date } = entry.fields
    const signature = JSON.stringify([doi, author, title, year, date])
    const known = matches.get(signature)
    if (
      known === undefined &&
      !pendingMatches.current.has(signature) &&
      !askingMatches.current.has(signature)
    ) {
      pendingMatches.current.set(signature, entry)
      matchTimer.current ??= window.setTimeout(askMatches, 300)
    }
    return known ?? false
  }

  // Shows the keys the Library will give: a blank one is generated
  const parse = async (text: string) => {
    const result = await libraryApi.parse(text)
    const taken = new Set(takenKeys)
    const entries = result.entries.map(entry => {
      if (entry.key) return entry
      const key = generateCitationKey(
        baseCitationKey(entry.fields),
        entry.type,
        entry.fields,
        taken
      )
      taken.add(key)
      return { ...entry, key }
    })
    return { ...result, entries }
  }

  const chooseAdd = (mode: AddMode) => {
    if (mode === 'upload') fileInput.current?.click()
    else setAdding(mode)
  }

  const upload = async (file: File) => {
    setError(null)
    try {
      setUploaded(await parse(await file.text()))
      setAdding('paste')
    } catch (err) {
      // A file too large to even be sent is also too large to be stored
      const full =
        err instanceof FetchError &&
        err.response?.status === 413 &&
        file.size > (list?.limitBytes ?? Infinity)
      setError(
        full
          ? t('library_size_limit_reached', {
              limit: megabytes(list?.limitBytes ?? 0),
            })
          : errorMessage(err)
      )
    }
  }

  // Synced entries are removed in the reference manager, not here
  const moveToTrash = async (chosen: LibraryEntry[]) => {
    const manual = chosen.filter(({ source }) => source === 'manual')
    setSkippedSynced(chosen.length - manual.length)
    if (manual.length === 0) return
    const done = await run(() =>
      libraryApi.trash(manual.map(({ id }) => id))
    )
    if (!done) return
    forget(manual)
    await reload()
    toastId.current += 1
    setToasts(current => [
      ...current,
      { id: toastId.current, count: manual.length },
    ])
  }

  const restore = async (chosen: LibraryEntry[]) => {
    if (await run(() => libraryApi.restore(chosen.map(({ id }) => id)))) {
      forget(chosen)
      await reload()
    }
  }

  const removeForGood = async () => {
    if (!deleting) return
    const chosen = deleting
    if (await run(() => libraryApi.remove(chosen.map(({ id }) => id)))) {
      forget(chosen)
      await reload()
    }
    setDeleting(null)
  }

  const deleteEntries = (chosen: LibraryEntry[]) =>
    trashed ? setDeleting(chosen) : moveToTrash(chosen)

  const download = (chosen: LibraryEntry[]) =>
    run(async () => {
      const text = await libraryApi.export(chosen.map(({ id }) => id))
      downloadBib(text, chosen.map(({ key }) => key))
    })

  const toggle = (entry: LibraryEntry) => {
    const next = new Set(selected)
    if (next.has(entry.id)) next.delete(entry.id)
    else next.add(entry.id)
    setSelected(next)
  }

  // Edits that cannot be saved yet keep their panel open
  const openPreview = (id: string) => {
    if (!invalidDraft.current) setPreviewId(id)
  }

  const closePreview = useCallback(() => {
    if (invalidDraft.current) return
    if (previewId) {
      document.getElementById(`bibtex-entry-card-${previewId}`)?.focus()
    }
    setPreviewId(null)
  }, [previewId])

  const movePreview = (step: number) => {
    const next = entries[previewIndex + step]
    if (!next || invalidDraft.current) return
    if (previewIndex + step >= visible) setVisible(visible + PAGE_SIZE)
    setPreviewId(next.id)
  }

  // Chosen here, as languages with one plural form would always name one reference
  const deletingMany = (deleting?.length ?? 0) > 1

  const heading = trashed ? t('trash_page_title') : t('library')
  const empty = list !== null && entries.length === 0

  return (
    <Shell trashed={trashed}>
      <main
        id="main-content"
        aria-labelledby="library-heading"
        className="library-page-main"
      >
        <div className="mt-1 d-md-none">
          <div role="toolbar" className="projects-toolbar" aria-label={heading}>
            <div className="library-heading-row d-flex align-items-center">
              <NavigationDropdown activePage="library" trashActive={trashed} />
              {!trashed && <LibraryInfoLink />}
              {!trashed && <SyncStatusBadges sync={sync} mobile />}
              {!trashed && <StorageUsageBar list={list} />}
            </div>
          </div>
        </div>

        <div className="d-flex flex-column library-toolbar">
          <div className="project-list-header-row library-heading-row">
            <h1
              id="library-heading"
              className="project-list-title text-truncate d-none d-md-block mb-0"
            >
              {heading}
            </h1>
            {!trashed && <LibraryInfoLink />}
            {!trashed && <SyncStatusBadges sync={sync} />}
            {!trashed && <StorageUsageBar list={list} />}
          </div>
          {trashed && (
            <TrashPageTabs
              activeTab="references"
              referencesCount={list?.entries.length}
            />
          )}
          {trashed && all.length > 0 && (
            <OLRow>
              <OLCol md={8} lg={7}>
                <LibrarySearch
                  value={query}
                  onChange={setQuery}
                  label={t('search_in_trashed_references')}
                />
              </OLCol>
            </OLRow>
          )}
          {!trashed && (
            <div className="library-toolbar-actions">
              <LibrarySearch
                value={query}
                onChange={setQuery}
                label={t('search_in_library')}
              />
              <div className="library-toolbar-buttons">
                <SyncButton
                  sync={sync}
                  onSync={() =>
                    libraryApi
                      .startSync(true)
                      .then(watchSync)
                      .catch(err => setError(errorMessage(err)))
                  }
                />
                <SyncSettingsMenu
                  sync={sync}
                  onOpenSettings={() => setShowSyncSettings(true)}
                />
                <AddReferencesButton onChoose={chooseAdd} />
              </div>
            </div>
          )}
        </div>

        <div className="library-body-row">
          <div className="library-list-pane">
            {trashed && all.length > 0 && (
              <div className="library-trash-notification">
                <Notification
                  type="info"
                  content={t('references_permanently_deleted_after_30_days')}
                />
              </div>
            )}
            <LibraryFullNotification
              list={list}
              sync={sync}
              refused={refused}
            />
            {error && (
              <div className="library-notification">
                <Notification
                  type="error"
                  isDismissible
                  onDismiss={() => setError(null)}
                  content={error}
                />
              </div>
            )}
            {skippedSynced > 0 && (
              <div className="library-notification">
                <Notification
                  type="info"
                  ariaLive="polite"
                  isDismissible
                  onDismiss={() => setSkippedSynced(0)}
                  content={t('synced_references_not_moved_to_trash', {
                    count: skippedSynced,
                  })}
                />
              </div>
            )}
            {failed && (
              <div className="library-notification">
                <Notification
                  type="error"
                  content={t('error_loading_references')}
                />
              </div>
            )}
            {!list && !failed && (
              <p className="library-footer">{t('loading_references')}…</p>
            )}

            {empty &&
              (query ? (
                <NoResults
                  query={query}
                  trashed={trashed}
                  onClear={() => setQuery('')}
                />
              ) : trashed ? (
                <EmptyTrash />
              ) : (
                <EmptyLibrary onChoose={chooseAdd} />
              ))}

            {entries.length > 0 && (
              <>
                <BulkActionsBar
                  checkedCount={checkedEntries.length}
                  totalCount={entries.length}
                  onCheckAll={() =>
                    setSelected(
                      checkedEntries.length === entries.length
                        ? new Set()
                        : new Set(entries.map(({ id }) => id))
                    )
                  }
                  onClear={() => setSelected(new Set())}
                >
                  {trashed ? (
                    <>
                      <OLButton
                        variant="ghost"
                        size="sm"
                        className="library-bulk-actions-restore-btn"
                        aria-label={t('restore')}
                        leadingIcon="undo"
                        disabled={busy}
                        onClick={() => restore(checkedEntries)}
                      >
                        <span className="bibtex-bulk-actions-btn-label">
                          {t('restore')}
                        </span>
                      </OLButton>
                      <OLButton
                        variant="ghost"
                        size="sm"
                        className="library-bulk-actions-delete-btn"
                        aria-label={t('delete_permanently')}
                        leadingIcon={<MaterialIcon type="delete" unfilled />}
                        disabled={busy}
                        onClick={() => setDeleting(checkedEntries)}
                      >
                        <span className="bibtex-bulk-actions-btn-label">
                          {t('delete_permanently')}
                        </span>
                      </OLButton>
                    </>
                  ) : (
                    <DeleteAndDownload
                      deleteProps={{
                        disabled: busy,
                        onClick: () => moveToTrash(checkedEntries),
                      }}
                      downloadProps={{
                        disabled: busy,
                        onClick: () => download(checkedEntries),
                      }}
                    />
                  )}
                </BulkActionsBar>

                <div className="bibtex-entry-list">
                  <div className="bibtex-entry-list-body" role="list">
                  {entries.slice(0, visible).map(entry => (
                    <div
                      key={entry.id}
                      className="bibtex-entry-card-row"
                      role="listitem"
                    >
                      <EntryCard
                        entry={entry}
                        query={query}
                        checked={selected.has(entry.id)}
                        previewing={entry.id === previewId}
                        problem={entryProblem(
                          t,
                          duplicates.has(entry.key),
                          missingFields(entry)
                        )}
                        onCheck={() => toggle(entry)}
                        onOpen={() => openPreview(entry.id)}
                      />
                    </div>
                  ))}
                  </div>
                </div>
              </>
            )}

            {entries.length > visible && (
              <div className="library-footer">
                <OLButton
                  variant="link"
                  onClick={() => setVisible(visible + PAGE_SIZE)}
                >
                  {t('show_more')}
                </OLButton>
              </div>
            )}
          </div>

          <EntryPreviewPanel
            entry={previewing}
            invalidDraft={invalidDraft}
            trashed={trashed}
            readOnly={trashed || previewing?.source !== 'manual'}
            takenKeys={otherKeys}
            missingFields={previewing ? missingFields(previewing) : []}
            hasPrev={previewIndex > 0}
            hasNext={previewIndex !== -1 && previewIndex < entries.length - 1}
            onPrev={() => movePreview(-1)}
            onNext={() => movePreview(1)}
            onClose={closePreview}
            onSave={async (entry, value) => {
              await libraryApi.update(entry.id, value)
              await reload()
            }}
            onDelete={entry => deleteEntries([entry])}
            downloadProps={
              previewing ? { href: libraryApi.exportUrl(previewing.id) } : {}
            }
            onRestore={entry => restore([entry])}
            errorMessage={errorMessage}
          />
        </div>

        {toasts.length > 0 && (
          <OLToastContainer className="global-toasts">
            {toasts.map(({ id, count }) => (
              <OLToast
                key={id}
                type="info"
                content={
                  <>
                    {t('references_moved_to_trash', { count })}{' '}
                    <a href="/library/trashed">{t('view_trash')}</a>
                  </>
                }
                isDismissible
                autoHide
                delay={6000}
                onDismiss={() =>
                  setToasts(current => current.filter(toast => toast.id !== id))
                }
              />
            ))}
          </OLToastContainer>
        )}
      </main>

      {!trashed && (
        <>
          <input
            ref={fileInput}
            type="file"
            accept=".bib,text/plain"
            className="d-none"
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) upload(file)
            }}
          />
          <AddEntryModal
            show={adding === 'manual'}
            takenKeys={takenKeys}
            isPresent={isPresent}
            presentLabel={t('already_in_your_library')}
            onHide={() => setAdding(null)}
            onSave={addEntries}
            errorMessage={errorMessage}
          />
          <ImportReferencesModal
            show={adding === 'paste'}
            uploaded={uploaded}
            isPresent={isPresent}
            presentLabel={t('already_in_your_library')}
            onParse={parse}
            onHide={() => {
              setAdding(null)
              setUploaded(null)
            }}
            onSave={addEntries}
            onUploadAgain={() => {
              setAdding(null)
              setUploaded(null)
              fileInput.current?.click()
            }}
            errorMessage={errorMessage}
          />
        </>
      )}
      {showSyncSettings && (
        <SyncSettingsModal
          onHide={() => setShowSyncSettings(false)}
          onStarted={() => {
            setShowSyncSettings(false)
            watchSync()
          }}
        />
      )}
      <OLModal
        themed
        show={deleting !== null} onHide={() => busy || setDeleting(null)}>
        <OLModalHeader>
          <OLModalTitle>
            {deletingMany
              ? t('delete_references_permanently_question_plural', {
                  count: deleting?.length,
                })
              : t('delete_references_permanently_question')}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <Trans
            i18nKey={
              deletingMany
                ? 'references_will_be_gone_for_good_plural'
                : 'references_will_be_gone_for_good'
            }
            values={{ citationKey: deleting?.[0]?.key }}
            components={{ strong: <strong translate="no" /> }}
            shouldUnescape
            tOptions={{ interpolation: { escapeValue: true } }}
          />
        </OLModalBody>
        <OLModalFooter>
          <OLButton
            variant="secondary"
            disabled={busy}
            onClick={() => setDeleting(null)}
          >
            {t('cancel')}
          </OLButton>
          <OLButton
            variant="danger"
            isLoading={busy}
            loadingLabel={t('deleting')}
            onClick={removeForGood}
          >
            {t('delete_permanently')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
    </Shell>
  )
}

/** The dashboard's frame; the sidebar shows the logo and the account menu. */
const Shell: FC<React.PropsWithChildren<{ trashed: boolean }>> = ({
  trashed,
  children,
}) => {
  const navbarProps = getMeta('ol-navbar')
  const footerProps = getMeta('ol-footer')
  const dark = useActiveOverallTheme() === 'dark'
  return (
    <div className="project-ds-nav-page website-redesign library-page ds-nav-hides-top-navbar">
      <SystemMessages />
      <DefaultNavbar
        {...navbarProps}
        customLogo={dark ? navbarProps.customLogoDark : navbarProps.customLogo}
        overleafLogo={dark ? overleafLogoDark : overleafLogo}
        showCloseIcon
      />
      <div className="project-list-wrapper">
        <SidebarDsNav activePage="library" trashActive={trashed} />
        <div className="project-ds-nav-content-and-messages">
          <div className="project-ds-nav-content">
            <div className="project-ds-nav-main">{children}</div>
            <Footer {...footerProps} />
          </div>
        </div>
      </div>
    </div>
  )
}
