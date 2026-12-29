import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Compartment, StateEffect } from '@codemirror/state'
import { LanguageDescription } from '@codemirror/language'
import { useEditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import { useEditorOpenDocContext } from '@/features/ide-react/context/editor-open-doc-context'
import { useEditorViewContext } from '@/features/ide-react/context/editor-view-context'
import { usePermissionsContext } from '@/features/ide-react/context/permissions-context'
import { useFileTreePathContext } from '@/features/file-tree/contexts/file-tree-path'
import { languages } from '@/features/source-editor/languages'
import { useProjectContext } from '@/shared/context/project-context'
import { useUserSettingsContext } from '@/shared/context/user-settings-context'
import useEventListener from '@/shared/hooks/use-event-listener'
import { getJSON } from '@/infrastructure/fetch-json'
import { signalWithTimeout } from '@/utils/abort-signal'
import { debugConsole } from '@/utils/debugging'
import { crossReferences } from '../extension'
import { nameAt } from '../extension/name-at'
import { problemWarnings } from '../extension/problems'
import { showFailed, showNotFound } from '../entry/toast-generators'
import RenameDialog from './rename-dialog'
import UsagesDialog from './usages-dialog'
import type { Name, Place, Problem, Problems, Target } from '../types'
import '../../stylesheets/cross-references.scss'

export default function CrossReferencesEditor() {
  const { t } = useTranslation()
  const { view } = useEditorViewContext()
  const { currentDocument, openDocName } = useEditorOpenDocContext()
  const { openDocs, openDocWithId, openFileWithId } = useEditorManagerContext()
  const { findEntityByPath } = useFileTreePathContext()
  const { userSettings } = useUserSettingsContext()
  const { referencePreview } = userSettings
  const permissions = usePermissionsContext()
  const { projectId } = useProjectContext()
  const [renaming, setRenaming] = useState<Name | null>(null)
  const [searching, setSearching] = useState<Name | null>(null)

  const canRename = permissions.write || permissions.trackedWrite

  const open = useCallback(
    ({ path, line, column }: Place) => {
      const found = findEntityByPath(path)
      if (found?.type === 'doc') {
        openDocWithId(found.entity._id, { gotoLine: line, gotoColumn: column })
      } else if (found?.type === 'fileRef') {
        openFileWithId(found.entity._id)
      } else {
        showNotFound(path)
      }
    },
    [findEntityByPath, openDocWithId, openFileWithId]
  )

  const docId = currentDocument?.doc_id

  const findTarget = useCallback(
    async ({ type, name, module }: Pick<Name, 'type' | 'name' | 'module'>) => {
      const query = new URLSearchParams({ type, name })
      if (docId) query.set('doc_id', docId)
      if (module !== undefined) query.set('module', module)
      // The server reads the documents, so they must have our latest edits
      await openDocs.awaitBufferedOps(signalWithTimeout(undefined, 5000))
      const { target } = await getJSON<{ target: Target | null }>(
        `/project/${projectId}/cross-references/target?${query}`
      )
      return target
    },
    [docId, openDocs, projectId]
  )

  const goToDefinition = useCallback(
    async (name: Pick<Name, 'type' | 'name' | 'module'>) => {
      try {
        const target = await findTarget(name)
        if (target) open(target)
        else showNotFound(name.name)
      } catch (error) {
        debugConsole.warn(error)
        showFailed()
      }
    },
    [findTarget, open]
  )

  const isOwnMacro = useCallback(
    async (name: Name) => {
      try {
        return Boolean(await findTarget(name))
      } catch (error) {
        debugConsole.warn(error)
        return false
      }
    },
    [findTarget]
  )

  const rename = useCallback(
    async (name: Name) => {
      // The dialog says what it renames
      const target = name.either && (await findTarget(name).catch(() => null))
      setRenaming(target ? { ...name, type: target.type } : name)
    },
    [findTarget]
  )

  // The editor extensions outlive a render, so they read the current values
  const latest = useRef({
    canRename,
    goToDefinition,
    isOwnMacro,
    open,
    rename,
    t,
  })
  useEffect(() => {
    latest.current = { canRename, goToDefinition, isOwnMacro, open, rename, t }
  })

  const language =
    openDocName &&
    LanguageDescription.matchFilename(languages, openDocName)?.name
  const isTypst = language === 'typst'
  const supported = language === 'latex' || language === 'bibtex' || isTypst
  // What a name of Typst means depends on where it is
  const nameDocId = isTypst ? docId : undefined

  // The editor makes a new state for each document, which drops the extension
  useEffect(() => {
    if (!view || !supported || !docId || !openDocName) return
    const slot = new Compartment()
    const extension = crossReferences({
      projectId,
      docId,
      path: openDocName,
      hover: referencePreview,
      canRename: () => latest.current.canRename,
      rename: name => latest.current.rename(name),
      findUsages: setSearching,
      goToDefinition: name => latest.current.goToDefinition(name),
      isOwnMacro: name => latest.current.isOwnMacro(name),
      showNotFound,
      open: place => latest.current.open(place),
      t: () => latest.current.t,
    })
    view.dispatch({ effects: StateEffect.appendConfig.of(slot.of(extension)) })
    return () => {
      if (slot.get(view.state)) {
        view.dispatch({ effects: slot.reconfigure([]) })
      }
    }
  }, [
    view,
    supported,
    currentDocument,
    docId,
    openDocName,
    projectId,
    referencePreview,
  ])

  // The warnings go with the code check of the editor
  const warns = supported && canRename && userSettings.syntaxValidation
  useEffect(() => {
    if (!view || !warns || !docId) return
    const slot = new Compartment()
    const extension = problemWarnings({
      async check(signal) {
        // The server reads the document, so it must have our latest edits
        await openDocs.awaitBufferedOps(signalWithTimeout(signal, 5000))
        return await getJSON<Problems>(
          `/project/${projectId}/cross-references/doc/${docId}/problems`,
          { signal, swallowAbortError: false }
        )
      },
      message({ type, problem, name, path, line }: Problem) {
        const { t } = latest.current
        if (problem === 'duplicate') {
          const place = line ? `${path}:${line}` : path
          return t('name_also_defined_at', { name, place })
        }
        return type === 'label'
          ? t('undefined_reference_name', { name })
          : t('undefined_citation_name', { name })
      },
      isTypst,
    })
    view.dispatch({ effects: StateEffect.appendConfig.of(slot.of(extension)) })
    return () => {
      if (slot.get(view.state)) {
        view.dispatch({ effects: slot.reconfigure([]) })
      }
    }
  }, [view, warns, isTypst, currentDocument, docId, openDocs, projectId])

  // "Open target" of the editor, for a label that is not in the open file
  useEventListener(
    'editor:open-ref-target',
    useCallback(
      (event: CustomEvent<string>) => {
        if (!view || !openDocName) return
        const { state } = view
        const at = nameAt(state, state.selection.main.head, openDocName)
        const name =
          at?.type === 'label' ? at.name : event.detail.split(',')[0].trim()
        goToDefinition({ type: 'label', name })
      },
      [goToDefinition, openDocName, view]
    )
  )

  if (!view) return null

  return (
    <>
      {renaming && (
        <RenameDialog
          view={view}
          projectId={projectId}
          docId={nameDocId}
          target={renaming}
          onClose={() => setRenaming(null)}
        />
      )}
      {searching && (
        <UsagesDialog
          view={view}
          projectId={projectId}
          docId={nameDocId}
          target={searching}
          onOpen={open}
          onClose={() => setSearching(null)}
        />
      )}
    </>
  )
}
