import BlankProjectModal from './blank-project-modal'
import ExampleProjectModal from './example-project-modal'
import importOverleafModules from '../../../../../macros/import-overleaf-module.macro'
import { JSXElementConstructor, lazy, Suspense, useCallback } from 'react'
import { Nullable } from '../../../../../../types/utils'
import { FullSizeLoadingSpinner } from '@/shared/components/loading-spinner'
import { useLocation } from '@/shared/hooks/use-location'
import { Tag } from '../../../../../../app/src/Features/Tags/types'
import getMeta from '@/utils/meta'

const UploadProjectModal = lazy(() => import('./upload-project-modal'))
const ImportDocumentModal = lazy(() => import('./import-document-modal'))

export type NewProjectButtonModalVariant =
  | 'blank_project'
  | 'example_project'
  | 'blank_typst_project'
  | 'example_typst_project'
  | 'upload_project'
  | 'import_from_github'
  | 'import_from_gitlab'
  | 'import_from_gitea'
  | 'import_docx'
  | 'import_markdown'

type NewProjectButtonModalProps = {
  modal: Nullable<NewProjectButtonModalVariant>
  onHide: () => void
  initialTags?: Tag[]
}

function NewProjectButtonModal({
  modal,
  onHide,
  initialTags,
}: NewProjectButtonModalProps) {
  const [importProjectFromGithubModalWrapper] = importOverleafModules(
    'importProjectFromGithubModalWrapper'
  )
  const ImportProjectFromGithubModalWrapper: JSXElementConstructor<{
    onHide: () => void
  }> = importProjectFromGithubModalWrapper?.import.default

  const [gitlabModal] = importOverleafModules(
    'importProjectFromGitlabModalWrapper'
  )
  const GitlabModal: JSXElementConstructor<{ onHide: () => void }> =
    gitlabModal?.import.default
  const [giteaModal] = importOverleafModules(
    'importProjectFromGiteaModalWrapper'
  )
  const GiteaModal: JSXElementConstructor<{ onHide: () => void }> =
    giteaModal?.import.default

  const [bulkImportModal] = importOverleafModules('bulkImportModal')
  const BulkImportModal: JSXElementConstructor<{
    onHide: () => void
    openProject: (id: string) => void
  }> = bulkImportModal?.import.default

  const location = useLocation()

  const openProject = useCallback(
    (projectId: string, convertedFrom?: string) => {
      const url = convertedFrom
        ? `/project/${projectId}?converted-from=${convertedFrom}`
        : `/project/${projectId}`

      location.assign(url)
    },
    [location]
  )

  switch (modal) {
    case 'blank_project':
      return <BlankProjectModal onHide={onHide} initialTags={initialTags} />
    case 'example_project':
      return <ExampleProjectModal onHide={onHide} initialTags={initialTags} />
    case 'blank_typst_project':
      return (
        <BlankProjectModal
          onHide={onHide}
          initialTags={initialTags}
          template="blank_typst"
        />
      )
    case 'example_typst_project':
      return (
        <ExampleProjectModal
          onHide={onHide}
          initialTags={initialTags}
          template="example_typst"
        />
      )
    case 'upload_project':
      if (BulkImportModal && getMeta('ol-ExposedSettings').bulkImportEnabled) {
        return <BulkImportModal onHide={onHide} openProject={openProject} />
      }
      return (
        <Suspense fallback={<FullSizeLoadingSpinner delay={500} />}>
          <UploadProjectModal onHide={onHide} openProject={openProject} />
        </Suspense>
      )
    case 'import_docx':
      return (
        <Suspense fallback={<FullSizeLoadingSpinner delay={500} />}>
          <ImportDocumentModal
            type="docx"
            onHide={onHide}
            openProject={openProject}
          />
        </Suspense>
      )
    case 'import_markdown':
      return (
        <Suspense fallback={<FullSizeLoadingSpinner delay={500} />}>
          <ImportDocumentModal
            type="markdown"
            onHide={onHide}
            openProject={openProject}
          />
        </Suspense>
      )
    case 'import_from_github':
      return <ImportProjectFromGithubModalWrapper onHide={onHide} />
    case 'import_from_gitlab':
      return GitlabModal ? <GitlabModal onHide={onHide} /> : null
    case 'import_from_gitea':
      return GiteaModal ? <GiteaModal onHide={onHide} /> : null
    default:
      return null
  }
}

export default NewProjectButtonModal
