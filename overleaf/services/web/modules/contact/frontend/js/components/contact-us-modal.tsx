import { FormEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import getMeta from '@/utils/meta'
import useAsync from '@/shared/hooks/use-async'
import { getUserFacingMessage, postJSON } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormSelect from '@/shared/components/ol/ol-form-select'

type ContactUsModalProps = {
  show: boolean
  handleHide: () => void
  autofillProjectUrl: boolean
}

export default function ContactUsModal({
  show,
  handleHide,
  autofillProjectUrl,
}: ContactUsModalProps) {
  return (
    <OLModal
      show={show}
      onHide={handleHide}
      themed
      className="contact-modal"
      backdropClassName="contact-backdrop"
    >
      <ContactUsModalContent autofillProjectUrl={autofillProjectUrl} />
    </OLModal>
  )
}

// Mounted only while the modal is open, so each opening starts a new message
function ContactUsModalContent({
  autofillProjectUrl,
}: Pick<ContactUsModalProps, 'autofillProjectUrl'>) {
  const { t } = useTranslation()
  const { isLoading, isSuccess, isError, error, runAsync } = useAsync()
  const [email, setEmail] = useState(
    getMeta('ol-user')?.email ?? getMeta('ol-navbar')?.sessionUser?.email ?? ''
  )

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    runAsync(postJSON('/support', { body })).catch(() => {})
  }

  return (
    <OLForm onSubmit={handleSubmit}>
      <OLModalHeader>
        <OLModalTitle>{t('get_in_touch')}</OLModalTitle>
      </OLModalHeader>

      {isSuccess ? (
        <OLModalBody>
          <h5 className="message-received">{t('message_received')}</h5>
          <p>{t('thanks_for_getting_in_touch')}</p>
          <p>
            {t('email')}: {email}
          </p>
        </OLModalBody>
      ) : (
        <>
          <OLModalBody>
            {isError && (
              <div className="modal-form-messages">
                <Notification
                  type="error"
                  content={getUserFacingMessage(error) as string}
                />
              </div>
            )}
            <OLFormGroup controlId="contact-us-modal-email">
              <OLFormLabel>{t('email')}</OLFormLabel>
              <OLFormControl
                name="email"
                type="email"
                required
                autoComplete="email"
                spellCheck={false}
                maxLength={255}
                value={email}
                onChange={event => setEmail(event.target.value)}
              />
            </OLFormGroup>
            <OLFormGroup controlId="contact-us-modal-subject">
              <OLFormLabel>{t('subject')}</OLFormLabel>
              <OLFormControl
                name="subject"
                required
                autoComplete="off"
                maxLength={255}
              />
            </OLFormGroup>
            <OLFormGroup controlId="contact-us-modal-sub-subject">
              <OLFormLabel>{t('what_do_you_need_help_with')}</OLFormLabel>
              <OLFormSelect name="subSubject" required defaultValue="">
                <option value="" disabled>
                  {t('please_select')}…
                </option>
                {/* Keep in sync with TOPICS in ContactPageController.mjs */}
                <option value="using_latex">{t('using_latex')}</option>
                <option value="using_the_overleaf_editor">
                  {t('using_the_overleaf_editor')}
                </option>
                <option value="logging_in_or_managing_your_account">
                  {t('logging_in_or_managing_your_account')}
                </option>
                <option value="other">{t('other')}</option>
              </OLFormSelect>
            </OLFormGroup>
            <OLFormGroup controlId="contact-us-modal-project-url">
              <OLFormLabel>
                {t('project_url')} ({t('optional')})
              </OLFormLabel>
              <OLFormControl
                name="projectUrl"
                maxLength={2000}
                defaultValue={
                  autofillProjectUrl
                    ? window.location.origin + window.location.pathname
                    : ''
                }
              />
            </OLFormGroup>
            <OLFormGroup controlId="contact-us-modal-message">
              <OLFormLabel>{t('let_us_know_how_we_can_help')}</OLFormLabel>
              <OLFormControl
                as="textarea"
                name="message"
                required
                maxLength={10000}
                className="contact-us-modal-textarea"
              />
            </OLFormGroup>
          </OLModalBody>
          <OLModalFooter>
            <OLButton
              type="submit"
              variant="primary"
              isLoading={isLoading}
              loadingLabel={t('sending')}
            >
              {t('send_message')}
            </OLButton>
          </OLModalFooter>
        </>
      )}
    </OLForm>
  )
}
