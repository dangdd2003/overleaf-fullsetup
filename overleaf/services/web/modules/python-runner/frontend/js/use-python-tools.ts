import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Compartment, StateEffect } from '@codemirror/state'
import { getJSON } from '@/infrastructure/fetch-json'
import { useEditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import { useEditorOpenDocContext } from '@/features/ide-react/context/editor-open-doc-context'
import { useEditorViewContext } from '@/features/ide-react/context/editor-view-context'
import { useFileTreePathContext } from '@/features/file-tree/contexts/file-tree-path'
import { useProjectContext } from '@/shared/context/project-context'
import { useUserSettingsContext } from '@/shared/context/user-settings-context'
import { signalWithTimeout } from '@/utils/abort-signal'
import { debugConsole } from '@/utils/debugging'
import { usePythonExecutionContext } from './context/python-execution-context'
import type { Definition } from './python-tools/jedi'

async function loadTools() {
  const { allowed } = await getJSON<{ allowed: boolean }>(
    '/python-runner/access'
  )
  return allowed
    ? await import(/* webpackChunkName: "python-tools" */ './python-tools')
    : null
}

type Tools = NonNullable<Awaited<ReturnType<typeof loadTools>>>

/**
 * Adds Jedi and Ruff to the editor while the .py file `docId` is open, and gets
 * the runner ready for it. Nothing is downloaded before that, or for an account
 * without access.
 */
export function usePythonTools(docId: string) {
  const { t } = useTranslation()
  const { view } = useEditorViewContext()
  const { currentDocument, openDocName } = useEditorOpenDocContext()
  const { openDocs, openDocWithId } = useEditorManagerContext()
  const { projectSnapshot } = useProjectContext()
  const { pathInFolder, findEntityByPath } = useFileTreePathContext()
  const { userSettings } = useUserSettingsContext()
  const { preload, getPythonRunner } = usePythonExecutionContext()
  const [tools, setTools] = useState<Tools | null>(null)
  const [formatFailed, setFormatFailed] = useState(false)

  const openDefinition = ({ path, line, column }: Definition) => {
    const result = findEntityByPath(path)
    if (result?.type === 'doc') {
      openDocWithId(result.entity._id, { gotoLine: line, gotoColumn: column })
    }
  }

  const format = useCallback(async () => {
    if (!tools || !view) return
    try {
      await tools.formatDocument(view)
      setFormatFailed(false)
    } catch (error) {
      debugConsole.warn(error)
      setFormatFailed(true)
    }
  }, [tools, view])

  // The editor extensions outlive a render, so they read the current values
  const getPath = () => pathInFolder(docId)
  const latest = useRef({ getPath, openDefinition, format, t })
  useEffect(() => {
    latest.current = { getPath, openDefinition, format, t }
  })

  const isOpen =
    currentDocument?.doc_id === docId &&
    openDocName?.toLowerCase().endsWith('.py')

  useEffect(() => {
    if (!isOpen) return
    let stale = false
    loadTools()
      .then(loaded => {
        if (!stale) setTools(loaded)
      })
      .catch(debugConsole.error)
    return () => {
      stale = true
    }
  }, [isOpen])

  const { syntaxValidation } = userSettings

  // The editor makes a new state for each document, which drops the extension
  useEffect(() => {
    if (!tools || !view || !isOpen) return
    const slot = new Compartment()
    const extension = tools.pythonTools({
      lint: syntaxValidation,
      getPath: () => latest.current.getPath(),
      openDefinition: definition => latest.current.openDefinition(definition),
      format: () => latest.current.format(),
      t: latest.current.t,
    })
    view.dispatch({ effects: StateEffect.appendConfig.of(slot.of(extension)) })
    return () => {
      if (slot.get(view.state)) {
        view.dispatch({ effects: slot.reconfigure([]) })
      }
    }
  }, [tools, view, isOpen, currentDocument, syntaxValidation])

  useEffect(() => {
    setFormatFailed(false)
    if (!tools || !view || !isOpen) return
    const controller = new AbortController()
    const { signal } = controller
    tools.warmUp(view.state.doc.toString())
    const open = async () => {
      await openDocs.awaitBufferedOps(signalWithTimeout(signal, 5000))
      await projectSnapshot.refresh()
      if (signal.aborted) return
      const files = projectSnapshot
        .getDocPaths()
        .filter(path => path.toLowerCase().endsWith('.py'))
        .map(path => ({
          path,
          code: projectSnapshot.getDocContents(path) ?? '',
        }))
      tools.openProject(files, view.state.doc.toString())
      const script = latest.current.getPath()
      if (script) preload(script, files)
    }
    const runner = getPythonRunner(docId)
    const beforeOpen = runner.getState()
    open().catch(error => {
      if (signal.aborted) return
      debugConsole.error(error)
      // A run started while the background refresh was pending takes priority.
      if (runner.getState() === beforeOpen) runner.reportOpenError(error)
    })
    return () => controller.abort()
  }, [
    tools,
    view,
    isOpen,
    docId,
    openDocs,
    projectSnapshot,
    preload,
    getPythonRunner,
  ])

  return { format: isOpen && tools && format, formatFailed }
}
