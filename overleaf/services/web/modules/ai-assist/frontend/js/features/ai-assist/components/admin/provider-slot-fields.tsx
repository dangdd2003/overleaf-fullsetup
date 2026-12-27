import { type ChangeEvent, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLCol from '@/shared/components/ol/ol-col'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormFeedback from '@/shared/components/ol/ol-form-feedback'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormText from '@/shared/components/ol/ol-form-text'
import OLRow from '@/shared/components/ol/ol-row'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import { Select } from '@/shared/components/select'
import ProviderIcon from '../provider-icon'
import {
  DEFAULT_LIMITS,
  type ProviderModel,
  normalizeProviderBaseUrl,
} from '../../providers/types'
import AdminModelPicker from './admin-model-picker'
import {
  canReuseDraftApiKey,
  selectModel,
  DEFAULT_PROVIDER_BASE_URLS,
  PROVIDER_TYPES,
  type ProviderDraft,
  type ProviderFieldErrors,
} from './types'

export type SlotTestBarProps = {
  label: string
  disabled: boolean
  testing: boolean
  status: { id: number; type: 'success' | 'error'; text: string } | null
  onTest(): void
  onDismiss(): void
}

/** Shared per-slot connection test button and result notification. */
export function SlotTestBar({
  label,
  disabled,
  testing,
  status,
  onTest,
  onDismiss,
}: SlotTestBarProps) {
  return (
    <div className="ai-admin-slot-footer mt-3 pt-3 border-top">
      <div className="d-flex flex-wrap align-items-center gap-2">
        <OLButton
          variant="secondary"
          size="sm"
          type="button"
          leadingIcon="network_check"
          disabled={disabled || testing}
          isLoading={testing}
          onClick={onTest}
        >
          {label}
        </OLButton>
      </div>
      {status ? (
        <Notification
          key={status.id}
          type={status.type}
          content={status.text}
          ariaLive="polite"
          className="mt-3 mb-0"
          isDismissible
          onDismiss={onDismiss}
        />
      ) : null}
    </div>
  )
}

type ProviderSlotFieldsProps = {
  slot: 'primary' | 'fast'
  draft: ProviderDraft
  disabled?: boolean
  errors?: ProviderFieldErrors
  models: ProviderModel[]
  fetchingModels: boolean
  fetchError?: string | null
  testing: boolean
  testStatus: { id: number; type: 'success' | 'error'; text: string } | null
  onChange(next: ProviderDraft): void
  onClearFieldError?(field: keyof ProviderFieldErrors): void
  onFetchModels(options?: { silent?: boolean }): Promise<ProviderModel[]>
  onTest(): Promise<void>
  onDismissTestStatus(): void
}

/** Provider credential, model, and pricing fields for either the Primary or Fast slot. */
export default function ProviderSlotFields({
  slot,
  draft,
  disabled = false,
  errors,
  models,
  fetchingModels,
  fetchError,
  testing,
  testStatus,
  onChange,
  onClearFieldError,
  onFetchModels,
  onTest,
  onDismissTestStatus,
}: ProviderSlotFieldsProps) {
  const { t } = useTranslation()
  const idPrefix = useId()
  const [showApiKey, setShowApiKey] = useState(false)
  const lastAutoFetchedKeyRef = useRef<string | null>(null)
  const defaultLimits = DEFAULT_LIMITS[draft.type] ?? DEFAULT_LIMITS.openai
  const selectedProviderType =
    PROVIDER_TYPES.find(item => item.value === draft.type) ?? PROVIDER_TYPES[0]
  const reusingStoredKey = canReuseDraftApiKey(draft)
  const connectionKey = `${draft.type}|${draft.baseUrl.trim()}|${draft.apiKey.trim()}|${draft.clearApiKey}|${draft.hasApiKey}`

  const apiKeyToggle = (
    <OLTooltip
      id={`${idPrefix}-key-vis`}
      description={
        showApiKey
          ? t('ai_assist_admin_hide_api_key', 'Hide API key')
          : t('ai_assist_admin_show_api_key', 'Show API key')
      }
    >
      <button
        type="button"
        className="ai-admin-input-icon-btn"
        aria-label={
          showApiKey
            ? t('ai_assist_admin_hide_api_key', 'Hide API key')
            : t('ai_assist_admin_show_api_key', 'Show API key')
        }
        disabled={disabled}
        onClick={() => setShowApiKey(v => !v)}
      >
        <MaterialIcon type={showApiKey ? 'visibility_off' : 'visibility'} />
      </button>
    </OLTooltip>
  )

  return (
    <>
      <OLRow className="g-3 ai-admin-provider-grid">
        <OLCol xs={12} md={4}>
          <Select
            id={`${idPrefix}-type`}
            label={t('ai_assist_admin_provider', 'Provider')}
            items={PROVIDER_TYPES}
            selected={selectedProviderType}
            itemToKey={item => item.value}
            itemToString={item => item?.label ?? ''}
            itemToLeadingIcon={item =>
              item ? <ProviderIcon type={item.value} size={18} /> : undefined
            }
            selectedIcon
            disabled={disabled}
            onSelectedItemChanged={item => {
              if (!item || item.value === draft.type) return
              const prevDefault = DEFAULT_PROVIDER_BASE_URLS[draft.type]
              const nextBaseUrl =
                !draft.baseUrl.trim() ||
                normalizeProviderBaseUrl(draft.type, draft.baseUrl) ===
                  prevDefault
                  ? ''
                  : draft.baseUrl
              onClearFieldError?.('baseUrl')
              onClearFieldError?.('apiKey')
              onClearFieldError?.('model')
              onClearFieldError?.('contextWindow')
              onClearFieldError?.('maxOutputTokens')
              lastAutoFetchedKeyRef.current = null
              onChange({
                ...draft,
                type: item.value,
                baseUrl: nextBaseUrl,
                apiKey: '',
                clearApiKey: false,
                model: '',
                modelName: '',
                contextWindow: '',
                maxOutputTokens: '',
                ...(slot === 'primary' ? { fastModel: '' } : {}),
              })
            }}
          />
        </OLCol>

        <OLCol xs={12} md={8}>
          <OLFormGroup className="mb-0">
            <OLFormLabel htmlFor={`${idPrefix}-baseUrl`}>
              {t('ai_assist_provider_base_url', 'Base URL')}
            </OLFormLabel>
            <OLFormControl
              id={`${idPrefix}-baseUrl`}
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder={DEFAULT_PROVIDER_BASE_URLS[draft.type]}
              value={draft.baseUrl}
              disabled={disabled}
              isInvalid={Boolean(errors?.baseUrl)}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                onClearFieldError?.('baseUrl')
                onChange({ ...draft, baseUrl: e.target.value })
              }}
              onBlur={() => {
                if (draft.baseUrl.trim()) {
                  onChange({
                    ...draft,
                    baseUrl: normalizeProviderBaseUrl(
                      draft.type,
                      draft.baseUrl
                    ),
                  })
                }
              }}
            />
            {errors?.baseUrl ? (
              <OLFormFeedback type="invalid">{errors.baseUrl}</OLFormFeedback>
            ) : null}
          </OLFormGroup>
        </OLCol>

        <OLCol xs={12} md={6}>
          <OLFormGroup className="mb-0 ai-admin-api-key-field">
            <OLFormLabel htmlFor={`${idPrefix}-apiKey`}>
              {draft.type === 'ollama'
                ? t('ai_assist_provider_api_key_optional', 'API key (optional)')
                : t('ai_assist_provider_api_key', 'API key')}
            </OLFormLabel>
            <OLFormControl
              id={`${idPrefix}-apiKey`}
              type={showApiKey ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder={
                reusingStoredKey
                  ? t(
                      'ai_assist_admin_stored_key_preserved',
                      'Stored key preserved (enter new key to replace)'
                    )
                  : draft.type === 'ollama'
                    ? t(
                        'ai_assist_provider_api_key_ollama_placeholder',
                        'Optional for local Ollama'
                      )
                    : t('ai_assist_admin_enter_api_key', 'Enter API key')
              }
              value={draft.apiKey}
              disabled={disabled}
              isInvalid={Boolean(errors?.apiKey)}
              append={apiKeyToggle}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                onClearFieldError?.('apiKey')
                onChange({
                  ...draft,
                  apiKey: e.target.value,
                  clearApiKey: false,
                })
              }}
            />
            {reusingStoredKey && !draft.apiKey.trim() ? (
              <div className="ai-admin-key-status">
                <OLFormText type="info" unfilled>
                  {t(
                    'ai_assist_admin_encrypted_key_stored',
                    'Encrypted API key stored. Leave blank to keep it.'
                  )}
                </OLFormText>
                <OLButton
                  variant="link"
                  size="sm"
                  type="button"
                  className="p-0 flex-shrink-0"
                  disabled={disabled}
                  onClick={() =>
                    onChange({ ...draft, clearApiKey: true, apiKey: '' })
                  }
                >
                  {t('ai_assist_remove', 'Remove')}
                </OLButton>
              </div>
            ) : draft.hasApiKey && draft.clearApiKey && !draft.apiKey.trim() ? (
              <div className="ai-admin-key-status">
                <OLFormText type="info" unfilled>
                  {t(
                    'ai_assist_admin_stored_key_remove_on_save',
                    'Stored API key will be removed on save.'
                  )}
                </OLFormText>
                <OLButton
                  variant="link"
                  size="sm"
                  type="button"
                  className="p-0 flex-shrink-0"
                  disabled={disabled}
                  onClick={() => onChange({ ...draft, clearApiKey: false })}
                >
                  {t('ai_assist_undo', 'Undo')}
                </OLButton>
              </div>
            ) : null}
            {errors?.apiKey ? (
              <OLFormFeedback type="invalid" className="d-block">
                {errors.apiKey}
              </OLFormFeedback>
            ) : null}
          </OLFormGroup>
        </OLCol>

        <OLCol xs={12} md={6}>
          <AdminModelPicker
            id={`${idPrefix}-model`}
            label={
              slot === 'primary'
                ? t('ai_assist_admin_model_id', 'Model ID')
                : t('ai_assist_admin_fast_model_id', 'Fast model ID')
            }
            value={draft.model}
            placeholder={t(
              'ai_assist_admin_model_placeholder',
              'e.g. __models__',
              {
                models:
                  slot === 'primary'
                    ? 'gpt-4o, claude-sonnet-4-5'
                    : 'gpt-4o-mini, claude-haiku-4-5',
              }
            )}
            disabled={disabled}
            error={errors?.model}
            models={models}
            fetchingModels={fetchingModels}
            fetchError={fetchError}
            onChange={next => {
              onClearFieldError?.('model')
              const trimmed = next.trim()
              const matched =
                models.length > 0 && trimmed
                  ? models.find(entry => entry.id === trimmed)
                  : undefined
              onClearFieldError?.('contextWindow')
              onClearFieldError?.('maxOutputTokens')
              onChange(selectModel(draft, next, matched))
            }}
            onSelectModel={entry => {
              onClearFieldError?.('model')
              if (entry.contextWindow) onClearFieldError?.('contextWindow')
              if (entry.maxOutputTokens) onClearFieldError?.('maxOutputTokens')
              onChange(selectModel(draft, entry.id, entry))
            }}
            onBlur={() => {
              const trimmed = draft.model.trim()
              if (disabled || fetchingModels || !trimmed) return
              if (models.length > 0) {
                const matched =
                  models.find(entry => entry.id === trimmed) ??
                  models.find(
                    entry =>
                      entry.label.trim().toLowerCase() === trimmed.toLowerCase()
                  )
                if (matched) {
                  onChange(selectModel(draft, matched.id, matched))
                }
                return
              }
              if (
                (draft.type === 'ollama' ||
                  Boolean(draft.apiKey.trim()) ||
                  reusingStoredKey) &&
                lastAutoFetchedKeyRef.current !== connectionKey
              ) {
                lastAutoFetchedKeyRef.current = connectionKey
                void onFetchModels({ silent: true })
              }
            }}
            onFetchModels={() => onFetchModels()}
          />
        </OLCol>

        <OLCol xs={12} sm={6} md={3}>
          <OLFormGroup className="mb-0">
            <OLFormLabel htmlFor={`${idPrefix}-contextWindow`}>
              {t('ai_assist_admin_context_window', 'Context window')}
            </OLFormLabel>
            <OLFormControl
              id={`${idPrefix}-contextWindow`}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder={String(defaultLimits.contextWindow)}
              value={draft.contextWindow}
              disabled={disabled}
              isInvalid={Boolean(errors?.contextWindow)}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                onClearFieldError?.('contextWindow')
                onChange({ ...draft, contextWindow: e.target.value })
              }}
            />
            {errors?.contextWindow ? (
              <OLFormFeedback type="invalid">
                {errors.contextWindow}
              </OLFormFeedback>
            ) : null}
          </OLFormGroup>
        </OLCol>

        <OLCol xs={12} sm={6} md={3}>
          <OLFormGroup className="mb-0">
            <OLFormLabel htmlFor={`${idPrefix}-maxOutputTokens`}>
              {t('ai_assist_max_output_tokens', 'Max output tokens')}
            </OLFormLabel>
            <OLFormControl
              id={`${idPrefix}-maxOutputTokens`}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder={String(defaultLimits.maxOutputTokens)}
              value={draft.maxOutputTokens}
              disabled={disabled}
              isInvalid={Boolean(errors?.maxOutputTokens)}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                onClearFieldError?.('maxOutputTokens')
                onChange({ ...draft, maxOutputTokens: e.target.value })
              }}
            />
            {errors?.maxOutputTokens ? (
              <OLFormFeedback type="invalid">
                {errors.maxOutputTokens}
              </OLFormFeedback>
            ) : null}
          </OLFormGroup>
        </OLCol>

        <OLCol xs={12} sm={6} md={3}>
          <OLFormGroup className="mb-0">
            <OLFormLabel htmlFor={`${idPrefix}-inputRate`}>
              {t('ai_assist_admin_input_usd_per_m', 'Input USD / 1M tokens')}
            </OLFormLabel>
            <OLFormControl
              id={`${idPrefix}-inputRate`}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={draft.inputUsdPerMillion}
              disabled={disabled}
              isInvalid={Boolean(errors?.inputUsdPerMillion)}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                onClearFieldError?.('inputUsdPerMillion')
                onChange({ ...draft, inputUsdPerMillion: e.target.value })
              }}
            />
            {errors?.inputUsdPerMillion ? (
              <OLFormFeedback type="invalid">
                {errors.inputUsdPerMillion}
              </OLFormFeedback>
            ) : null}
          </OLFormGroup>
        </OLCol>

        <OLCol xs={12} sm={6} md={3}>
          <OLFormGroup className="mb-0">
            <OLFormLabel htmlFor={`${idPrefix}-outputRate`}>
              {t('ai_assist_admin_output_usd_per_m', 'Output USD / 1M tokens')}
            </OLFormLabel>
            <OLFormControl
              id={`${idPrefix}-outputRate`}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={draft.outputUsdPerMillion}
              disabled={disabled}
              isInvalid={Boolean(errors?.outputUsdPerMillion)}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                onClearFieldError?.('outputUsdPerMillion')
                onChange({ ...draft, outputUsdPerMillion: e.target.value })
              }}
            />
            {errors?.outputUsdPerMillion ? (
              <OLFormFeedback type="invalid">
                {errors.outputUsdPerMillion}
              </OLFormFeedback>
            ) : null}
          </OLFormGroup>
        </OLCol>
      </OLRow>

      <SlotTestBar
        label={
          slot === 'primary'
            ? t('ai_assist_admin_test_primary_model', 'Test primary model')
            : t('ai_assist_admin_test_fast_model', 'Test fast model')
        }
        disabled={disabled || !draft.model.trim()}
        testing={testing}
        status={testStatus}
        onTest={() => void onTest()}
        onDismiss={onDismissTestStatus}
      />
    </>
  )
}
