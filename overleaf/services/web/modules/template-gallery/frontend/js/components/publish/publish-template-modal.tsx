/* eslint-disable jsx-a11y/no-autofocus */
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
import OLForm from '@/shared/components/ol/ol-form'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormSelect from '@/shared/components/ol/ol-form-select'
import OLFormText from '@/shared/components/ol/ol-form-text'
import OLButton from '@/shared/components/ol/ol-button'
import {
  CATEGORIES,
  LICENSES,
  LIMITS,
  TEMPLATE_MANAGEMENT_PATH,
  publishErrorMessage,
  publishProjectTemplate,
  publishUploadedTemplate,
  withdrawProjectTemplate,
  type License,
  type ProjectTemplate,
  type ProjectTemplateResponse,
  type PublishFields,
} from './publish-api'

type PublishTemplateModalProps = {
  show: boolean
  onHide(): void
  // The project to publish, or the token of an uploaded template
  source: { projectId: string } | { token: string }
  projectName: string
  userName: string
  data: ProjectTemplateResponse
  onChanged(data: ProjectTemplateResponse): void
  // Opened from the template management page, which has its own actions
  inManagement?: boolean
}

function initialFields(
  template: ProjectTemplate | null,
  projectName: string,
  userName: string
): PublishFields {
  const content = template?.draft || template
  if (content) {
    // An upload that was never submitted only has a title
    const isNew = template?.state === 'uploaded'
    return {
      title: content.title,
      author: isNew ? userName.slice(0, LIMITS.author) : content.author,
      description: content.description,
      license: isNew ? 'cc_by_4.0' : content.license,
      category: content.category,
    }
  }
  return {
    title: projectName.slice(0, LIMITS.title),
    author: userName.slice(0, LIMITS.author),
    description: '',
    license: 'cc_by_4.0',
    category: '',
  }
}

function TemplateStatus({ template }: { template: ProjectTemplate }) {
  const { t } = useTranslation()
  const link = (
    <a href={template.href} target="_blank" rel="noopener noreferrer">
      {t('view_in_template_gallery')}
    </a>
  )
  const reason = template.review?.reason
  const rejected =
    template.review?.state === 'rejected' && (
      <>
        {t('template_gallery_publish_rejected')}
        {reason ? <> {t('template_gallery_publish_reason', { reason })}</> : null}
      </>
    )

  if (template.state === 'published') {
    return (
      <Notification
        type={template.draft ? 'info' : 'success'}
        className="mb-3"
        content={
          <>
            {t('this_is_your_template')} {link}
            {template.draft ? (
              <div>{t('template_gallery_publish_update_pending')}</div>
            ) : rejected ? (
              <div>{rejected}</div>
            ) : null}
          </>
        }
      />
    )
  }
  if (template.state === 'pending') {
    return (
      <Notification
        type="info"
        className="mb-3"
        content={<>{t('template_gallery_publish_pending')} {link}</>}
      />
    )
  }
  if (template.state === 'rejected') {
    return <Notification type="warning" className="mb-3" content={rejected} />
  }
  if (template.state === 'uploaded') return null
  if (template.review?.state === 'withdrawn') {
    return (
      <Notification
        type="info"
        className="mb-3"
        content={t('template_gallery_publish_withdrawn')}
      />
    )
  }
  return (
    <Notification
      type="warning"
      className="mb-3"
      content={t('template_gallery_publish_unpublished')}
    />
  )
}

export default function PublishTemplateModal({
  show,
  onHide,
  source,
  projectName,
  userName,
  data,
  onChanged,
  inManagement = false,
}: PublishTemplateModalProps) {
  const { t } = useTranslation()
  const { mode, template } = data
  const [fields, setFields] = useState<PublishFields>(() =>
    initialFields(template, projectName, userName)
  )
  const [inFlight, setInFlight] = useState<'publish' | 'withdraw' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const valid = fields.title.trim().length > 0
  const expectedVersion = template?.draft?.version ?? template?.version ?? 0
  const projectId = 'projectId' in source ? source.projectId : null
  const withdrawable =
    !inManagement &&
    template &&
    (template.state === 'published' || template.state === 'pending')

  function update<K extends keyof PublishFields>(key: K, value: PublishFields[K]) {
    setFields(current => ({ ...current, [key]: value }))
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!valid || !mode || inFlight) return
    setError(null)
    setInFlight('publish')
    const body = { ...fields, expectedVersion }
    const request =
      'projectId' in source
        ? publishProjectTemplate(source.projectId, body)
        : publishUploadedTemplate(source.token, body)
    request
      .then(onChanged)
      .catch(err => setError(publishErrorMessage(t, err)))
      .finally(() => setInFlight(null))
  }

  function handleWithdraw() {
    if (inFlight || !projectId) return
    setError(null)
    setInFlight('withdraw')
    withdrawProjectTemplate(projectId, expectedVersion)
      .then(result => onChanged({ mode, template: result.template }))
      .catch(err => setError(publishErrorMessage(t, err)))
      .finally(() => setInFlight(null))
  }

  const submitLabel =
    mode === 'review'
      ? t('template_gallery_publish_submit')
      : template?.state === 'published'
        ? t('template_gallery_publish_update')
        : t('publish')
  const withdrawLabel = template?.draft
    ? t('template_gallery_publish_withdraw_update')
    : template?.state === 'pending'
      ? t('template_gallery_publish_withdraw')
      : t('unpublish')

  return (
    <OLModal show={show} onHide={onHide} id="publish-template-modal" themed>
      <OLModalHeader>
        <OLModalTitle>
          {inManagement && projectId && !template
            ? t('template_management_publish_project')
            : t('publish_as_template')}
        </OLModalTitle>
      </OLModalHeader>

      <OLModalBody>
        {template && <TemplateStatus template={template} />}
        {!mode && (
          <Notification
            type="warning"
            className="mb-3"
            content={t('template_gallery_publish_submissions_disabled')}
          />
        )}
        {mode && projectId && (
          <Notification
            type="info"
            className="mb-3"
            content={t('template_gallery_publish_snapshot')}
          />
        )}

        <OLForm id="publish-template-form" onSubmit={handleSubmit}>
          <OLFormGroup controlId="publish-template-title">
            <OLFormLabel>{t('title')}</OLFormLabel>
            <OLFormControl
              type="text"
              required
              maxLength={LIMITS.title}
              value={fields.title}
              disabled={!mode || Boolean(inFlight)}
              onChange={event => update('title', event.target.value)}
              autoFocus
            />
          </OLFormGroup>
          <OLFormGroup controlId="publish-template-author">
            <OLFormLabel>{t('author')}</OLFormLabel>
            <OLFormControl
              type="text"
              maxLength={LIMITS.author}
              value={fields.author}
              disabled={!mode || Boolean(inFlight)}
              onChange={event => update('author', event.target.value)}
            />
          </OLFormGroup>
          <OLFormGroup controlId="publish-template-category">
            <OLFormLabel>{t('categories')}</OLFormLabel>
            <OLFormSelect
              value={fields.category}
              disabled={!mode || Boolean(inFlight)}
              onChange={event => update('category', event.target.value)}
            >
              <option value="">{t('template_gallery_publish_no_category')}</option>
              {CATEGORIES.map(category => (
                <option key={category.slug} value={category.slug}>
                  {t(category.titleKey)}
                </option>
              ))}
            </OLFormSelect>
          </OLFormGroup>
          <OLFormGroup controlId="publish-template-license">
            <OLFormLabel>{t('license')}</OLFormLabel>
            <OLFormSelect
              value={fields.license}
              disabled={!mode || Boolean(inFlight)}
              onChange={event => update('license', event.target.value as License)}
            >
              {LICENSES.map(license => (
                <option key={license.value} value={license.value}>
                  {license.label ?? t('template_gallery_license_other')}
                </option>
              ))}
            </OLFormSelect>
          </OLFormGroup>
          <OLFormGroup controlId="publish-template-description">
            <OLFormLabel>{t('template_description')}</OLFormLabel>
            <OLFormControl
              as="textarea"
              rows={6}
              maxLength={LIMITS.description}
              value={fields.description}
              disabled={!mode || Boolean(inFlight)}
              onChange={event => update('description', event.target.value)}
            />
            {mode === 'review' && (
              <OLFormText>{t('template_gallery_publish_review_help')}</OLFormText>
            )}
          </OLFormGroup>
        </OLForm>

        {!inManagement && (
          <a
            href={TEMPLATE_MANAGEMENT_PATH}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('template_management_view_all')}
          </a>
        )}
        {error && <Notification type="error" className="mt-3" content={error} />}
      </OLModalBody>

      <OLModalFooter>
        {withdrawable && (
          <OLButton
            variant="danger"
            className="me-auto"
            disabled={Boolean(inFlight)}
            isLoading={inFlight === 'withdraw'}
            onClick={handleWithdraw}
          >
            {withdrawLabel}
          </OLButton>
        )}
        <OLButton
          variant="secondary"
          disabled={Boolean(inFlight)}
          onClick={onHide}
        >
          {t('cancel')}
        </OLButton>
        {mode && (
          <OLButton
            variant="primary"
            type="submit"
            form="publish-template-form"
            disabled={Boolean(inFlight) || !valid}
            isLoading={inFlight === 'publish'}
          >
            {submitLabel}
          </OLButton>
        )}
      </OLModalFooter>
    </OLModal>
  )
}
