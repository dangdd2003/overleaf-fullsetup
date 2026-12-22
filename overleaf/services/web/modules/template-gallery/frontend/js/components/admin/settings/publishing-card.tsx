import { ACTION_NOTICE_MS, useAutoDismiss } from '@/shared/hooks/use-auto-dismiss'
import { ChangeEvent, FormEvent, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import { savePublishSettings } from '../../../api/client'
import { errorMessage } from '../../../api/errors'
import type { PublishSettings } from '../../../api/types'
import { useAsyncAction } from '../../../hooks/use-async-action'
import type { Flash } from '../../shared/flash'
import SectionCard from '../../shared/section-card'

type PublishingCardProps = {
  settings: PublishSettings
  onChanged(): void
  onFlash(flash: Flash): void
}

// Who may publish projects as templates. Admins always can; users only
// submit for review, and only while this is on.
export default function PublishingCard({
  settings,
  onChanged,
  onFlash,
}: PublishingCardProps) {
  const { t } = useTranslation()
  const id = useId()
  const [allow, setAllow] = useState(settings.allowUserSubmissions)
  const save = useAsyncAction()
  useAutoDismiss(Boolean(save.error), save.clearError, ACTION_NOTICE_MS, save.error)
  const changed = allow !== settings.allowUserSubmissions

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!changed || save.busy) return
    void save.run(async () => {
      await savePublishSettings({ allowUserSubmissions: allow })
      onFlash({
        type: 'success',
        content: t('template_gallery_admin_settings_saved'),
      })
      onChanged()
    })
  }

  return (
    <SectionCard title={t('template_gallery_admin_publishing_title')}>
      {save.error && (
        <Notification
          type="error"
          content={errorMessage(t, save.error)}
          className="mb-3"
        />
      )}
      <OLForm onSubmit={handleSubmit}>
        <OLFormGroup>
          <OLFormCheckbox
            id={`${id}-allow`}
            label={t('template_gallery_admin_publishing_allow_label')}
            checked={allow}
            disabled={save.busy}
            aria-describedby={`${id}-allow-help`}
            onChange={(e: ChangeEvent<HTMLInputElement>) =>
              setAllow(e.target.checked)
            }
          />
          <small className="text-muted d-block mt-1" id={`${id}-allow-help`}>
            {t('template_gallery_admin_publishing_allow_help')}
          </small>
        </OLFormGroup>
        <div className="d-flex justify-content-end mt-3">
          <OLButton
            type="submit"
            variant="primary"
            disabled={!changed}
            isLoading={save.busy}
          >
            {t('save')}
          </OLButton>
        </div>
      </OLForm>
    </SectionCard>
  )
}
