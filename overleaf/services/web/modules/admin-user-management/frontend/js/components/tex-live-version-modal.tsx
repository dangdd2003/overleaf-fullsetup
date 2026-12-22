import { useTranslation } from 'react-i18next'
import { useActionNotice } from '@/shared/hooks/use-auto-dismiss'
import { useEffect, useState } from 'react'
import {
  OLModal,
  OLModalHeader,
  OLModalTitle,
  OLModalBody,
  OLModalFooter,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormSelect from '@/shared/components/ol/ol-form-select'
import Notification from '@/shared/components/notification'
import { postJSON } from '@/infrastructure/fetch-json'
import getMeta from '@/utils/meta'

export interface TexLiveVersionModalProps {
  userId: string
  project: { _id: string; name: string; imageName?: string | null } | null
  onHide: () => void
  onSuccess: (message: string) => void
}

// The editor's TeX Live menu, for an admin: open editors follow the change
export default function TexLiveVersionModal({
  userId,
  project,
  onHide,
  onSuccess,
}: TexLiveVersionModalProps) {
  const { t } = useTranslation()
  const imageNames = getMeta('ol-imageNames') || []
  const [selected, setSelected] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [actionError, setActionError] = useActionNotice()

  useEffect(() => {
    setSelected(project?.imageName || '')
    setActionError(null)
  }, [project, setActionError])

  async function handleSave() {
    if (!project || !selected) return
    setIsLoading(true)
    setActionError(null)
    try {
      await postJSON(
        `/admin/users/api/users/${userId}/projects/${project._id}/tex-live`,
        { body: { imageName: selected } }
      )
      onSuccess(
        t('admin_tex_live_version_updated', 'TeX Live version updated.')
      )
      onHide()
    } catch (err: any) {
      setActionError(
        err?.message ||
          t(
            'admin_tex_live_version_failed',
            'Failed to change the TeX Live version'
          )
      )
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <OLModal show={project !== null} onHide={onHide}>
      <OLModalHeader closeButton>
        <OLModalTitle>
          {t('admin_change_tex_live_version', 'Change TeX Live version')}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {actionError ? (
          <Notification type="error" content={actionError} className="mb-3" />
        ) : null}
        <div className="border rounded p-3 bg-light mb-3">
          <span className="text-break fw-semibold">{project?.name}</span>
        </div>
        <OLFormLabel htmlFor="admin-project-tex-live-version">
          {t('tex_live_version', 'TeX Live version')}
        </OLFormLabel>
        <OLFormSelect
          id="admin-project-tex-live-version"
          value={selected}
          onChange={event => setSelected(event.target.value)}
          disabled={isLoading}
        >
          {/* the project's own image, also when it is no longer offered */}
          {!imageNames.some(image => image.imageName === project?.imageName) ? (
            <option value={project?.imageName || ''}>
              {project?.imageName || ''}
            </option>
          ) : null}
          {imageNames.map(({ imageName, imageDesc }) => (
            <option value={imageName} key={imageName}>
              {imageDesc}
            </option>
          ))}
        </OLFormSelect>
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide} disabled={isLoading}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant="primary"
          onClick={handleSave}
          isLoading={isLoading}
          loadingLabel={t('saving', 'Saving')}
          disabled={!selected || selected === project?.imageName}
        >
          {t('save', 'Save')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
