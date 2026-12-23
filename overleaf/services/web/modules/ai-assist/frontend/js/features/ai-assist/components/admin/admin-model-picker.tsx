import {
  type ChangeEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import OLButton from '@/shared/components/ol/ol-button'
import { OLDropdownItem } from '@/shared/components/ol/ol-dropdown-menu'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormFeedback from '@/shared/components/ol/ol-form-feedback'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormText from '@/shared/components/ol/ol-form-text'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import type { ProviderModel } from '../../providers/types'

type AdminModelPickerProps = {
  id: string
  label: string
  value: string
  placeholder?: string
  disabled?: boolean
  error?: string
  models: ProviderModel[]
  fetchingModels: boolean
  fetchError?: string | null
  onChange(nextModelId: string): void
  onSelectModel(entry: ProviderModel): void
  onFetchModels(): Promise<ProviderModel[]>
  onBlur?(): void
}

function formatModelSubtitle(
  entry: ProviderModel,
  t: TFunction
): string | undefined {
  const parts: string[] = []
  if (entry.label && entry.label !== entry.id) {
    parts.push(entry.id)
  }
  if (entry.contextWindow) {
    parts.push(
      t('ai_assist_admin_model_ctx', 'ctx __tokens__', {
        tokens: entry.contextWindow.toLocaleString(),
      })
    )
  }
  if (entry.maxOutputTokens) {
    parts.push(
      t('ai_assist_admin_model_max_out', 'max out __tokens__', {
        tokens: entry.maxOutputTokens.toLocaleString(),
      })
    )
  }
  return parts.length > 0 ? parts.join(' · ') : undefined
}

/** React-handled model combobox that auto-fetches on open (no native datalist/select). */
export default function AdminModelPicker({
  id,
  label,
  value,
  placeholder,
  disabled = false,
  error,
  models,
  fetchingModels,
  fetchError,
  onChange,
  onSelectModel,
  onFetchModels,
  onBlur,
}: AdminModelPickerProps) {
  const { t } = useTranslation()
  const listboxId = useId()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const autoFetchedRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [filterQuery, setFilterQuery] = useState('')
  const [typedSinceOpen, setTypedSinceOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(0)

  const visibleModels = useMemo(() => {
    const query = filterQuery.trim()
      ? filterQuery.trim().toLowerCase()
      : typedSinceOpen
        ? value.trim().toLowerCase()
        : ''
    if (!query) return models
    return models.filter(
      entry =>
        entry.id.toLowerCase().includes(query) ||
        entry.label.toLowerCase().includes(query)
    )
  }, [models, filterQuery, typedSinceOpen, value])

  useEffect(() => {
    if (!open) {
      autoFetchedRef.current = false
      return
    }
    if (models.length === 0 && !fetchingModels && !autoFetchedRef.current) {
      autoFetchedRef.current = true
      void onFetchModels()
    }
  }, [open, models.length, fetchingModels, onFetchModels])

  useEffect(() => {
    if (!open) return
    function handleOutsideMouseDown(event: MouseEvent) {
      if (
        rootRef.current &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false)
        setFilterQuery('')
        setTypedSinceOpen(false)
      }
    }
    document.addEventListener('mousedown', handleOutsideMouseDown)
    return () => document.removeEventListener('mousedown', handleOutsideMouseDown)
  }, [open])

  function handleSelect(entry: ProviderModel) {
    onSelectModel(entry)
    setOpen(false)
    setFilterQuery('')
    setTypedSinceOpen(false)
    setHighlightedIndex(0)
  }

  function handleToggleMenu() {
    if (disabled) return
    if (open) {
      setOpen(false)
      setFilterQuery('')
      setTypedSinceOpen(false)
    } else {
      setOpen(true)
      setFilterQuery('')
      setTypedSinceOpen(false)
      setHighlightedIndex(0)
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) {
        setOpen(true)
        setHighlightedIndex(0)
      } else if (visibleModels.length > 0) {
        setHighlightedIndex(i => (i + 1) % visibleModels.length)
      }
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (open && visibleModels.length > 0) {
        setHighlightedIndex(
          i => (i - 1 + visibleModels.length) % visibleModels.length
        )
      }
      return
    }
    if (event.key === 'Enter' && open && visibleModels[highlightedIndex]) {
      event.preventDefault()
      handleSelect(visibleModels[highlightedIndex])
      return
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      setFilterQuery('')
      setTypedSinceOpen(false)
    }
  }

  const toggleButton = (
    <OLTooltip
      id={`${id}-toggle-tip`}
      description={
        open
          ? t('ai_assist_admin_hide_model_list', 'Hide model list')
          : t('ai_assist_admin_choose_model', 'Choose a model')
      }
    >
      <button
        type="button"
        className="ai-admin-input-icon-btn"
        aria-label={
          open
            ? t('ai_assist_admin_hide_label_list', 'Hide __label__ list', {
                label,
              })
            : t('ai_assist_admin_choose_label', 'Choose __label__', { label })
        }
        aria-expanded={open}
        disabled={disabled}
        onMouseDown={e => e.preventDefault()}
        onClick={handleToggleMenu}
      >
        <MaterialIcon
          type={open ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
        />
      </button>
    </OLTooltip>
  )

  return (
    <OLFormGroup className="mb-0">
      <OLFormLabel htmlFor={id}>{label}</OLFormLabel>
      <div
        className="select-wrapper ai-admin-model-picker"
        ref={rootRef}
      >
        <OLFormControl
          id={id}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listboxId}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          loading={fetchingModels}
          isInvalid={Boolean(error)}
          onChange={(e: ChangeEvent<HTMLInputElement>) => {
            onChange(e.target.value)
            if (open) {
              setTypedSinceOpen(true)
            }
            setHighlightedIndex(0)
          }}
          onBlur={onBlur}
          onKeyDown={handleMenuKeyDown}
          append={toggleButton}
        />
        {open ? (
          <div
            id={listboxId}
            role="listbox"
            aria-label={t('ai_assist_admin_label_list', '__label__ list', {
              label,
            })}
            className="dropdown-menu w-100 show ai-admin-model-menu"
          >
            {fetchingModels && models.length === 0 ? (
              <div className="ai-admin-model-empty d-flex align-items-center gap-2">
                <OLSpinner size="sm" />
                <span>
                  {t('ai_assist_provider_loading_models', 'Loading models…')}
                </span>
              </div>
            ) : models.length === 0 ? (
              <div className="ai-admin-model-empty d-flex align-items-center justify-content-between gap-2">
                <span>
                  {fetchError ||
                    t(
                      'ai_assist_admin_no_models_returned',
                      'No models returned. Type a model ID directly.'
                    )}
                </span>
                <OLButton
                  variant="link"
                  size="sm"
                  type="button"
                  className="p-0 flex-shrink-0"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => void onFetchModels()}
                >
                  {t('ai_assist_retry', 'Retry')}
                </OLButton>
              </div>
            ) : (
              <>
                <div className="ai-admin-model-menu-header">
                  {models.length > 5 ? (
                    <OLFormControl
                      type="text"
                      size="sm"
                      autoComplete="off"
                      aria-label={t(
                        'ai_assist_admin_filter_label',
                        'Filter __label__',
                        { label }
                      )}
                      placeholder={t(
                        'ai_assist_admin_filter_models_placeholder',
                        'Filter models…'
                      )}
                      value={filterQuery}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => {
                        setFilterQuery(e.target.value)
                        setHighlightedIndex(0)
                      }}
                      onKeyDown={handleMenuKeyDown}
                    />
                  ) : (
                    <span className="ai-admin-model-count">
                      {models.length === 1
                        ? t('ai_assist_admin_model_count_one', '1 model')
                        : t(
                            'ai_assist_admin_model_count_other',
                            '__count__ models',
                            { count: models.length }
                          )}
                    </span>
                  )}
                  <OLTooltip
                    id={`${id}-refresh-tip`}
                    description={t(
                      'ai_assist_admin_refresh_models',
                      'Refresh models'
                    )}
                  >
                    <button
                      type="button"
                      className="ai-admin-input-icon-btn flex-shrink-0"
                      aria-label={t(
                        'ai_assist_admin_refresh_label_list',
                        'Refresh __label__ list',
                        { label }
                      )}
                      disabled={disabled || fetchingModels}
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => void onFetchModels()}
                    >
                      <MaterialIcon type="refresh" />
                    </button>
                  </OLTooltip>
                </div>
                {visibleModels.length === 0 ? (
                  <div className="ai-admin-model-empty">
                    {t(
                      'ai_assist_admin_no_matching_models',
                      'No matching models. Keep typing to use a custom model ID.'
                    )}
                  </div>
                ) : (
                  <ul className="list-unstyled mb-0 ai-admin-model-options">
                    {visibleModels.map((entry, idx) => {
                      const isSelected = value.trim() === entry.id
                      return (
                        <li
                          role="none"
                          key={entry.id}
                          onMouseDown={e => e.preventDefault()}
                        >
                          <OLDropdownItem
                            as="button"
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            active={isSelected}
                            className={
                              idx === highlightedIndex
                                ? 'select-highlighted'
                                : undefined
                            }
                            trailingIcon={isSelected ? 'check' : undefined}
                            description={formatModelSubtitle(entry, t)}
                            onClick={() => handleSelect(entry)}
                          >
                            {entry.label || entry.id}
                          </OLDropdownItem>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </>
            )}
          </div>
        ) : null}
      </div>
      {error ? (
        <OLFormFeedback type="invalid" className="d-block">
          {error}
        </OLFormFeedback>
      ) : null}
      {fetchError && !open ? (
        <OLFormText type="error" unfilled>
          {fetchError}
        </OLFormText>
      ) : null}
    </OLFormGroup>
  )
}
