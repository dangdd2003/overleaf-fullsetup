import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import getMeta from '@/utils/meta'
import withErrorBoundary from '@/infrastructure/error-boundary'
import { debugConsole } from '@/utils/debugging'
import { useCommandProvider } from '@/features/ide-react/hooks/use-command-provider'
import { useProjectContext } from '@/shared/context/project-context'
import { useUserContext } from '@/shared/context/user-context'
import { getProjectTemplate, type ProjectTemplateResponse } from './publish-api'
import PublishTemplateModal from './publish-template-modal'

// File menu > "Manage template": publish the project to the template gallery
// (admins), or submit it for review (owners, when the admin allows it), and
// unpublish it.
function MenubarPublishTemplate() {
  const { t } = useTranslation()
  const enabled = getMeta('ol-ExposedSettings')?.templateGalleryEnabled === true
  const { projectId, project } = useProjectContext()
  const user = useUserContext()
  const [data, setData] = useState<ProjectTemplateResponse | null>(null)
  const [show, setShow] = useState(false)
  // A new key for each opening, so the form starts from the saved values
  const [openCount, setOpenCount] = useState(0)

  // The server refuses everyone else
  const mayManage = Boolean(
    user.id && (user.isAdmin || project?.owner?._id === user.id)
  )

  useEffect(() => {
    if (!enabled || !projectId || !mayManage) return
    getProjectTemplate(projectId)
      .then(setData)
      // The gallery is unavailable: no menu entry
      .catch(err => debugConsole.debug(err))
  }, [enabled, projectId, mayManage])

  // Shown to whoever may publish, and to an owner whose template exists
  const available = Boolean(data && (data.mode || data.template))

  const open = useCallback(() => {
    setOpenCount(count => count + 1)
    setShow(true)
  }, [])

  useCommandProvider(
    () =>
      available
        ? [{ id: 'manage-template', label: t('publish_as_template'), handler: open }]
        : undefined,
    [available, t, open]
  )

  if (!available || !data) return null

  const userName = `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim()

  return (
    <PublishTemplateModal
      key={openCount}
      show={show}
      onHide={() => setShow(false)}
      source={{ projectId }}
      projectName={project?.name ?? ''}
      userName={userName}
      data={data}
      onChanged={next => setData(next)}
    />
  )
}

export default withErrorBoundary(MenubarPublishTemplate)
