import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { LanguageDescription } from '@codemirror/language'
import { getTooltip } from '@codemirror/view'
import { languages } from '@/features/source-editor/languages'
import { CodeMirrorViewContext } from '@/features/source-editor/components/codemirror-context'
import { ConnectionContext } from '@/features/ide-react/context/connection-context'
import { EditorOpenDocContext } from '@/features/ide-react/context/editor-open-doc-context'
import { MetadataContext } from '@/features/ide-react/context/metadata-context'
import { PermissionsContext } from '@/features/ide-react/context/permissions-context'
import { findDocEntityById } from '@/features/ide-react/util/find-doc-entity-by-id'
import { FileTreeDataContext } from '@/shared/context/file-tree-data-context'
import { ProjectContext } from '@/shared/context/project-context'
import { UserSettingsContext } from '@/shared/context/user-settings-context'
import getMeta from '@/utils/meta'
import type { SymbolEntry } from '../data/types'
import {
  createSocketBackgroundDocClient,
  ensurePackage,
  EnsurePackageContext,
} from '../editor/ensurePackage'
import {
  showPackageAddedToast,
  showPackageErrorToast,
  showPackageReminderToast,
} from '../components/symbol-palette-toasts'
import { pickerTooltip, setPickerOpen } from '../editor/quickPickerTooltip'

const LazyQuickPickerModal = lazy(
  () =>
    import(
      /* webpackChunkName: "symbol-palette-quick-picker" */ '../components/QuickPickerModal'
    )
)

/**
 * Lightweight source editor host that keeps `symbols.ts`, `katex`,
 * and `QuickPickerModal` out of the initial editor bundle until `Alt+S` is pressed,
 * and handles post-insertion package preamble resolution (`ensurePackage`).
 */
export default function SymbolQuickPickerHost() {
  const [pendingPackage, setPendingPackage] = useState<{
    entry: SymbolEntry
    onlyCompilers?: string
    conflictPkg?: string
  } | null>(null)
  const view = useContext(CodeMirrorViewContext) ?? null
  const connectionCtx = useContext(ConnectionContext)
  const projectCtx = useContext(ProjectContext)
  const openDocCtx = useContext(EditorOpenDocContext)
  const fileTreeCtx = useContext(FileTreeDataContext)
  const permissionsCtx = useContext(PermissionsContext)
  const metadataCtx = useContext(MetadataContext)
  const autoImport = useContext(UserSettingsContext)?.userSettings.symbolPaletteAutoImport ?? false

  const [container, setContainer] = useState<HTMLElement | null>(null)
  const openPicker = useCallback(() => {
    if (!view || view.state.field(pickerTooltip, false) === undefined) return
    view.dispatch({ effects: setPickerOpen.of(true) })
    const tooltip = view.state.field(pickerTooltip)
    setContainer(tooltip ? getTooltip(view, tooltip)?.dom ?? null : null)
  }, [view])

  const symbolPaletteAvailable = getMeta('ol-symbolPaletteAvailable')
  const openDocName = openDocCtx?.openDocName ?? null
  const hasSymbols =
    openDocName != null
      ? /^(latex|typst)$/.test(
          LanguageDescription.matchFilename(languages, openDocName)?.name ?? ''
        )
      : true
  const canEdit = Boolean(permissionsCtx?.trackedWrite ?? true)

  const handleClose = useCallback(() => {
    setPendingPackage(null)
    setContainer(null)
    if (view?.state.field(pickerTooltip, false)) {
      view.dispatch({ effects: setPickerOpen.of(false) })
    }
  }, [view])

  useEffect(() => {
    if (!symbolPaletteAvailable || !view || !canEdit || !hasSymbols) return
    const toggle = (event?: Event) => {
      if (view.state.readOnly || pendingPackage ||
          view.state.field(pickerTooltip, false) === undefined) return
      event?.preventDefault()
      if (view.state.field(pickerTooltip, false)) {
        handleClose()
        view.focus()
      } else {
        openPicker()
      }
    }
    // CodeMirror owns the editor shortcut. Handle the second press in the
    // portalled picker as well, without intercepting keys in the PDF or chat.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey &&
          (event.code === 'KeyS' || event.key.toLowerCase() === 's')) {
        event.preventDefault()
        event.stopPropagation()
        if (pendingPackage) { handleClose(); view.focus() } else toggle()
      }
    }
    window.addEventListener('editor:open-symbol-quick-picker', toggle)
    container?.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('editor:open-symbol-quick-picker', toggle)
      container?.removeEventListener('keydown', onKeyDown, true)
    }
  }, [symbolPaletteAvailable, view, canEdit, hasSymbols, pendingPackage, container, handleClose, openPicker])

  const buildEnsureContext = useCallback((): EnsurePackageContext => {
    const rootDocId = projectCtx?.project?.rootDocId ?? null
    const rootDocEntity =
      rootDocId && fileTreeCtx?.fileTreeData
        ? findDocEntityById(fileTreeCtx.fileTreeData, rootDocId)
        : null
    const socket = connectionCtx?.socket
    const backgroundClient =
      socket && connectionCtx?.isConnected
        ? createSocketBackgroundDocClient(socket)
        : null

    return {
      view,
      currentDocumentId: openDocCtx?.currentDocumentId ?? null,
      currentDocName: openDocCtx?.openDocName ?? null,
      rootDocId,
      rootDocName: rootDocEntity?.name ?? null,
      canWrite: Boolean(permissionsCtx?.write),
      compiler: projectCtx?.project?.compiler ?? 'pdflatex',
      metadataPackages: metadataCtx?.packageNames,
      backgroundClient,
    }
  }, [
    view,
    projectCtx?.project?.rootDocId,
    projectCtx?.project?.compiler,
    fileTreeCtx?.fileTreeData,
    connectionCtx?.socket,
    connectionCtx?.isConnected,
    openDocCtx?.currentDocumentId,
    openDocCtx?.openDocName,
    permissionsCtx?.write,
    metadataCtx?.packageNames,
  ])

  const handleAfterInsert = useCallback(
    async (entry: SymbolEntry, force = false) => {
      if (!autoImport) return
      const ctx = buildEnsureContext()
      let result
      try {
        result = await ensurePackage(entry, ctx, { force })
      } catch {
        showPackageErrorToast()
        if (entry.pkg) showPackageReminderToast(entry.pkg)
        return
      }

      if (result.status === 'injected') {
        const undo = result.undo
        showPackageAddedToast(result.pkg, result.docName, () => {
          void Promise.resolve().then(undo).catch(showPackageErrorToast)
        })
      } else if (result.status === 'needs-confirmation') {
        openPicker()
        setPendingPackage({
          entry,
          onlyCompilers: result.onlyCompilers,
          conflictPkg: result.conflictPkg,
        })
      } else if (result.status === 'fallback-reminder') {
        showPackageReminderToast(result.pkg)
      }
    },
    [autoImport, buildEnsureContext, openPicker]
  )

  useEffect(() => {
    if (!canEdit) return
    const onAfterInsert = (event: Event) => {
      const detail = (event as CustomEvent<{ entry?: SymbolEntry }>).detail
      if (!detail?.entry) return
      void handleAfterInsert(detail.entry)
    }

    window.addEventListener('symbol-palette:after-insert', onAfterInsert)
    return () => {
      window.removeEventListener('symbol-palette:after-insert', onAfterInsert)
    }
  }, [handleAfterInsert, canEdit])

  if (!symbolPaletteAvailable || !container) {
    return null
  }

  const modal = (
    <Suspense fallback={null}>
      <LazyQuickPickerModal
        editorView={view}
        confirmation={pendingPackage?.entry.pkg ? {
          symbol: pendingPackage.entry.cmd,
          pkg: pendingPackage.entry.pkg,
          onlyCompilers: pendingPackage.onlyCompilers,
          conflictPkg: pendingPackage.conflictPkg,
          onAdd: () => {
            void handleAfterInsert(pendingPackage.entry, true)
            handleClose()
            view?.focus()
          },
        } : undefined}
        onClose={handleClose}
      />
    </Suspense>
  )

  return createPortal(modal, container)
}
