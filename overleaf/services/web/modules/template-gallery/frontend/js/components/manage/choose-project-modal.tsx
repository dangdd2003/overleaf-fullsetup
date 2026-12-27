import { FormEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormSelect from '@/shared/components/ol/ol-form-select'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import {
  type Project,
  useUserProjects,
} from '@/features/file-tree/hooks/use-user-projects'

// First step of publishing a project: which one. A project has one template,
// so those that already have one are published from their row in the list.
export default function ChooseProjectModal({
  usedProjectIds,
  onChoose,
  onHide,
}: {
  usedProjectIds: Set<string>
  onChoose(project: Project): void
  onHide(): void
}) {
  const { t } = useTranslation()
  const { data, loading, error } = useUserProjects()
  const [projectId, setProjectId] = useState('')
  const projects = data?.filter(
    project => project.accessLevel === 'owner' && !usedProjectIds.has(project._id)
  )
  const project = projects?.find(({ _id }) => _id === projectId)

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (project) onChoose(project)
  }

  return (
    <OLModal show onHide={onHide} id="choose-template-project-modal">
      <OLModalHeader>
        <OLModalTitle>{t('template_management_publish_project')}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {error ? (
          <Notification type="error" content={t('generic_something_went_wrong')} />
        ) : (
          <OLForm id="choose-template-project-form" onSubmit={handleSubmit}>
            <OLFormGroup controlId="template-project">
              <OLFormLabel className="me-1">{t('select_a_project')}</OLFormLabel>
              {loading && <OLSpinner size="sm" />}
              <OLFormSelect
                value={projectId}
                disabled={!projects?.length}
                onChange={event => setProjectId(event.target.value)}
              >
                <option disabled value="">
                  - {t('please_select_a_project')}
                </option>
                {projects?.map(({ _id, name }) => (
                  <option key={_id} value={_id}>
                    {name}
                  </option>
                ))}
              </OLFormSelect>
              {projects?.length === 0 && (
                <small>{t('template_management_no_projects')}</small>
              )}
            </OLFormGroup>
          </OLForm>
        )}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide}>
          {t('cancel')}
        </OLButton>
        <OLButton
          variant="primary"
          type="submit"
          form="choose-template-project-form"
          disabled={!project}
        >
          {t('next')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
