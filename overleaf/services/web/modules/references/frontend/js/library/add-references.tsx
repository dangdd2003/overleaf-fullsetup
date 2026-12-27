import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import Notification from '@/shared/components/notification'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormText from '@/shared/components/ol/ol-form-text'
import {
  OLDropdown,
  OLDropdownItem,
  OLDropdownMenu,
  OLDropdownToggle,
} from '@/shared/components/ol/ol-dropdown-menu'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import EntryForm, { EntryFormValue } from '../shared/entry-form'
import { displayTitle, displayYear, formatAuthors } from '../shared/format'
import type { PastedEntry } from '../shared/pasted-entry'
import { isValidEntry } from '../shared/validate'
import LibraryCheckbox from './library-checkbox'

export type AddMode = 'paste' | 'upload' | 'manual'

type MenuProps = {
  onChoose: (mode: AddMode) => void
  // A project's .bib file has no upload
  canUpload?: boolean
}

function AddMenuItems({ onChoose, canUpload = true }: MenuProps) {
  const { t } = useTranslation()
  return (
    <>
      <li role="none">
        <OLDropdownItem
          as="button"
          description="BibTeX, DOI"
          onClick={() => onChoose('paste')}
        >
          {t('paste_references')}
        </OLDropdownItem>
      </li>
      {canUpload && (
        <li role="none">
          <OLDropdownItem as="button" onClick={() => onChoose('upload')}>
            {t('upload_bib_file')}
          </OLDropdownItem>
        </li>
      )}
      <li role="none">
        <OLDropdownItem as="button" onClick={() => onChoose('manual')}>
          {t('enter_manually')}
        </OLDropdownItem>
      </li>
    </>
  )
}

/** The toolbar's Add menu. */
export function AddReferencesButton({
  onChoose,
  canUpload,
  size,
  disabled,
}: MenuProps & { size?: 'sm'; disabled?: boolean }) {
  const { t } = useTranslation()
  return (
    <OLDropdown align="end">
      <OLDropdownToggle
        as={OLButton}
        variant="secondary"
        size={size}
        disabled={disabled}
        className="custom-toggle"
      >
        <MaterialIcon type="add" />
        {t('add')}
      </OLDropdownToggle>
      <OLDropdownMenu>
        <AddMenuItems onChoose={onChoose} canUpload={canUpload} />
      </OLDropdownMenu>
    </OLDropdown>
  )
}

/** The empty state's Add references menu. */
export function AddReferencesPrimaryButton({ onChoose }: MenuProps) {
  const { t } = useTranslation()
  return (
    <OLDropdown>
      <OLDropdownToggle
        as={OLButton}
        variant="primary"
        className="library-empty-state-add-btn"
      >
        {t('add_references')}
      </OLDropdownToggle>
      <OLDropdownMenu>
        <AddMenuItems onChoose={onChoose} />
      </OLDropdownMenu>
    </OLDropdown>
  )
}

const EMPTY: EntryFormValue = { type: '', key: '', fields: {} }

/** Enter manually: one entry in the form. */
export function AddEntryModal({
  show,
  takenKeys,
  isPresent,
  presentLabel,
  onHide,
  onSave,
  errorMessage,
}: {
  show: boolean
  takenKeys: string[]
  isPresent: (entry: PastedEntry) => boolean
  presentLabel: string
  onHide: () => void
  onSave: (entries: PastedEntry[]) => Promise<void>
  errorMessage: (error: unknown) => string
}) {
  const { t } = useTranslation()
  const [value, setValue] = useState<EntryFormValue>(EMPTY)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => {
    setValue(EMPTY)
    setError(null)
    onHide()
  }

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await onSave([value])
      close()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <OLModal themed show={show} onHide={close} scrollable>
      <OLModalHeader>
        <OLModalTitle>{t('add_reference')}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody className="bibtex-entry-form-modal">
        <EntryForm value={value} onChange={setValue} takenKeys={takenKeys} />
        {isPresent(value) && <WarningBadge label={presentLabel} />}
        {error && <Notification type="error" content={error} />}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={close}>
          {t('cancel')}
        </OLButton>
        <OLButton
          variant="primary"
          onClick={save}
          // A blank key is generated on save
          disabled={
            busy ||
            !value.type ||
            !isValidEntry({ ...value, key: value.key || 'key' })
          }
          isLoading={busy}
        >
          {t('save')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}

type Preview = { entries: PastedEntry[]; errors: string[] }

/**
 * Paste references, or the entries of an uploaded file: a text box, then a
 * preview where the entries to add are ticked.
 */
export function ImportReferencesModal({
  show,
  uploaded = null,
  isPresent,
  presentLabel,
  onParse,
  onHide,
  onSave,
  onUploadAgain,
  errorMessage,
}: {
  show: boolean
  /** The entries of an uploaded file, which skip the text box */
  uploaded?: Preview | null
  /** Whether the entry is already where it would be added */
  isPresent: (entry: PastedEntry) => boolean
  presentLabel: string
  onParse: (text: string) => Promise<Preview>
  onHide: () => void
  onSave: (entries: PastedEntry[]) => Promise<void>
  onUploadAgain?: () => void
  errorMessage: (error: unknown) => string
}) {
  const { t } = useTranslation()
  const id = useId()
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (show) setPreview(uploaded)
  }, [show, uploaded])

  const close = () => {
    setText('')
    setPreview(null)
    setError(null)
    onHide()
  }

  const parse = async () => {
    setBusy(true)
    setError(null)
    try {
      setPreview(await onParse(text))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <OLModal themed show={show} onHide={close} scrollable>
      {preview ? (
        <ImportPreview
          preview={preview}
          source={uploaded ? 'upload' : 'paste'}
          isPresent={isPresent}
          presentLabel={presentLabel}
          onBack={
            uploaded && onUploadAgain ? onUploadAgain : () => setPreview(null)
          }
          onCancel={close}
          onSave={async entries => {
            await onSave(entries)
            close()
          }}
          errorMessage={errorMessage}
        />
      ) : (
        <>
          <OLModalHeader>
            <OLModalTitle>{t('add_reference')}</OLModalTitle>
          </OLModalHeader>
          <OLModalBody className="bibtex-import-form">
            <OLForm
              id={`${id}-form`}
              noValidate
              onSubmit={event => {
                event.preventDefault()
                parse()
              }}
            >
              <OLFormGroup controlId={`${id}-input`}>
                <OLFormLabel>{t('reference')}</OLFormLabel>
                <OLFormControl
                  as="textarea"
                  rows={6}
                  className="bibtex-import-textarea"
                  value={text}
                  onChange={event => setText(event.target.value)}
                  aria-describedby={`${id}-help`}
                />
                <OLFormText id={`${id}-help`}>
                  {t('paste_bibtex_or_dois_here')}
                </OLFormText>
              </OLFormGroup>
            </OLForm>
            {error && <Notification type="error" content={error} />}
          </OLModalBody>
          <OLModalFooter>
            <OLButton variant="secondary" onClick={close}>
              {t('cancel')}
            </OLButton>
            <OLButton
              variant="primary"
              type="submit"
              form={`${id}-form`}
              disabled={!text.trim()}
              isLoading={busy}
              loadingLabel={t('loading')}
            >
              {t('preview')}
            </OLButton>
          </OLModalFooter>
        </>
      )}
    </OLModal>
  )
}

function ImportPreview({
  preview,
  source,
  isPresent,
  presentLabel,
  onBack,
  onCancel,
  onSave,
  errorMessage,
}: {
  preview: Preview
  source: 'upload' | 'paste'
  isPresent: (entry: PastedEntry) => boolean
  presentLabel: string
  onBack: () => void
  onCancel: () => void
  onSave: (entries: PastedEntry[]) => Promise<void>
  errorMessage: (error: unknown) => string
}) {
  const { t } = useTranslation()
  const { entries, errors } = preview
  const [checked, setChecked] = useState(() => new Set(entries.keys()))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [noneChecked, setNoneChecked] = useState(false)
  const checkAllRef = useRef<HTMLInputElement | null>(null)
  const allChecked = entries.length > 0 && checked.size === entries.length

  useEffect(() => {
    if (checkAllRef.current) {
      checkAllRef.current.indeterminate = checked.size > 0 && !allChecked
    }
  }, [checked, allChecked])

  const toggle = (index: number) => {
    const next = new Set(checked)
    if (next.has(index)) next.delete(index)
    else next.add(index)
    setChecked(next)
  }

  const save = async () => {
    if (checked.size === 0) {
      setNoneChecked(true)
      return
    }
    setNoneChecked(false)
    setBusy(true)
    setError(null)
    try {
      await onSave(entries.filter((_, index) => checked.has(index)))
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <>
      <OLModalHeader>
        <OLButton
          variant="ghost"
          leadingIcon="arrow_back"
          onClick={onBack}
          className="ps-0"
        >
          {t('back')}
        </OLButton>
        <OLModalTitle className="visually-hidden">{t('preview')}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {entries.length === 0 ? (
          <div className="bibtex-import-preview-empty">
            {source === 'upload'
              ? t('no_references_found_in_this_file')
              : t('no_references_found')}
          </div>
        ) : (
          <>
            <div className="bibtex-import-preview-header">
              <LibraryCheckbox
                className="bibtex-import-preview-check-all"
                checked={allChecked}
                onChange={() =>
                  setChecked(allChecked ? new Set() : new Set(entries.keys()))
                }
                inputRef={checkAllRef}
                ariaLabel={t('select_all')}
              />
              <div className="bibtex-import-preview-count">
                {t('reference_count', { count: checked.size })}
              </div>
            </div>
            <div className="bibtex-import-preview-list">
              {entries.map((entry, index) => (
                <ImportCard
                  key={`${entry.key}-${index}`}
                  entry={entry}
                  warning={isPresent(entry) ? presentLabel : undefined}
                  checked={checked.has(index)}
                  onChange={() => toggle(index)}
                />
              ))}
            </div>
          </>
        )}
        {errors.length > 0 && (
          <Notification
            type="warning"
            className="mt-3 mb-0"
            content={
              <>
                {t('some_dois_could_not_be_resolved')}
                <ul className="bibtex-import-preview-errors">
                  {errors.map((message, index) => (
                    <li key={index}>{message}</li>
                  ))}
                </ul>
              </>
            }
          />
        )}
        {error && (
          <Notification type="error" content={error} className="mt-3 mb-0" />
        )}
      </OLModalBody>
      <OLModalFooter>
        <div className="bibtex-import-preview-footer">
          {noneChecked && (
            <div
              className="bibtex-import-preview-footer-warning"
              role="alert"
            >
              <MaterialIcon type="error" unfilled />
              <span>{t('select_reference')}</span>
            </div>
          )}
          <div className="bibtex-import-preview-footer-actions">
            {entries.length > 0 && (
              <div className="bibtex-import-preview-footer-count">
                {t('reference_count', { count: checked.size })}
              </div>
            )}
            <div className="bibtex-import-preview-footer-buttons">
              <OLButton variant="secondary" onClick={onCancel}>
                {t('cancel')}
              </OLButton>
              {entries.length > 0 && (
                <OLButton
                  variant="primary"
                  onClick={save}
                  disabled={busy}
                  isLoading={busy}
                >
                  {t('save')}
                </OLButton>
              )}
            </div>
          </div>
        </div>
      </OLModalFooter>
    </>
  )
}

function ImportCard({
  entry,
  warning,
  checked,
  onChange,
}: {
  entry: PastedEntry
  warning?: string
  checked: boolean
  onChange: () => void
}) {
  const { t } = useTranslation()
  const authors = formatAuthors(entry.fields)
  const year = displayYear(entry.fields)
  const title = displayTitle(entry.fields)
  return (
    <div className="bibtex-import-preview-card">
      <LibraryCheckbox
        checked={checked}
        onChange={onChange}
        ariaLabel={entry.key}
      />
      <div className="bibtex-import-preview-card-content">
        {entry.key && (
          <div className="bibtex-import-preview-card-key" translate="no">
            {entry.key}
          </div>
        )}
        <div className="bibtex-import-preview-card-details">
          {(authors || year) && (
            <div className="bibtex-import-preview-card-heading">
              {[authors, year && `(${year})`].filter(Boolean).join(' ')}
            </div>
          )}
          {title && <div className="bibtex-import-preview-card-field">{title}</div>}
        </div>
        <div className="bibtex-import-preview-card-tags">
          {entry.unclosed && (
            <WarningBadge label={t('entry_may_be_incomplete')} />
          )}
          {warning && <WarningBadge label={warning} />}
        </div>
      </div>
    </div>
  )
}

function WarningBadge({ label }: { label: string }) {
  return (
    <OLBadge
      bg="warning-light-bg"
      text="warning"
      className="bibtex-already-in-library"
      prepend={<MaterialIcon type="warning" unfilled />}
    >
      {label}
    </OLBadge>
  )
}
