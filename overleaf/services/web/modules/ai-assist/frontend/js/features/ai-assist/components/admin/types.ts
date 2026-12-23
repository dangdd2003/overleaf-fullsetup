import i18next from 'i18next'
import {
  DEFAULT_BASE_URLS,
  normalizeProviderBaseUrl,
  type ProviderModel,
} from '../../providers/types'

export type ProviderType = 'openai' | 'anthropic' | 'google' | 'ollama'

export const MASKED_SECRET = '••••••••'

export const DEFAULT_PROVIDER_BASE_URLS = DEFAULT_BASE_URLS

export type ProviderDraft = {
  type: ProviderType
  baseUrl: string
  apiKey: string
  model: string
  fastModel: string
  fastContextWindow: string
  fastMaxOutputTokens: string
  modelName: string
  contextWindow: string
  maxOutputTokens: string
  hasApiKey: boolean
  originalType: ProviderType | null
  originalBaseUrl: string
  clearApiKey: boolean
}

export type ProviderFieldErrors = Partial<
  Record<
    | 'baseUrl'
    | 'apiKey'
    | 'model'
    | 'contextWindow'
    | 'maxOutputTokens'
    | 'fastModel'
    | 'fastContextWindow'
    | 'fastMaxOutputTokens',
    string
  >
>

export type ProviderTestResult = {
  ok?: boolean
  slot?: 'primary' | 'fast'
  model?: string
  latencyMs: number
  ttftMs?: number
}

export type AdminConfigResponse = {
  provider: Record<string, any> | null
  fastProvider: Record<string, any> | null
}

export type FlashMessage = {
  id: number
  type: 'success' | 'info' | 'warning' | 'error'
  content: string
}

export const ADMIN_PATH = '/admin/ai'

export const ADMIN_TABS = ['providers', 'web-tools'] as const

export type AdminTab = (typeof ADMIN_TABS)[number]

export const DEFAULT_ADMIN_TAB: AdminTab = 'providers'

export const PROVIDER_TYPES: { value: ProviderType; label: string }[] = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'google', label: 'Google Gemini' },
  { value: 'ollama', label: 'Ollama' },
]

export function emptyProvider(): ProviderDraft {
  return {
    type: 'openai',
    baseUrl: '',
    apiKey: '',
    model: '',
    fastModel: '',
    fastContextWindow: '',
    fastMaxOutputTokens: '',
    modelName: '',
    contextWindow: '',
    maxOutputTokens: '',
    hasApiKey: false,
    originalType: null,
    originalBaseUrl: '',
    clearApiKey: false,
  }
}

export function toDraft(raw: Record<string, any> | null): ProviderDraft {
  if (!raw) return emptyProvider()
  const type = (raw.type as ProviderType) || 'openai'
  const rawApiKey = typeof raw.apiKey === 'string' ? raw.apiKey : ''
  const hasApiKey = Boolean(raw.hasApiKey) || rawApiKey === MASKED_SECRET
  return {
    type,
    baseUrl: raw.baseUrl || '',
    apiKey: rawApiKey === MASKED_SECRET ? '' : rawApiKey,
    model: raw.model || '',
    fastModel: raw.fastModel || '',
    fastContextWindow: String(raw.fastContextWindow ?? ''),
    fastMaxOutputTokens: String(raw.fastMaxOutputTokens ?? ''),
    modelName: raw.modelName || '',
    contextWindow: raw.contextWindow != null ? String(raw.contextWindow) : '',
    maxOutputTokens:
      raw.maxOutputTokens != null ? String(raw.maxOutputTokens) : '',
    hasApiKey,
    originalType: type,
    originalBaseUrl: normalizeProviderBaseUrl(type, raw.baseUrl || ''),
    clearApiKey: false,
  }
}

// A catalog limit belongs to an exact model on the current endpoint. On a
// refresh honor a smaller deployment cap entered by the administrator, but
// never carry either limit from a different model when metadata is missing.
export function selectModel(draft: ProviderDraft, id: string, entry?: ProviderModel, inlineFast = false): ProviderDraft {
  const same = id.trim() === (inlineFast ? draft.fastModel : draft.model).trim()
  function limit(current: string, reported?: number) {
    if (!Number.isSafeInteger(reported) || !reported || reported < 1) return same ? current : ''
    const local = Number(current)
    return String(same && Number.isSafeInteger(local) && local > 0 ? Math.min(local, reported) : reported)
  }
  return inlineFast ? {
    ...draft, fastModel: id,
    fastContextWindow: limit(draft.fastContextWindow, entry?.contextWindow),
    fastMaxOutputTokens: limit(draft.fastMaxOutputTokens, entry?.maxOutputTokens),
  } : {
    ...draft, model: id, modelName: entry && entry.label !== entry.id ? entry.label : same ? draft.modelName : '',
    contextWindow: limit(draft.contextWindow, entry?.contextWindow),
    maxOutputTokens: limit(draft.maxOutputTokens, entry?.maxOutputTokens),
  }
}

export function canReuseDraftApiKey(draft: ProviderDraft): boolean {
  if (!draft.hasApiKey || draft.clearApiKey) return false
  if (!draft.originalType || draft.originalType !== draft.type) return false
  return (
    normalizeProviderBaseUrl(draft.type, draft.baseUrl || '') ===
    draft.originalBaseUrl
  )
}

export function toPayload(draft: ProviderDraft, includeFastFields: boolean) {
  const baseUrl = draft.baseUrl.trim()
    ? normalizeProviderBaseUrl(draft.type, draft.baseUrl)
    : ''
  const apiKey = draft.apiKey.trim()
    ? draft.apiKey.trim()
    : canReuseDraftApiKey(draft)
      ? MASKED_SECRET
      : ''
  return {
    type: draft.type,
    baseUrl,
    apiKey,
    model: draft.model.trim(),
    modelName: draft.modelName.trim(),
    contextWindow: draft.contextWindow.trim() || null,
    maxOutputTokens: draft.maxOutputTokens.trim() || null,
    ...(includeFastFields
      ? {
          fastModel: draft.fastModel.trim(),
          fastContextWindow: draft.fastContextWindow.trim() || null,
          fastMaxOutputTokens: draft.fastMaxOutputTokens.trim() || null,
        }
      : {}),
  }
}

export function extractApiError(err: unknown, fallback: string): string {
  const anyErr = err as any
  const dataError = anyErr?.data?.error
  if (typeof dataError === 'string' && dataError.trim()) {
    return dataError.trim()
  }
  if (dataError && typeof dataError === 'object') {
    const parts = [dataError.message, dataError.hint]
      .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
    if (parts.length > 0) {
      return parts.join(' ')
    }
  }
  if (typeof anyErr?.data?.message === 'string' && anyErr.data.message.trim()) {
    return anyErr.data.message.trim()
  }
  if (typeof anyErr?.message === 'string' && anyErr.message.trim()) {
    return anyErr.message.trim()
  }
  return fallback
}

function validatePositiveIntField(
  raw: string,
  label: string,
  max: number
): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (!/^\d+$/.test(trimmed)) {
    return i18next.t(
      'ai_assist_admin_error_whole_number',
      '__field__ must be a positive whole number.',
      { field: label }
    )
  }
  const n = Number(trimmed)
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) {
    return i18next.t(
      'ai_assist_admin_error_range',
      '__field__ must be between 1 and __max__.',
      { field: label, max: max.toLocaleString() }
    )
  }
  return undefined
}

export function validateProviderDraft(
  draft: ProviderDraft,
  { validateInlineFast = false }: { validateInlineFast?: boolean } = {}
): ProviderFieldErrors {
  const errors: ProviderFieldErrors = {}

  if (!draft.model.trim()) {
    errors.model = i18next.t(
      'ai_assist_admin_error_model_required',
      'Model ID is required.'
    )
  }

  if (draft.baseUrl.trim()) {
    try {
      const normalized = normalizeProviderBaseUrl(draft.type, draft.baseUrl)
      const parsed = new URL(normalized)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.baseUrl = i18next.t(
          'ai_assist_admin_error_base_url_protocol',
          'Base URL must use http:// or https://.'
        )
      }
    } catch {
      errors.baseUrl = i18next.t(
        'ai_assist_admin_error_base_url_invalid',
        'Enter a valid http:// or https:// URL.'
      )
    }
  }

  if (
    draft.hasApiKey &&
    !draft.clearApiKey &&
    !draft.apiKey.trim() &&
    !canReuseDraftApiKey(draft) &&
    draft.type !== 'ollama'
  ) {
    errors.apiKey = i18next.t(
      'ai_assist_admin_error_api_key_changed',
      'Enter a new API key when changing provider or base URL.'
    )
  }

  const cwError = validatePositiveIntField(
    draft.contextWindow,
    i18next.t('ai_assist_admin_context_window', 'Context window'),
    10000000
  )
  if (cwError) errors.contextWindow = cwError

  const maxOutError = validatePositiveIntField(
    draft.maxOutputTokens,
    i18next.t('ai_assist_max_output_tokens', 'Max output tokens'),
    128000
  )
  if (maxOutError) errors.maxOutputTokens = maxOutError

  if (validateInlineFast) {
    if (draft.fastModel.trim() && draft.fastModel.trim() !== draft.model.trim()) {
      const contextError = validatePositiveIntField(
        draft.fastContextWindow,
        i18next.t('ai_assist_admin_fast_context_window', 'Fast context window'),
        10000000
      )
      const outputError = validatePositiveIntField(
        draft.fastMaxOutputTokens,
        i18next.t('ai_assist_admin_fast_max_output_tokens', 'Fast max output tokens'),
        128000
      )
      if (contextError) errors.fastContextWindow = contextError
      if (outputError) errors.fastMaxOutputTokens = outputError
    }
  }

  return errors
}

export function parseAdminTab(search: string): AdminTab {
  const value = new URLSearchParams(search).get('tab')
  return ADMIN_TABS.find(tab => tab === value) ?? DEFAULT_ADMIN_TAB
}

export function adminTabUrl(tab: AdminTab, search: string): string {
  const params = new URLSearchParams(search)
  params.set('tab', tab)
  return `${ADMIN_PATH}?${params.toString()}`
}
