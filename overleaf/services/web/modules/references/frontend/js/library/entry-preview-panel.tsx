import { ComponentProps, useEffect, useRef, useState } from 'react'
import classNames from 'classnames'
import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import {
  OLDropdown,
  OLDropdownItem,
  OLDropdownMenu,
  OLDropdownToggle,
} from '@/shared/components/ol/ol-dropdown-menu'
import type { LibraryEntry } from '../../../types'
import EntryForm, { EntryFormValue } from '../shared/entry-form'
import { displayTitle, displayYear, formatAuthors } from '../shared/format'
import { isValidEntry } from '../shared/validate'
import { EntryKey, SyncedIcon } from './entry-card'

type Tab = 'details' | 'abstract'

type PanelProps = {
  entry: LibraryEntry | null
  /** Set when the panel stays on one entry whose id changes as it is edited */
  entryKey?: string | number
  trashed?: boolean
  readOnly: boolean
  /** The keys of the other entries */
  takenKeys: string[]
  /** The names of the required fields that are missing */
  missingFields?: string[]
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  onClose: () => void
  onSave: (
    entry: LibraryEntry,
    value: EntryFormValue,
    /** What the form started from */
    before: EntryFormValue
  ) => Promise<void>
  onDelete: (entry: LibraryEntry) => void
  onRestore?: (entry: LibraryEntry) => void
  downloadProps: ComponentProps<typeof OLDropdownItem>
  errorMessage: (error: unknown) => string
}

/** The panel on the right that shows and edits one reference. */
export default function EntryPreviewPanel(props: PanelProps) {
  const { t } = useTranslation()
  const { entry, entryKey, onClose } = props
  const open = entry !== null
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        ;(document.activeElement as HTMLElement | null)?.blur()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  useEffect(() => {
    if (open) ref.current?.focus({ preventScroll: true })
  }, [open])

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={classNames('bibtex-entry-preview-panel', {
        'bibtex-entry-preview-panel-open': open,
      })}
      role="region"
      aria-label={t('edit_reference')}
      aria-hidden={!open}
    >
      {entry && <PanelContent key={entryKey ?? entry.id} {...props} entry={entry} />}
    </div>
  )
}

function PanelContent({
  entry,
  trashed = false,
  readOnly,
  takenKeys,
  missingFields = [],
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onClose,
  onSave,
  onDelete,
  onRestore,
  downloadProps,
  errorMessage,
}: PanelProps & { entry: LibraryEntry }) {
  const { t } = useTranslation()
  const initial = { type: entry.type, key: entry.key, fields: entry.fields }
  const [draft, setDraft] = useState<EntryFormValue>(initial)
  const [saved, setSaved] = useState<EntryFormValue>(initial)
  const [tab, setTab] = useState<Tab>('details')
  const [error, setError] = useState<string | null>(null)

  const title = displayTitle(entry.fields)
  const authors = formatAuthors(entry.fields)
  const year = displayYear(entry.fields)

  // Shows what others change, unless the form has changes of its own
  const current = JSON.stringify(initial)
  const unchanged = JSON.stringify(draft) === JSON.stringify(saved)
  const [shown, setShown] = useState(current)
  if (shown !== current) {
    setShown(current)
    if (unchanged) {
      setDraft(initial)
      setSaved(initial)
    }
  }

  // Changes are saved when the focus leaves the form, like the official page
  const save = async () => {
    if (readOnly || unchanged) return
    if (!isValidEntry(draft)) return
    setError(null)
    try {
      await onSave(entry, draft, saved)
      setSaved(draft)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: 'details', label: t('details') },
    { id: 'abstract', label: t('abstract') },
  ]

  return (
    <>
      <div className="bibtex-entry-preview-header">
        <div className="bibtex-entry-preview-header-nav">
          <OLIconButton
            icon="chevron_left"
            unfilled
            variant="ghost"
            disabled={!hasPrev}
            onClick={onPrev}
            accessibilityLabel={t('previous_reference')}
          />
          <OLIconButton
            icon="chevron_right"
            unfilled
            variant="ghost"
            disabled={!hasNext}
            onClick={onNext}
            accessibilityLabel={t('next_reference')}
          />
        </div>
        <OLIconButton
          icon="close"
          unfilled
          variant="ghost"
          onClick={onClose}
          accessibilityLabel={t('close')}
        />
      </div>

      <div className="bibtex-entry-preview-content">
      <div className="bibtex-entry-preview-summary">
        <div className="bibtex-entry-preview-summary-content">
          <div className="bibtex-entry-preview-summary-key-row">
            <EntryKey entry={entry} variant="preview" />
            <SyncedIcon entry={entry} />
          </div>
          {title && (
            <div className="bibtex-entry-preview-summary-title">{title}</div>
          )}
          {(authors || year) && (
            <div className="bibtex-entry-preview-summary-meta">
              {authors && <span>{authors}</span>}
              {year && <span>{year}</span>}
            </div>
          )}
        </div>
        <OLDropdown
          align="end"
          className="bibtex-entry-preview-summary-actions"
        >
          <OLDropdownToggle
            as={OLButton}
            variant="ghost"
            size="sm"
            className="custom-toggle"
            aria-label={t('actions')}
          >
            <MaterialIcon type="more_vert" unfilled />
          </OLDropdownToggle>
          <OLDropdownMenu>
            {trashed ? (
              <li role="none">
                <OLDropdownItem
                  as="button"
                  leadingIcon="undo"
                  onClick={() => onRestore?.(entry)}
                >
                  {t('restore')}
                </OLDropdownItem>
              </li>
            ) : (
              <li role="none">
                <OLDropdownItem leadingIcon="download" {...downloadProps}>
                  {t('download')}
                </OLDropdownItem>
              </li>
            )}
            {(trashed || !readOnly) && (
              <li role="none">
                <OLDropdownItem
                  as="button"
                  leadingIcon={<MaterialIcon type="delete" unfilled />}
                  onClick={() => onDelete(entry)}
                >
                  {trashed ? t('delete_permanently') : t('delete')}
                </OLDropdownItem>
              </li>
            )}
          </OLDropdownMenu>
        </OLDropdown>
      </div>

      <div
        className={classNames('bibtex-entry-preview-body', {
          'bibtex-entry-preview-body-abstract': tab === 'abstract',
        })}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) {
            save()
          }
        }}
      >
        {missingFields.length > 0 && (
          <Notification
            type="warning"
            title={t('required_fields_missing')}
            content={missingFields.map(name => (
              <div key={name}>{name}</div>
            ))}
          />
        )}
        <div className="bibtex-entry-preview-tabs" role="tablist">
          {tabs.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`bibtex-entry-preview-tab-${id}`}
              aria-controls={`bibtex-entry-preview-panel-${id}`}
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              className={classNames('bibtex-entry-preview-tab', {
                'bibtex-entry-preview-tab-active': tab === id,
              })}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {error && <Notification type="error" content={error} />}
        <div
          id={`bibtex-entry-preview-panel-${tab}`}
          role="tabpanel"
          aria-labelledby={`bibtex-entry-preview-tab-${tab}`}
          className="bibtex-entry-preview-tabpanel"
        >
          {tab === 'details' ? (
            <EntryForm
              value={draft}
              onChange={setDraft}
              takenKeys={takenKeys}
              readOnly={readOnly}
              omitFields={['abstract']}
              onOmittedFieldRequested={() => setTab('abstract')}
            />
          ) : (
            <OLFormGroup
              controlId="library-abstract"
              className="bibtex-abstract-form-group"
            >
              <OLFormLabel>{t('abstract')}</OLFormLabel>
              <OLFormControl
                as="textarea"
                className="bibtex-abstract-textarea"
                value={draft.fields.abstract ?? ''}
                readOnly={readOnly}
                onChange={event =>
                  setDraft({
                    ...draft,
                    fields: { ...draft.fields, abstract: event.target.value },
                  })
                }
              />
            </OLFormGroup>
          )}
        </div>
      </div>
      </div>
    </>
  )
}
