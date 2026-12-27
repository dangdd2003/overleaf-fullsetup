import { getUppyLocale } from '@/shared/utils/uppy-locale'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Uppy from '@uppy/core'
import XHRUpload from '@uppy/xhr-upload'
import { Dashboard } from '@uppy/react'
import getMeta from '@/utils/meta'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import { USER_API } from '../../api/client'
import type { OwnTemplate, TemplateStorage } from '../../api/types'
import { publishErrorMessage } from '../publish/publish-api'
import { StorageFullNotification } from './storage-usage'

import '@uppy/core/dist/style.css'
import '@uppy/dashboard/dist/style.css'

type UploadFailure = { error?: string; message?: string }

// Same window as "Upload Zipped Project" on the project dashboard, but the ZIP
// becomes a template and not a project
export default function UploadTemplateModal({
  storage,
  onUploaded,
  onHide,
}: {
  storage: TemplateStorage
  onUploaded(template: OwnTemplate): void
  onHide(): void
}) {
  const { t } = useTranslation()
  const full =
    storage.limitBytes !== null && storage.usedBytes >= storage.limitBytes
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<UploadFailure | null>(null)

  const [uppy] = useState(() =>
    new Uppy({
      autoProceed: true,
      locale: getUppyLocale(t),
      restrictions: {
        maxNumberOfFiles: 1,
        maxFileSize: getMeta('ol-ExposedSettings').maxUploadSize,
        allowedFileTypes: ['.zip'],
      },
    }).use(XHRUpload, {
      endpoint: `${USER_API}/uploads`,
      headers: { 'X-CSRF-TOKEN': getMeta('ol-csrfToken') },
      limit: 1,
      fieldName: 'qqfile',
      // The answer comes after the compile, which has its own time limit
      timeout: 0,
    })
  )

  const onUploadedRef = useRef(onUploaded)
  onUploadedRef.current = onUploaded

  useEffect(() => {
    const onFileAdded = () => {
      setFailure(null)
      setBusy(true)
    }
    const onSuccess = (_file: unknown, response: any) => {
      onUploadedRef.current(response.body.template)
    }
    const onError = (file: any, _error: unknown, response: any) => {
      setFailure(response?.body ?? {})
      setBusy(false)
      // Another file can be added
      if (file) uppy.removeFile(file.id)
    }
    uppy.on('file-added', onFileAdded)
    uppy.on('upload-success', onSuccess)
    uppy.on('upload-error', onError)
    return () => {
      uppy.off('file-added', onFileAdded)
      uppy.off('upload-success', onSuccess)
      uppy.off('upload-error', onError)
      uppy.cancelAll()
    }
  }, [uppy])

  return (
    <OLModal
      show
      animation
      onHide={busy ? () => {} : onHide}
      id="upload-template-modal"
      backdrop="static"
    >
      <OLModalHeader closeButton={!busy}>
        <OLModalTitle as="h3">{t('template_management_upload')}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        <p>{t('template_management_upload_info')}</p>
        {!full && <Dashboard
          uppy={uppy}
          proudlyDisplayPoweredByUppy={false}
          showLinkToFileUploadResult={false}
          hideUploadButton
          disableStatusBar
          disabled={busy}
          showSelectedFiles={false}
          height={300}
          locale={{
            strings: {
              browseFiles: t('template_management_select_zip'),
              dropPasteFiles: `%{browseFiles} \n\n ${t('template_management_drag_zip')}`,
            },
          }}
          className="project-list-upload-project-modal-uppy-dashboard"
        />}
        <div aria-live="polite">
          {busy && (
            <p className="mt-3 mb-0 d-flex align-items-center gap-2">
              <OLSpinner size="sm" />
              {t('template_management_uploading')}
            </p>
          )}
        </div>
        {full || failure?.error === 'template_storage_full' ? (
          <StorageFullNotification storage={storage} />
        ) : failure ? (
          <Notification
            type="error"
            className="mt-3"
            content={failure.message || publishErrorMessage(t, { data: failure })}
          />
        ) : null}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" disabled={busy} onClick={onHide}>
          {t('cancel')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
