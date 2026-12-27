import { useEffect, useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormFeedback from '@/shared/components/ol/ol-form-feedback'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormText from '@/shared/components/ol/ol-form-text'
import OLButton from '@/shared/components/ol/ol-button'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import MaterialIcon from '@/shared/components/material-icon'
import {
  getAllEntryTypes,
  getEntryType,
  getTypeFields,
} from '@shared/bibtex/entry-types.mts'
import { BIBTEX_IDENTIFIER_REGEX } from '@shared/bibtex/bibtex-identifier.mts'
import { generateCitationKey } from '../../../shared/generated-key.mts'
import { baseCitationKey } from './citation-key'
import { hasBalancedBraces, isValidKey } from './validate'
import type { RawFields } from './format'
import ButtonAutoComplete from './button-auto-complete'
import { fieldGroups, fieldHelp, useBibtexLabels } from './fields'
import '../../stylesheets/entry-form.scss'
import classNames from 'classnames'
import AutoExpandingTextArea from '@/shared/components/auto-expanding-text-area'

export type EntryFormValue = {
  type: string
  key: string
  fields: RawFields
}

type EntryFormProps = {
  value: EntryFormValue
  onChange: (value: EntryFormValue) => void
  takenKeys: string[]
  readOnly?: boolean
  /** Fields edited somewhere else, such as the abstract in its own tab */
  omitFields?: string[]
  /** Called when Add field picks one of omitFields */
  onOmittedFieldRequested?: (name: string) => void
}

export default function EntryForm({
  value,
  onChange,
  takenKeys,
  readOnly = false,
  omitFields = [],
  onOmittedFieldRequested,
}: EntryFormProps) {
  const { t } = useTranslation()
  const labels = useBibtexLabels()
  // The panel and a dialog can show a form at the same time
  const id = useId()
  const fieldId = (name: string) => `${id}-field-${name}`
  const [keyTouched, setKeyTouched] = useState(value.key !== '')
  const keyInvalid = value.key !== '' && !isValidKey(value.key)
  const entryType = value.type ? getEntryType(value.type) : null
  const types = useMemo(() => getAllEntryTypes(), [])

  // The key follows the first author and year until the user edits it
  const base = baseCitationKey(value.fields)
  useEffect(() => {
    if (keyTouched) return
    if (!base) return
    const key = generateCitationKey(
      base,
      value.type,
      value.fields,
      new Set(takenKeys)
    )
    if (key !== value.key) onChange({ ...value, key })
  }, [base, keyTouched, takenKeys, value, onChange])

  // The type's own fields always show; any other field is optional
  const typeFields = value.type
    ? getTypeFields(value.type).filter(name => !omitFields.includes(name))
    : []
  const optionalFields = Object.keys(value.fields).filter(
    name => !typeFields.includes(name) && !omitFields.includes(name)
  )
  const [optionalOpen, setOptionalOpen] = useState(false)

  const present = new Set(Object.keys(value.fields).map(name => name.toLowerCase()))
  const canAdd = (name: string) => {
    const trimmed = name.trim()
    return (
      BIBTEX_IDENTIFIER_REGEX.test(trimmed) &&
      !present.has(trimmed.toLowerCase()) &&
      !typeFields.includes(trimmed.toLowerCase())
    )
  }
  const addItems = fieldGroups(t).flatMap(group =>
    group.fields
      .filter(name => omitFields.includes(name) || canAdd(name))
      .map(name => ({ value: name, label: labels.field(name), group: group.label }))
  )

  const setField = (name: string, text: string) => {
    onChange({ ...value, fields: { ...value.fields, [name]: text } })
  }

  const removeField = (name: string) => {
    const fields = { ...value.fields }
    delete fields[name]
    onChange({ ...value, fields })
  }

  const addField = (raw: string) => {
    const name = raw.trim().toLowerCase()
    if (omitFields.includes(name)) onOmittedFieldRequested?.(name)
    else if (canAdd(name)) setField(name, '')
  }

  const fieldInput = (name: string) => (
    <AutoExpandingTextArea
      id={fieldId(name)}
      className={classNames('form-control', {
        'is-invalid': !hasBalancedBraces(value.fields[name] ?? ''),
      })}
      rows={1}
      value={value.fields[name] ?? ''}
      readOnly={readOnly}
      aria-describedby={fieldHelp(name, t) ? `${fieldId(name)}-help` : undefined}
      onChange={e => setField(name, e.target.value)}
    />
  )

  const helpText = (name: string) => {
    const help = fieldHelp(name, t)
    return (
      <>
        {!hasBalancedBraces(value.fields[name] ?? '') && (
          <OLFormFeedback type="invalid" className="d-block">
            {t('ai_assist_latex_braces_unbalanced')}
          </OLFormFeedback>
        )}
        {help && <OLFormText id={`${fieldId(name)}-help`}>{help}</OLFormText>}
      </>
    )
  }

  return (
    <div className="bibtex-entry-form">
      <OLFormGroup>
        <OLFormLabel htmlFor={`${id}-type`}>{t('entry_type')}</OLFormLabel>
        <ButtonAutoComplete
          items={types.map(type => ({ value: type.key, label: labels.type(type.key) }))}
          placeholder={t('enter_type')}
          label={t('entry_type')}
          allowCreate={type => BIBTEX_IDENTIFIER_REGEX.test(type.trim())}
          matchWidth
          onFieldChange={type => {
            const trimmed = type.trim()
            if (BIBTEX_IDENTIFIER_REGEX.test(trimmed)) {
              onChange({ ...value, type: trimmed })
            }
          }}
          renderTrigger={(toggle, ref) => (
            <button
              ref={ref}
              type="button"
              id={`${id}-type`}
              className="form-control text-start d-flex justify-content-between align-items-center w-100 entry-type-selector-btn"
              disabled={readOnly}
              onClick={toggle}
            >
              <span>{value.type ? labels.type(value.type) : t('select')}</span>
              <MaterialIcon type="keyboard_arrow_down" />
            </button>
          )}
        />
      </OLFormGroup>

      {!entryType ? (
        <OLFormText>{t('select_a_type_to_see_the_required_fields')}</OLFormText>
      ) : (
        <>
          <OLFormGroup controlId={`${id}-key`}>
            <OLFormLabel>{t('citation_key')}</OLFormLabel>
            <OLFormControl
              type="text"
              value={value.key}
              readOnly={readOnly}
              aria-describedby={readOnly ? undefined : `${id}-key-help`}
              isInvalid={keyInvalid}
              onChange={e => {
                setKeyTouched(true)
                onChange({ ...value, key: e.target.value.trim() })
              }}
            />
            {keyInvalid && (
              <OLFormFeedback type="invalid" className="d-block">
                {t('library_invalid_key')}
              </OLFormFeedback>
            )}
            {!readOnly && (
              <OLFormText id={`${id}-key-help`}>
                {t('auto_generated_from_the_author_and_year_if_left_blank')}
              </OLFormText>
            )}
          </OLFormGroup>

          {typeFields.map(name => (
            <OLFormGroup key={name} controlId={fieldId(name)}>
              <OLFormLabel>{labels.field(name)}</OLFormLabel>
              {fieldInput(name)}
              {helpText(name)}
            </OLFormGroup>
          ))}

          {(!readOnly || optionalFields.length > 0) && (
            <div className="ms-2">
              <button
                type="button"
                className="bibtex-collapsible-heading"
                aria-expanded={optionalOpen}
                onClick={() => setOptionalOpen(!optionalOpen)}
              >
                <span className="form-label mb-0">{t('optional')}</span>
                <MaterialIcon
                  type={optionalOpen ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                  className="bibtex-collapsible-heading-icon"
                />
              </button>
              {optionalOpen &&
                optionalFields.map(name => (
                  <OLFormGroup
                    key={name}
                    controlId={fieldId(name)}
                    className="mb-3"
                  >
                    <OLFormLabel>{labels.field(name)}</OLFormLabel>
                    <div className="d-flex align-items-center gap-1">
                      {fieldInput(name)}
                      {!readOnly && (
                        <OLIconButton
                          icon="close"
                          variant="ghost"
                          size="sm"
                          accessibilityLabel={t('delete')}
                          onClick={() => removeField(name)}
                        />
                      )}
                    </div>
                    {helpText(name)}
                  </OLFormGroup>
                ))}
              {optionalOpen && !readOnly && (
                <ButtonAutoComplete
                  placeholder={t('enter_field_name')}
                  label={t('add_optional_field')}
                  useFuzzySearch
                  expandUp
                  items={addItems}
                  allowCreate={canAdd}
                  onFieldChange={addField}
                  renderTrigger={(toggle, ref) => (
                    <OLButton
                      ref={ref}
                      variant="ghost"
                      className="bibtex-add-field-button"
                      leadingIcon="add"
                      onClick={toggle}
                    >
                      {t('add_field')}
                    </OLButton>
                  )}
                />
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
