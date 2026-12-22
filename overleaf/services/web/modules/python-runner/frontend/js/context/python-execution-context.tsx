import {
  createContext,
  FC,
  PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import pLimit from 'p-limit'
import { useFileTreePathContext } from '@/features/file-tree/contexts/file-tree-path'
import { useEditorManagerContext } from '@/features/ide-react/context/editor-manager-context'
import { usePermissionsContext } from '@/features/ide-react/context/permissions-context'
import { useFileTreeData } from '@/shared/context/file-tree-data-context'
import { useProjectContext } from '@/shared/context/project-context'
import { uploadBatch } from '@/infrastructure/batch-file-uploader'
import { generateSHA1Hash } from '@/shared/utils/sha1'
import { signalWithTimeout } from '@/utils/abort-signal'
import {
  ExecutionContext,
  MAX_INPUT_BYTES,
  PythonRunner,
} from '../components/editor/python/python-runner'
import { PyodideWorkerClient } from '../components/editor/python/pyodide-worker-client'
import type { ProjectFile } from '../components/editor/python/pyodide-worker-messages'

import { createPythonWorker } from '../create-python-worker'

const DOWNLOAD_CONCURRENCY = 5

type PythonExecutionContextValue = {
  preload: (script: string, files: { path: string; code: string }[]) => void
  getPythonRunner: (docId: string) => PythonRunner
}

const PythonExecutionContext = createContext<
  PythonExecutionContextValue | undefined
>(undefined)

/**
 * Mounted for the whole editor page, so runs and their output survive opening
 * another file. Does nothing until a .py file is open.
 */
const PythonExecutionProvider: FC<PropsWithChildren> = ({ children }) => {
  const { t } = useTranslation()
  const { openDocs } = useEditorManagerContext()
  const { projectId, projectSnapshot } = useProjectContext()
  const { pathInFolder } = useFileTreePathContext()
  const { fileTreeData } = useFileTreeData()
  const { write } = usePermissionsContext()
  const runnersRef = useRef(new Map<string, PythonRunner>())
  const [client] = useState(() => new PyodideWorkerClient(() => createPythonWorker('worker')))
  const [enqueue] = useState(() => pLimit(1))

  // A runner outlives a render, so it reads the current values
  const latest = useRef({ pathInFolder, fileTreeData, write })
  latest.current = { pathInFolder, fileTreeData, write }

  // The whole project except uploaded files that don't fit, smallest first
  const getExecutionContext = useCallback(
    async (docId: string, signal: AbortSignal): Promise<ExecutionContext> => {
      await openDocs.awaitBufferedOps(signalWithTimeout(signal, 5000))
      await projectSnapshot.refresh()
      signal.throwIfAborted()

      const script = latest.current.pathInFolder(docId)
      if (!script) throw new Error('the script is not in the project')

      const encoder = new TextEncoder()
      // Keep the original strings, not the live snapshot or the buffers that
      // are transferred to the worker. Only hash docs the script changes.
      const docs = new Map<string, string>()
      const files: ProjectFile[] = projectSnapshot.getDocPaths().map(path => {
        const content = projectSnapshot.getDocContents(path) ?? ''
        docs.set(path, content)
        return { path, data: encoder.encode(content) }
      })
      const hashes = new Map<string, string>()
      const getExpectedHash = (path: string) => {
        const content = docs.get(path)
        if (content !== undefined) return `doc:${generateSHA1Hash(content)}`
        return hashes.get(path) ?? 'new'
      }

      const skipped: string[] = []
      const limit = pLimit(DOWNLOAD_CONCURRENCY)
      let bytes = 0
      await Promise.all(
        projectSnapshot
          .getBinaryFilePathsWithHash()
          .sort((a, b) => a.size - b.size)
          .map(({ path, hash, size }) => {
            bytes += size
            if (bytes > MAX_INPUT_BYTES) {
              skipped.push(path)
              return null
            }
            return limit(async () => {
              signal.throwIfAborted()
              const response = await fetch(
                `/project/${projectId}/blob/${hash}`,
                { signal }
              )
              if (response.ok) {
                const data = new Uint8Array(await response.arrayBuffer())
                hashes.set(path, `file:${hash}`)
                files.push({ path, data })
              } else {
                skipped.push(path)
              }
            })
          })
      )
      return { script, files, skipped, getExpectedHash }
    },
    [openDocs, projectId, projectSnapshot]
  )

  const getPythonRunner = useCallback(
    (docId: string) => {
      let runner = runnersRef.current.get(docId)
      if (!runner) {
        runner = new PythonRunner({
          client,
          enqueue,
          getExecutionContext: signal => getExecutionContext(docId, signal),
          uploadFiles: (items, signal, onUploaded) =>
            uploadBatch(items, {
              onUploaded,
              signal,
              projectId,
              folderId: latest.current.fileTreeData._id,
            }),
          canSave: () => latest.current.write,
          t,
        })
        runnersRef.current.set(docId, runner)
      }
      return runner
    },
    [client, enqueue, getExecutionContext, projectId, t]
  )

  useEffect(() => {
    const runners = runnersRef.current
    return () => {
      client.destroy()
      runners.forEach(runner => runner.destroy())
      runners.clear()
    }
  }, [client])

  const preload = useCallback<PythonExecutionContextValue['preload']>(
    (script, files) => {
      const encoder = new TextEncoder()
      client.preload(
        script,
        files.map(({ path, code }) => ({ path, data: encoder.encode(code) }))
      )
    },
    [client]
  )

  const value = useMemo(
    () => ({ getPythonRunner, preload }),
    [getPythonRunner, preload]
  )

  return (
    <PythonExecutionContext.Provider value={value}>
      {children}
    </PythonExecutionContext.Provider>
  )
}

export default PythonExecutionProvider

export const usePythonExecutionContext = () => {
  const context = useContext(PythonExecutionContext)
  if (!context) {
    throw new Error(
      'usePythonExecutionContext is only available inside PythonExecutionProvider'
    )
  }
  return context
}
