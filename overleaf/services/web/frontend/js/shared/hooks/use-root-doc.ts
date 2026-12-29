import { useCallback } from 'react'
import { useProjectContext } from '@/shared/context/project-context'
import { useEditorOpenDocContext } from '@/features/ide-react/context/editor-open-doc-context'
import { useFileTreePathContext } from '@/features/file-tree/contexts/file-tree-path'
import { isMainFile } from '@/features/pdf-preview/util/editor-files'
import { useFileTreeData } from '@/shared/context/file-tree-data-context'
import { isTypstFile, isTypstProject } from '@/shared/utils/typst'

export type RootDocInfo = {
  rootDocId: string | null
  rootResourcePath: string
}

export function useRootDoc(): () => RootDocInfo {
  const { project } = useProjectContext()
  const projectRootDocId = project?.rootDocId ?? null
  const isTypst = isTypstProject(project)
  const { currentDocument } = useEditorOpenDocContext()
  const { pathInFolder } = useFileTreePathContext()
  const { docs } = useFileTreeData()

  // Inspecting the document content is too expensive to perform on every update.
  // Compute the rootDoc on-demand instead.
  return useCallback((): RootDocInfo => {
    let rootDocId: string | null = projectRootDocId
    if (
      !isTypst && // Typst cannot compile a LaTeX file
      currentDocument &&
      currentDocument.doc_id !== projectRootDocId &&
      isMainFile(currentDocument.getSnapshot())
    ) {
      rootDocId = currentDocument.doc_id
    }
    const rootResourcePath =
      (rootDocId && pathInFolder(rootDocId)) || 'main.tex'
    if (isTypst && !isTypstFile(rootResourcePath)) {
      // Typst was chosen, but the main document is still the LaTeX one
      const typstDocs = (docs ?? []).filter(
        ({ path }) => isTypstFile(path) && !path.includes('/')
      )
      const main =
        typstDocs.find(({ path }) => path === 'main.typ') ?? typstDocs[0]
      if (main) return { rootDocId: main.doc.id, rootResourcePath: main.path }
    }
    return { rootDocId, rootResourcePath }
  }, [projectRootDocId, isTypst, currentDocument, pathInFolder, docs])
}
