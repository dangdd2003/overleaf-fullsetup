import { ACTION_NOTICE_MS, useAutoDismiss } from '@/shared/hooks/use-auto-dismiss'
import { type ChangeEvent, type FormEvent, useCallback, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { postJSON, putJSON } from '@/infrastructure/fetch-json'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLButton from '@/shared/components/ol/ol-button'
import OLCol from '@/shared/components/ol/ol-col'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormFeedback from '@/shared/components/ol/ol-form-feedback'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLRow from '@/shared/components/ol/ol-row'
import { describeTestFailure } from '../../providers/test-failure'
import type { ProviderModel } from '../../providers/types'
import AdminModelPicker from './admin-model-picker'
import ConfirmActionModal from './confirm-action-modal'
import ProviderSlotFields, { SlotTestBar } from './provider-slot-fields'
import SectionBlock from './section-block'
import {
  type AdminConfigResponse,
  emptyProvider,
  selectModel,
  extractApiError,
  type FlashMessage,
  type ProviderDraft,
  type ProviderFieldErrors,
  type ProviderTestResult,
  toDraft,
  toPayload,
  validateProviderDraft,
} from './types'

type ProvidersTabProps = {
  initialPrimary: Record<string, any> | null
  initialFastProvider: Record<string, any> | null
  onConfigUpdated(next: AdminConfigResponse): void
  onFlash(type: FlashMessage['type'], content: string): void
}

type TestStatus = { id: number; type: 'success' | 'error'; text: string } | null

function formatTestSuccess(
  t: TFunction,
  label: string,
  model: string,
  res: ProviderTestResult,
  suffix = ''
): string {
  const testedModel = res.model || model
  const ttft =
    res.ttftMs != null
      ? t('ai_assist_admin_test_ttft', ' (TTFT __ms__ ms)', { ms: res.ttftMs })
      : ''
  return t(
    'ai_assist_admin_test_success',
    '__label__ "__model__"__suffix__ responded in __latency__ ms__ttft__.',
    { label, model: testedModel, suffix, latency: res.latencyMs, ttft }
  )
}

function labelMatches(entry: ProviderModel, value: string): boolean {
  return entry.label.trim().toLowerCase() === value.trim().toLowerCase()
}

function findMatchingModel(
  models: ProviderModel[],
  value: string
): ProviderModel | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return (
    models.find(entry => entry.id === trimmed) ??
    models.find(entry => labelMatches(entry, trimmed))
  )
}

/** Server-wide Primary and Fast AI provider configuration tab. */
export default function ProvidersTab({
  initialPrimary,
  initialFastProvider,
  onConfigUpdated,
  onFlash,
}: ProvidersTabProps) {
  const { t } = useTranslation()
  const [primary, setPrimary] = useState<ProviderDraft>(() =>
    toDraft(initialPrimary)
  )
  const [separateFast, setSeparateFast] = useState(() =>
    Boolean(initialFastProvider)
  )
  const [fast, setFast] = useState<ProviderDraft>(() =>
    toDraft(initialFastProvider)
  )

  const [primaryErrors, setPrimaryErrors] = useState<ProviderFieldErrors>({})
  const [fastErrors, setFastErrors] = useState<ProviderFieldErrors>({})

  // Invalidate in-flight catalogs on connection changes (the same model ID can
  // have different limits at different endpoints).
  const catalogEpoch = useRef({ primary: 0, fast: 0 })
  const [primaryModels, setPrimaryModels] = useState<ProviderModel[]>([])
  const [fetchingPrimaryModels, setFetchingPrimaryModels] = useState(false)
  const unreadableKeyError = (saved: Record<string, any> | null) =>
    saved?.apiKeyUnreadable
      ? t(
          'ai_assist_saved_secret_unreadable',
          'A saved key can no longer be decrypted because the encryption secret changed. Enter the key again.'
        )
      : null
  const [primaryFetchError, setPrimaryFetchError] = useState<string | null>(
    () => unreadableKeyError(initialPrimary)
  )

  const [fastModels, setFastModels] = useState<ProviderModel[]>([])
  const [fetchingFastModels, setFetchingFastModels] = useState(false)
  const [fastFetchError, setFastFetchError] = useState<string | null>(() =>
    unreadableKeyError(initialFastProvider)
  )

  const [testingPrimary, setTestingPrimary] = useState(false)
  const [primaryTestStatus, setPrimaryTestStatus] = useState<TestStatus>(null)

  const [testingFast, setTestingFast] = useState(false)
  const [fastTestStatus, setFastTestStatus] = useState<TestStatus>(null)
  useAutoDismiss(Boolean(primaryTestStatus), () => setPrimaryTestStatus(null), ACTION_NOTICE_MS, primaryTestStatus)
  useAutoDismiss(Boolean(fastTestStatus), () => setFastTestStatus(null), ACTION_NOTICE_MS, fastTestStatus)

  const [saving, setSaving] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [showClearModal, setShowClearModal] = useState(false)
  const [clearError, setClearError] = useState<string | null>(null)

  const savedPrimaryConfigured = Boolean(initialPrimary?.model)
  const savedFastConfigured = Boolean(initialFastProvider?.model)
  const hasAnySavedProvider = Boolean(initialPrimary || initialFastProvider)

  const handlePrimaryChange = useCallback(
    (next: ProviderDraft) => {
      const connectionChanged =
        next.type !== primary.type ||
        next.baseUrl !== primary.baseUrl ||
        next.apiKey !== primary.apiKey ||
        next.clearApiKey !== primary.clearApiKey
      // The limits belong to the model, which a new address does not change
      const limitsOutdated =
        next.type !== primary.type ||
        next.apiKey !== primary.apiKey ||
        next.clearApiKey !== primary.clearApiKey
      if (connectionChanged) {
        catalogEpoch.current.primary++
        setFetchingPrimaryModels(false)
        if (limitsOutdated) {
          next = { ...next, contextWindow: '', maxOutputTokens: '', fastContextWindow: '', fastMaxOutputTokens: '' }
        }
        setPrimaryModels([])
        setPrimaryFetchError(null)
        setPrimaryTestStatus(null)
      } else if (next.model !== primary.model) {
        setPrimaryTestStatus(null)
      }
      if (
        !separateFast &&
        (connectionChanged ||
          next.fastModel !== primary.fastModel ||
          next.model !== primary.model)
      ) {
        setFastTestStatus(null)
      }
      setPrimary(next)
    },
    [primary, separateFast]
  )

  const handleFastChange = useCallback(
    (next: ProviderDraft) => {
      const connectionChanged =
        next.type !== fast.type ||
        next.baseUrl !== fast.baseUrl ||
        next.apiKey !== fast.apiKey ||
        next.clearApiKey !== fast.clearApiKey
      // The limits belong to the model, which a new address does not change
      const limitsOutdated =
        next.type !== fast.type ||
        next.apiKey !== fast.apiKey ||
        next.clearApiKey !== fast.clearApiKey
      if (connectionChanged) {
        catalogEpoch.current.fast++
        setFetchingFastModels(false)
        if (limitsOutdated) {
          next = { ...next, contextWindow: '', maxOutputTokens: '' }
        }
        setFastModels([])
        setFastFetchError(null)
        setFastTestStatus(null)
      } else if (next.model !== fast.model) {
        setFastTestStatus(null)
      }
      setFast(next)
    },
    [fast]
  )

  const fetchModelsForSlot = useCallback(
    async (
      targetSlot: 'primary' | 'fast',
      options: { applyToDraft?: boolean; silent?: boolean } = {}
    ): Promise<ProviderModel[]> => {
      const { applyToDraft = true, silent = false } = options
      const draft = targetSlot === 'primary' ? primary : fast
      const setFetching =
        targetSlot === 'primary'
          ? setFetchingPrimaryModels
          : setFetchingFastModels
      const setModels =
        targetSlot === 'primary' ? setPrimaryModels : setFastModels
      const setError =
        targetSlot === 'primary' ? setPrimaryFetchError : setFastFetchError
      const setDraft = targetSlot === 'primary' ? setPrimary : setFast
      const setFieldErrors =
        targetSlot === 'primary' ? setPrimaryErrors : setFastErrors

      const epoch = ++catalogEpoch.current[targetSlot]
      setFetching(true)
      if (!silent) {
        setError(null)
      }
      try {
        const res = await postJSON<{ models?: ProviderModel[] }>(
          '/ai-assist/providers/models',
          {
            body: {
              slot: targetSlot,
              secretSlot: targetSlot,
              useDraft: true,
              providerSettings: toPayload(draft, false),
            },
          }
        )
        const loaded = Array.isArray(res.models)
          ? res.models.filter(m => m && typeof m.id === 'string' && m.id.trim())
          : []
        if (epoch !== catalogEpoch.current[targetSlot]) return []
        setModels(loaded)
        if (loaded.length > 0) {
          setDraft(curr => {
            const fastEntry = targetSlot === 'primary' && curr.fastModel.trim()
              ? findMatchingModel(loaded, curr.fastModel) : undefined
            const next = fastEntry ? selectModel(curr, fastEntry.id, fastEntry, true) : curr
            if (!applyToDraft) return next
            const matched = curr.model.trim() ? findMatchingModel(loaded, curr.model) : loaded[0]
            return matched ? selectModel(next, matched.id, matched) : next
          })
          const targetEntry = draft.model.trim()
            ? findMatchingModel(loaded, draft.model)
            : loaded[0]
          if (applyToDraft && targetEntry) {
            setFieldErrors(prev => {
              const next = { ...prev }
              let changed = false
              if (next.model) {
                next.model = undefined
                changed = true
              }
              if (targetEntry.contextWindow && next.contextWindow) {
                next.contextWindow = undefined
                changed = true
              }
              if (targetEntry.maxOutputTokens && next.maxOutputTokens) {
                next.maxOutputTokens = undefined
                changed = true
              }
              return changed ? next : prev
            })
          }
        }
        return loaded
      } catch (err: unknown) {
        if (epoch !== catalogEpoch.current[targetSlot]) return []
        setModels([])
        if (!silent) {
          setError(
            extractApiError(
              err,
              t(
                'ai_assist_admin_fetch_models_error',
                'Failed to fetch models from provider.'
              )
            )
          )
        }
        return []
      } finally {
        if (epoch === catalogEpoch.current[targetSlot]) setFetching(false)
      }
    },
    [primary, fast, t]
  )

  const handleTestPrimary = useCallback(async () => {
    setTestingPrimary(true)
    setPrimaryTestStatus(null)
    try {
      const res = await postJSON<ProviderTestResult>(
        '/ai-assist/providers/test/primary',
        {
          body: {
            slot: 'primary',
            secretSlot: 'primary',
            useDraft: true,
            providerSettings: toPayload(primary, false),
          },
        }
      )
      setPrimaryTestStatus({
        id: Date.now(),
        type: 'success',
        text: formatTestSuccess(
          t,
          t('ai_assist_admin_primary_model_label', 'Primary model'),
          primary.model.trim(),
          res
        ),
      })
    } catch (err: unknown) {
      setPrimaryTestStatus({
        id: Date.now(),
        type: 'error',
        text: describeTestFailure(
          (err as any)?.data?.error,
          t(
            'ai_assist_admin_primary_test_failed',
            'Primary model connection test failed.'
          )
        ),
      })
    } finally {
      setTestingPrimary(false)
    }
  }, [primary, t])

  const handleTestFast = useCallback(async () => {
    setTestingFast(true)
    setFastTestStatus(null)
    try {
      if (separateFast) {
        const res = await postJSON<ProviderTestResult>(
          '/ai-assist/providers/test/fast',
          {
            body: {
              slot: 'fast',
              secretSlot: 'fast',
              useDraft: true,
              providerSettings: toPayload(fast, false),
            },
          }
        )
        setFastTestStatus({
          id: Date.now(),
          type: 'success',
          text: formatTestSuccess(
            t,
            t('ai_assist_admin_fast_model_label', 'Fast model'),
            fast.model.trim(),
            res
          ),
        })
      } else {
        const effectiveModel =
          primary.fastModel.trim() || primary.model.trim()
        const usingPrimaryFallback = !primary.fastModel.trim()
        const res = await postJSON<ProviderTestResult>(
          '/ai-assist/providers/test/fast',
          {
            body: {
              slot: 'fast',
              secretSlot: 'primary',
              useDraft: true,
              providerSettings: {
                ...toPayload(primary, false),
                model: effectiveModel,
                ...(effectiveModel !== primary.model.trim() && {
                  contextWindow: primary.fastContextWindow.trim() || null,
                  maxOutputTokens: primary.fastMaxOutputTokens.trim() || null,
                }),
              },
            },
          }
        )
        setFastTestStatus({
          id: Date.now(),
          type: 'success',
          text: formatTestSuccess(
            t,
            t('ai_assist_admin_fast_model_label', 'Fast model'),
            effectiveModel,
            res,
            usingPrimaryFallback
              ? t('ai_assist_admin_using_primary_suffix', ' (using primary)')
              : ''
          ),
        })
      }
    } catch (err: unknown) {
      setFastTestStatus({
        id: Date.now(),
        type: 'error',
        text: describeTestFailure(
          (err as any)?.data?.error,
          t(
            'ai_assist_admin_fast_test_failed',
            'Fast model connection test failed.'
          )
        ),
      })
    } finally {
      setTestingFast(false)
    }
  }, [separateFast, fast, primary, t])

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || clearing) return

    const nextPrimaryErrors = validateProviderDraft(primary, {
      validateInlineFast: !separateFast,
    })
    const nextFastErrors = separateFast ? validateProviderDraft(fast) : {}
    if (
      Object.keys(nextPrimaryErrors).length > 0 ||
      Object.keys(nextFastErrors).length > 0
    ) {
      setPrimaryErrors(nextPrimaryErrors)
      setFastErrors(nextFastErrors)
      onFlash(
        'error',
        t(
          'ai_assist_admin_fix_highlighted_fields',
          'Please fix the highlighted fields before saving.'
        )
      )
      return
    }

    setPrimaryErrors({})
    setFastErrors({})
    setSaving(true)
    try {
      const res = await putJSON<AdminConfigResponse>('/admin/ai/api/config', {
        body: {
          provider: toPayload(primary, !separateFast),
          fastProvider: separateFast ? toPayload(fast, false) : null,
        },
      })
      setPrimary(toDraft(res.provider))
      setSeparateFast(Boolean(res.fastProvider))
      setFast(toDraft(res.fastProvider))
      onConfigUpdated(res)
      onFlash(
        'success',
        t('ai_assist_admin_provider_saved', 'AI provider settings saved.')
      )
    } catch (err: unknown) {
      onFlash(
        'error',
        extractApiError(
          err,
          t(
            'ai_assist_admin_provider_save_failed',
            'Failed to save AI provider settings.'
          )
        )
      )
    } finally {
      setSaving(false)
    }
  }

  async function handleConfirmClear() {
    if (clearing) return
    setClearing(true)
    setClearError(null)
    try {
      const res = await putJSON<AdminConfigResponse>('/admin/ai/api/config', {
        body: { provider: null, fastProvider: null },
      })
      setPrimary(toDraft(res.provider))
      setSeparateFast(false)
      setFast(emptyProvider())
      catalogEpoch.current.primary++
      catalogEpoch.current.fast++
      setFetchingPrimaryModels(false)
      setFetchingFastModels(false)
      setPrimaryErrors({})
      setFastErrors({})
      setPrimaryModels([])
      setFastModels([])
      setPrimaryFetchError(null)
      setFastFetchError(null)
      setPrimaryTestStatus(null)
      setFastTestStatus(null)
      setShowClearModal(false)
      onConfigUpdated(res)
      onFlash(
        'success',
        t(
          'ai_assist_admin_provider_cleared',
          'AI provider configuration cleared.'
        )
      )
    } catch (err: unknown) {
      setClearError(
        extractApiError(
          err,
          t(
            'ai_assist_admin_provider_clear_failed',
            'Failed to clear AI provider configuration.'
          )
        )
      )
    } finally {
      setClearing(false)
    }
  }

  const inlineFastEffectiveModel =
    primary.fastModel.trim() || primary.model.trim()

  return (
    <>
      <OLForm noValidate onSubmit={handleSave}>
        <div className="d-flex flex-column gap-4">
          <SectionBlock
            title={t('ai_assist_admin_primary_provider', 'Primary Provider')}
            actions={
              savedPrimaryConfigured ? (
                <OLBadge bg="primary">
                  {t('ai_assist_admin_configured', 'Configured')}
                </OLBadge>
              ) : (
                <OLBadge bg="transparent" text="body" className="border">
                  {t('ai_assist_admin_not_configured', 'Not configured')}
                </OLBadge>
              )
            }
          >
            <p className="text-muted mb-3">
              {t(
                'ai_assist_admin_primary_provider_desc',
                'Used for project-aware chat, agent runs, and Suggest Fix. One credit equals $0.001 of modeled token cost.'
              )}
            </p>
            <ProviderSlotFields
              slot="primary"
              draft={primary}
              disabled={saving || clearing}
              errors={primaryErrors}
              models={primaryModels}
              fetchingModels={fetchingPrimaryModels}
              fetchError={primaryFetchError}
              testing={testingPrimary}
              testStatus={primaryTestStatus}
              onChange={handlePrimaryChange}
              onClearFieldError={field =>
                setPrimaryErrors(prev =>
                  prev[field] ? { ...prev, [field]: undefined } : prev
                )
              }
              onFetchModels={opts => fetchModelsForSlot('primary', opts)}
              onTest={handleTestPrimary}
              onDismissTestStatus={() => setPrimaryTestStatus(null)}
            />
          </SectionBlock>

          <SectionBlock
            title={t(
              'ai_assist_admin_fast_provider',
              'Fast / Editor Provider'
            )}
            actions={
              separateFast ? (
                savedFastConfigured ? (
                  <OLBadge bg="primary">
                    {t('ai_assist_admin_dedicated', 'Dedicated')}
                  </OLBadge>
                ) : (
                  <OLBadge bg="transparent" text="body" className="border">
                    {t('ai_assist_admin_pending_setup', 'Pending setup')}
                  </OLBadge>
                )
              ) : (
                <OLBadge bg="light" text="dark" className="border">
                  {t('ai_assist_admin_using_primary', 'Using primary')}
                </OLBadge>
              )
            }
          >
            <p className="text-muted mb-3">
              {t(
                'ai_assist_admin_fast_provider_desc',
                'Used for inline completion, language checks, writing tools, and LaTeX generators.'
              )}
            </p>
            <OLFormGroup className="mb-0">
              <OLFormCheckbox
                id="ai-admin-separate-fast"
                label={t(
                  'ai_assist_admin_separate_fast_checkbox',
                  'Use a separate provider or endpoint for fast editor tools'
                )}
                checked={separateFast}
                disabled={saving || clearing}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  setSeparateFast(e.target.checked)
                  setFastTestStatus(null)
                  setFastErrors({})
                }}
              />
            </OLFormGroup>

            <hr className="my-3" />

            {separateFast ? (
              <ProviderSlotFields
                slot="fast"
                draft={fast}
                disabled={saving || clearing}
                errors={fastErrors}
                models={fastModels}
                fetchingModels={fetchingFastModels}
                fetchError={fastFetchError}
                testing={testingFast}
                testStatus={fastTestStatus}
                onChange={handleFastChange}
                onClearFieldError={field =>
                  setFastErrors(prev =>
                    prev[field] ? { ...prev, [field]: undefined } : prev
                  )
                }
                onFetchModels={opts => fetchModelsForSlot('fast', opts)}
                onTest={handleTestFast}
                onDismissTestStatus={() => setFastTestStatus(null)}
              />
            ) : (
              <>
                <OLRow className="g-3 ai-admin-provider-grid">
                  <OLCol xs={12} md={6}>
                    <AdminModelPicker
                      id="ai-admin-inline-fast-model"
                      label={t(
                        'ai_assist_admin_fast_model_override',
                        'Fast model ID override (optional)'
                      )}
                      value={primary.fastModel}
                      placeholder={t(
                        'ai_assist_admin_fast_model_placeholder',
                        'Uses primary model when blank'
                      )}
                      disabled={saving || clearing}
                      error={primaryErrors.fastModel}
                      models={primaryModels}
                      fetchingModels={fetchingPrimaryModels}
                      fetchError={primaryFetchError}
                      onChange={next => {
                        setPrimaryErrors(prev =>
                          prev.fastModel
                            ? { ...prev, fastModel: undefined }
                            : prev
                        )
                        handlePrimaryChange(selectModel(primary, next, primaryModels.find(m => m.id === next.trim()), true))
                      }}
                      onSelectModel={entry => {
                        setPrimaryErrors(prev =>
                          prev.fastModel
                            ? { ...prev, fastModel: undefined }
                            : prev
                        )
                        handlePrimaryChange(selectModel(primary, entry.id, entry, true))
                      }}
                      onFetchModels={() =>
                        fetchModelsForSlot('primary', { applyToDraft: false })
                      }
                    />
                  </OLCol>

                  <OLCol xs={12} sm={6} md={3}>
                    <OLFormGroup className="mb-0">
                      <OLFormLabel htmlFor="ai-admin-inline-fast-input">
                        {t(
                          'ai_assist_admin_fast_input_usd',
                          'Fast input USD / 1M'
                        )}
                      </OLFormLabel>
                      <OLFormControl
                        id="ai-admin-inline-fast-input"
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder={t(
                          'ai_assist_admin_primary_rate',
                          'Primary rate'
                        )}
                        value={primary.fastInputUsdPerMillion}
                        disabled={saving || clearing}
                        isInvalid={Boolean(
                          primaryErrors.fastInputUsdPerMillion
                        )}
                        onChange={(e: ChangeEvent<HTMLInputElement>) => {
                          setPrimaryErrors(prev =>
                            prev.fastInputUsdPerMillion
                              ? { ...prev, fastInputUsdPerMillion: undefined }
                              : prev
                          )
                          handlePrimaryChange({
                            ...primary,
                            fastInputUsdPerMillion: e.target.value,
                          })
                        }}
                      />
                      {primaryErrors.fastInputUsdPerMillion ? (
                        <OLFormFeedback type="invalid">
                          {primaryErrors.fastInputUsdPerMillion}
                        </OLFormFeedback>
                      ) : null}
                    </OLFormGroup>
                  </OLCol>

                  <OLCol xs={12} sm={6} md={3}>
                    <OLFormGroup className="mb-0">
                      <OLFormLabel htmlFor="ai-admin-inline-fast-output">
                        {t(
                          'ai_assist_admin_fast_output_usd',
                          'Fast output USD / 1M'
                        )}
                      </OLFormLabel>
                      <OLFormControl
                        id="ai-admin-inline-fast-output"
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder={t(
                          'ai_assist_admin_primary_rate',
                          'Primary rate'
                        )}
                        value={primary.fastOutputUsdPerMillion}
                        disabled={saving || clearing}
                        isInvalid={Boolean(
                          primaryErrors.fastOutputUsdPerMillion
                        )}
                        onChange={(e: ChangeEvent<HTMLInputElement>) => {
                          setPrimaryErrors(prev =>
                            prev.fastOutputUsdPerMillion
                              ? { ...prev, fastOutputUsdPerMillion: undefined }
                              : prev
                          )
                          handlePrimaryChange({
                            ...primary,
                            fastOutputUsdPerMillion: e.target.value,
                          })
                        }}
                      />
                      {primaryErrors.fastOutputUsdPerMillion ? (
                        <OLFormFeedback type="invalid">
                          {primaryErrors.fastOutputUsdPerMillion}
                        </OLFormFeedback>
                      ) : null}
                    </OLFormGroup>
                  </OLCol>
                </OLRow>

                {primary.fastModel.trim() && primary.fastModel.trim() !== primary.model.trim() && (
                  <OLRow className="g-3 ai-admin-provider-grid mt-0">
                    {([
                      [
                        'fastContextWindow',
                        'ai_assist_admin_fast_context_window',
                        'Fast context window',
                      ],
                      [
                        'fastMaxOutputTokens',
                        'ai_assist_admin_fast_max_output_tokens',
                        'Fast max output tokens',
                      ],
                    ] as const).map(([field, tKey, defaultLabel]) => (
                      <OLCol xs={12} sm={6} key={field}>
                        <OLFormGroup className="mb-0">
                          <OLFormLabel htmlFor={`ai-admin-${field}`}>
                            {t(tKey, defaultLabel)}
                          </OLFormLabel>
                          <OLFormControl
                            id={`ai-admin-${field}`}
                            type="text" inputMode="numeric" autoComplete="off"
                            value={primary[field]} disabled={saving || clearing}
                            isInvalid={Boolean(primaryErrors[field])}
                            onChange={(event: ChangeEvent<HTMLInputElement>) => {
                              setPrimaryErrors(prev => ({ ...prev, [field]: undefined }))
                              handlePrimaryChange({ ...primary, [field]: event.target.value })
                            }}
                          />
                          {primaryErrors[field] && <OLFormFeedback type="invalid">{primaryErrors[field]}</OLFormFeedback>}
                        </OLFormGroup>
                      </OLCol>
                    ))}
                  </OLRow>
                )}

                <SlotTestBar
                  label={t('ai_assist_admin_test_fast_model', 'Test fast model')}
                  disabled={saving || clearing || !inlineFastEffectiveModel}
                  testing={testingFast}
                  status={fastTestStatus}
                  onTest={() => void handleTestFast()}
                  onDismiss={() => setFastTestStatus(null)}
                />
              </>
            )}
          </SectionBlock>

          <div className="d-flex flex-wrap justify-content-end gap-2">
            <OLButton
              variant="danger"
              type="button"
              disabled={saving || clearing || !hasAnySavedProvider}
              onClick={() => {
                setClearError(null)
                setShowClearModal(true)
              }}
            >
              {t('ai_assist_admin_clear_providers', 'Clear providers')}
            </OLButton>
            <OLButton variant="primary" type="submit" isLoading={saving}>
              {t('ai_assist_admin_save_provider_settings', 'Save provider settings')}
            </OLButton>
          </div>
        </div>
      </OLForm>

      <ConfirmActionModal
        show={showClearModal}
        title={t('ai_assist_admin_clear_providers_title', 'Clear AI providers')}
        body={
          <p className="mb-0">
            {t(
              'ai_assist_admin_clear_providers_body',
              'This removes both the Primary and Fast provider configurations and their encrypted API keys. AI features will stop working for users until a new provider is saved.'
            )}
          </p>
        }
        confirmLabel={t('ai_assist_admin_clear_providers', 'Clear providers')}
        variant="danger"
        busy={clearing}
        error={clearError}
        onConfirm={handleConfirmClear}
        onHide={() => {
          if (!clearing) {
            setShowClearModal(false)
            setClearError(null)
          }
        }}
      />
    </>
  )
}
