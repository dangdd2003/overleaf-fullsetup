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
import OLFormText from '@/shared/components/ol/ol-form-text'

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

  // Translated inline errors, by field name, instead of the browser's own
  const [errors, setErrors] = useState<Record<string, string>>({})

  const handleInvalid = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const field = event.target as HTMLInputElement
    setErrors(errors => ({
      ...errors,
      [field.name]: field.validity.valueMissing
        ? t('this_field_is_required')
        : t('invalid_email_format'),
    }))
    // preventDefault also stops the browser focusing the first invalid field
    const first = Array.from(field.form?.elements ?? []).find(
      element => (element as HTMLInputElement).validity?.valid === false
    )
    if (first === field) {
      field.focus()
    }
  }

  const handleChange = (event: FormEvent<HTMLFormElement>) => {
    const { name } = event.target as HTMLInputElement
    setErrors(errors => ({ ...errors, [name]: '' }))
  }

  const errorText = (name: string) =>
    errors[name] && <OLFormText type="error">{errors[name]}</OLFormText>

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    runAsync(postJSON('/support', { body })).catch(() => {})
  }

  return (
    <OLForm
      onSubmit={handleSubmit}
      onInvalid={handleInvalid}
      onChange={handleChange}
    >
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
                isInvalid={Boolean(errors.email)}
              />
              {errorText('email')}
            </OLFormGroup>
            <OLFormGroup controlId="contact-us-modal-subject">
              <OLFormLabel>{t('subject')}</OLFormLabel>
              <OLFormControl
                name="subject"
                required
                autoComplete="off"
                maxLength={255}
                isInvalid={Boolean(errors.subject)}
              />
              {errorText('subject')}
            </OLFormGroup>
            <OLFormGroup controlId="contact-us-modal-sub-subject">
              <OLFormLabel>{t('what_do_you_need_help_with')}</OLFormLabel>
              <OLFormSelect
                name="subSubject"
                required
                defaultValue=""
                isInvalid={Boolean(errors.subSubject)}
              >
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
                <option value="contacting_the_maintainer">
                  {t('contacting_the_maintainer')}
                </option>
                <option value="other">{t('other')}</option>
              </OLFormSelect>
              {errorText('subSubject')}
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
                isInvalid={Boolean(errors.message)}
              />
              {errorText('message')}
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
