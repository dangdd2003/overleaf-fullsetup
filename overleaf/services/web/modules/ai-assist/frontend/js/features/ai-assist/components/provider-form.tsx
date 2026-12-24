import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormSelect from '@/shared/components/ol/ol-form-select'
import OLFormText from '@/shared/components/ol/ol-form-text'
import Notification from '@/shared/components/notification'
import { describeTestFailure } from '../providers/test-failure'
import ProviderIcon from './provider-icon'
import { AiAssistant } from '../assistant'
import {
  DEFAULT_BASE_URLS,
  DEFAULT_LIMITS,
  ProviderError,
  ProviderModel,
  ProviderSettings,
  ProviderType,
  normalizeProviderBaseUrl,
} from '../providers/types'
import { ACTION_NOTICE_MS, useAutoDismiss } from '@/shared/hooks/use-auto-dismiss'

/**
 * Parses a form field into a positive number, or `undefined` when the field
 * should be omitted entirely. Omitting (rather than storing `0` or `NaN`) is
 * what lets a cleared field fall back to the provider default: `resolveLimits`
 * only overrides the default for values it considers positive numbers.
 */
function numeric(value: string): number | undefined {
  const parsed = Number(value)
  return value.trim() !== '' && Number.isFinite(parsed) && parsed > 0
    ? parsed
    : undefined
}

/** Case-insensitive match of a typed model against a listed model's label. */
function labelMatches(entry: ProviderModel, value: string): boolean {
  return entry.label.trim().toLowerCase() === value.trim().toLowerCase()
}

const TYPES: { value: ProviderType; label: string }[] = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'google', label: 'Google Gemini' },
  { value: 'ollama', label: 'Ollama' },
]

const ALL_TYPES = TYPES.map(entry => entry.value)

type Probe =
  | { state: 'idle' }
  | { state: 'busy' }
  | { state: 'ok'; message: string }

export default function ProviderForm({
  initial,
  onSave,
  onCancel,
  types = ALL_TYPES,
  defaultBaseUrls = DEFAULT_BASE_URLS,
  idPrefix = 'ai-provider',
  slot,
}: {
  initial?: ProviderSettings
  onSave: (values: ProviderSettings) => void
  onCancel: () => void
  /** The provider types offered; the first is the default. */
  types?: ProviderType[]
  /** The base URL saved when the field is left blank. */
  defaultBaseUrls?: Record<ProviderType, string>
  /** Prefix of the controls' ids, so two forms can be open at once. */
  idPrefix?: string
  /** The model slot this form saves into; unset for the main model. */
  slot?: 'fastProvider'
}) {
  const { t } = useTranslation()
  const [type, setType] = useState<ProviderType>(initial?.type ?? types[0])
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '')
  const [model, setModel] = useState(initial?.model ?? '')
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? '')
  const [contextWindow, setContextWindow] = useState(
    initial?.contextWindow != null ? String(initial.contextWindow) : ''
  )
  const [maxOutputTokens, setMaxOutputTokens] = useState(
    initial?.maxOutputTokens != null ? String(initial.maxOutputTokens) : ''
  )
  // `type` is typed as `ProviderType`, but a value loaded from storage isn't
  // checked at runtime — a corrupted or stale entry can hold a type outside
  // the three-member union, and indexing `DEFAULT_LIMITS` with it would
  // otherwise be `undefined` and throw when rendering the placeholders below.
  const defaultLimits = DEFAULT_LIMITS[type] ?? DEFAULT_LIMITS.openai

  const [models, setModels] = useState<ProviderModel[]>(
    initial?.model && initial?.modelName
      ? [{ id: initial.model, label: initial.modelName }]
      : []
  )
  const [manualModel, setManualModel] = useState(
    !(initial?.model && initial?.modelName)
  )
  const [loadingModels, setLoadingModels] = useState(false)
  const [modelsMessage, setModelsMessage] = useState<string | null>(null)
  const [probe, setProbe] = useState<Probe>({ state: 'idle' })
  const [lastFailure, setLastFailure] = useState<string | null>(null)
  useAutoDismiss(Boolean(lastFailure), () => setLastFailure(null), ACTION_NOTICE_MS, lastFailure)
  useAutoDismiss(
    probe.state === 'ok',
    () => setProbe({ state: 'idle' }),
    ACTION_NOTICE_MS,
    probe
  )

  // Some endpoints report each model's own context window / output cap
  // alongside its listing. That's a better default than the hardcoded
  // fallback, so picking such a model fills the fields with its real values
  // (still editable, still overridable) instead of leaving them blank.
  const applyModelLimits = useCallback((entry?: ProviderModel) => {
    if (entry?.contextWindow) setContextWindow(String(entry.contextWindow))
    if (entry?.maxOutputTokens)
      setMaxOutputTokens(String(entry.maxOutputTokens))
  }, [])

  const current = (): ProviderSettings => {
    const trimmedModel = model.trim()
    let selected = models.find(entry => entry.id === trimmedModel)
    let effectiveModel = trimmedModel

    // Only an exact label match maps to a listed id: a suffix such as
    // "(auto)" is part of the model name the provider expects, not decoration
    if (!selected && trimmedModel && models.length > 0) {
      const matchedByLabel = models.find(entry =>
        labelMatches(entry, trimmedModel)
      )
      if (matchedByLabel) {
        selected = matchedByLabel
        effectiveModel = matchedByLabel.id
      }
    }

    const realName =
      selected?.label && selected.label !== effectiveModel
        ? selected.label
        : effectiveModel === initial?.model
          ? initial?.modelName
          : undefined
    const parsedContextWindow = numeric(contextWindow)
    const parsedMaxOutputTokens = numeric(maxOutputTokens)
    const fallbackBaseUrl = defaultBaseUrls[type] || DEFAULT_BASE_URLS[type]
    const effectiveBaseUrl = normalizeProviderBaseUrl(
      type,
      baseUrl,
      fallbackBaseUrl
    )
    const out: ProviderSettings = {
      type,
      baseUrl: effectiveBaseUrl,
      apiKey,
      model: effectiveModel,
      ...(realName ? { modelName: realName } : {}),
      ...(parsedContextWindow !== undefined
        ? { contextWindow: parsedContextWindow }
        : {}),
      ...(parsedMaxOutputTokens !== undefined
        ? { maxOutputTokens: parsedMaxOutputTokens }
        : {}),
    }
    if (slot) {
      out.slot = slot
    }
    return out
  }

  const onLoadModels = useCallback(async () => {
    setLoadingModels(true)
    setModelsMessage(null)
    setProbe({ state: 'idle' })
    try {
      const loaded = await new AiAssistant(current()).listModels()
      setModels(loaded)
      if (loaded.length > 0) {
        setManualModel(false)
        const selected = loaded.find(
          entry => entry.id === model || labelMatches(entry, model)
        )
        if (selected) {
          setModel(selected.id)
          applyModelLimits(selected)
        } else {
          setModel(loaded[0].id)
          applyModelLimits(loaded[0])
        }
      } else {
        setModelsMessage(
          t('ai_assist_provider_no_models', 'The provider returned no models.')
        )
      }
    } catch (error: any) {
      setModels([])
      const providerError = error as ProviderError
      setModelsMessage(
        providerError?.code === 'modelsUnsupported'
          ? t(
              'ai_assist_provider_models_unsupported',
              'This endpoint does not list models — type the model name yourself.'
            )
          : providerError?.message ||
              t(
                'ai_assist_provider_load_models_failed',
                'Could not load the model list.'
              )
      )
    } finally {
      setLoadingModels(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, baseUrl, apiKey, model])

  const onTest = useCallback(async () => {
    setLastFailure(null)
    setProbe({ state: 'busy' })
    try {
      const { latencyMs } = await new AiAssistant(current()).test()
      setLastFailure(null)
      setProbe({
        state: 'ok',
        message: t(
          'ai_assist_provider_connected_in_ms',
          'Connected in __ms__ ms.',
          { ms: latencyMs }
        ),
      })
    } catch (error: any) {
      setLastFailure(
        describeTestFailure(
          error as ProviderError,
          t('ai_assist_provider_test_failed', 'The connection test failed.')
        )
      )
      setProbe({ state: 'idle' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, baseUrl, apiKey, model])

  const onChangeType = useCallback((next: ProviderType) => {
    setType(next)
    // The old list belongs to the old endpoint.
    setModels([])
    setManualModel(true)
    setModelsMessage(null)
    setProbe({ state: 'idle' })
    // A different provider: the old failure is not about it
    setLastFailure(null)
    if (apiKey === '••••••••' || next !== initial?.type) {
      setApiKey('')
    }
    setModel('')
  }, [apiKey, initial?.type])

  return (
    <form
      className="linking-ai-assist-form"
      onSubmit={event => {
        event.preventDefault()
        const values = current()
        if (baseUrl.trim()) {
          setBaseUrl(values.baseUrl)
        }
        onSave(values)
      }}
    >
      <OLFormGroup controlId={`${idPrefix}-type`}>
        <OLFormLabel>
          {t('ai_assist_provider_type', 'Provider type')}
        </OLFormLabel>
        <div className="d-flex align-items-center gap-2">
          <OLFormSelect
            value={type}
            onChange={e => onChangeType(e.target.value as ProviderType)}
          >
            {TYPES.filter(entry => types.includes(entry.value)).map(entry => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </OLFormSelect>
          <ProviderIcon type={type} size={24} />
        </div>
      </OLFormGroup>

      <OLFormGroup controlId={`${idPrefix}-base-url`}>
        <OLFormLabel>{t('ai_assist_provider_base_url', 'Base URL')}</OLFormLabel>
        <OLFormControl
          value={baseUrl}
          onChange={e => setBaseUrl(e.target.value)}
          onBlur={() => {
            if (baseUrl.trim()) {
              setBaseUrl(
                normalizeProviderBaseUrl(
                  type,
                  baseUrl,
                  defaultBaseUrls[type] || DEFAULT_BASE_URLS[type]
                )
              )
            }
          }}
          placeholder={defaultBaseUrls[type]}
        />
        <OLFormText>
          {t(
            'ai_assist_provider_base_url_help',
            'Leave blank to use the default (__url__), or enter a custom compatible endpoint.',
            { url: defaultBaseUrls[type] }
          )}
        </OLFormText>
      </OLFormGroup>

      <OLFormGroup controlId={`${idPrefix}-api-key`}>
        <OLFormLabel>
          {type === 'ollama'
            ? t('ai_assist_provider_api_key_optional', 'API key (optional)')
            : t('ai_assist_provider_api_key', 'API key')}
        </OLFormLabel>
        <OLFormControl
          type="password"
          autoComplete="off"
          value={apiKey}
          onFocus={() => {
            if (apiKey === '••••••••') {
              setApiKey('')
            }
          }}
          onChange={e => setApiKey(e.target.value)}
          placeholder={
            initial?.hasApiKey && !apiKey
              ? t('ai_assist_provider_api_key_saved', '•••••••• (saved)')
              : type === 'ollama'
                ? t(
                    'ai_assist_provider_api_key_ollama_placeholder',
                    'Optional for local Ollama'
                  )
                : undefined
          }
        />
        <OLFormText>
          {t(
            'ai_assist_provider_api_key_help',
            'Encrypted and stored securely on the Overleaf server.'
          )}
        </OLFormText>
      </OLFormGroup>

      <OLFormGroup controlId={`${idPrefix}-model`}>
        <OLFormLabel>{t('ai_assist_provider_model', 'Model')}</OLFormLabel>
        {manualModel ? (
          <OLFormControl
            value={model}
            onChange={e => setModel(e.target.value)}
            placeholder="gpt-4o-mini"
          />
        ) : (
          <OLFormSelect
            value={model}
            onChange={e => {
              setModel(e.target.value)
              applyModelLimits(
                models.find(entry => entry.id === e.target.value)
              )
            }}
            data-testid="ai-provider-model-select"
          >
            {models.map(entry => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </OLFormSelect>
        )}

        <div className="linking-ai-assist-form-actions">
          <OLButton
            variant="secondary"
            type="button"
            onClick={onLoadModels}
            isLoading={loadingModels}
            loadingLabel={t(
              'ai_assist_provider_loading_models',
              'Loading models…'
            )}
            disabled={loadingModels}
          >
            {t('ai_assist_provider_load_models', 'Load models')}
          </OLButton>

          {models.length > 0 ? (
            <OLButton
              variant="secondary"
              type="button"
              className="ai-provider-toggle-model-mode"
              onClick={() => setManualModel(current => !current)}
            >
              {manualModel
                ? t('ai_assist_provider_choose_from_list', 'Choose from list')
                : t('ai_assist_provider_enter_manually', 'Enter manually')}
            </OLButton>
          ) : null}

          <OLButton
            variant="secondary"
            type="button"
            onClick={onTest}
            isLoading={probe.state === 'busy'}
            loadingLabel={t(
              'ai_assist_provider_testing_connection',
              'Testing connection…'
            )}
            disabled={probe.state === 'busy' || !model}
          >
            {t('ai_assist_provider_test_connection', 'Test connection')}
          </OLButton>
        </div>

        {modelsMessage ? <OLFormText>{modelsMessage}</OLFormText> : null}
      </OLFormGroup>

      <OLFormGroup controlId={`${idPrefix}-context-window`}>
        <OLFormLabel>
          {t('ai_assist_context_window', 'Context window (tokens)')}
        </OLFormLabel>
        <OLFormControl
          type="number"
          min={1}
          value={contextWindow}
          placeholder={String(defaultLimits.contextWindow)}
          onChange={e => setContextWindow(e.target.value)}
        />
      </OLFormGroup>

      <OLFormGroup controlId={`${idPrefix}-max-output-tokens`}>
        <OLFormLabel>
          {t('ai_assist_max_output_tokens', 'Max output tokens')}
        </OLFormLabel>
        <OLFormControl
          type="number"
          min={1}
          value={maxOutputTokens}
          placeholder={String(defaultLimits.maxOutputTokens)}
          onChange={e => setMaxOutputTokens(e.target.value)}
        />
      </OLFormGroup>

      {probe.state === 'ok' ? (
        <div className="notification-list">
          <Notification type="success" content={probe.message} />
        </div>
      ) : null}
      {lastFailure && probe.state !== 'ok' ? (
        <div className="notification-list">
          <Notification type="error" content={lastFailure} />
        </div>
      ) : null}

      <div className="linking-ai-assist-form-actions">
        <OLButton variant="primary" type="submit" disabled={!model}>
          {t('save', 'Save')}
        </OLButton>
        <OLButton variant="secondary" type="button" onClick={onCancel}>
          {t('cancel', 'Cancel')}
        </OLButton>
      </div>
    </form>
  )
}
