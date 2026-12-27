import { readFastSettings, readSettings } from '../provider-store'
import { ModelRole, ProviderSettings } from './types'

export type ResolvedEditorModel = {
  settings: ProviderSettings
  modelRole: ModelRole
  /** True when the feature preferred Advanced, Advanced was unavailable (or user chose one-shot Fast), and Fast is running instead. */
  usedFallbackFast: boolean
}

/** Only a provider failure pins Retry; a fresh request uses the feature default. */
export function failedEditorRole(phase: { name: string; isAdvanced?: boolean }): ModelRole | undefined {
  if (phase.name !== 'error' || phase.isAdvanced === undefined) return undefined
  return phase.isAdvanced ? 'advanced' : 'fast'
}

function validSettings(settings: ProviderSettings | null): ProviderSettings | null {
  return settings?.type && settings.model ? settings : null
}

/**
 * Resolves the model for an Advanced-preferring editor action (Writing Tools,
 * TeXGPT, Equation, Table, Empty-Line Prompt) without mutating any stored user preference.
 */
export function resolvePreferredEditorModel({
  modelOverride,
}: {
  modelOverride?: ModelRole
} = {}): ResolvedEditorModel | null {
  const advanced = validSettings(readSettings())
  const fast = validSettings(readFastSettings())

  if (modelOverride === 'fast') {
    if (!fast) return null
    return {
      settings: fast,
      modelRole: 'fast',
      usedFallbackFast: true,
    }
  }

  if (advanced) {
    return {
      settings: advanced,
      modelRole: 'advanced',
      usedFallbackFast: false,
    }
  }

  if (fast) {
    return {
      settings: fast,
      modelRole: 'fast',
      usedFallbackFast: true,
    }
  }

  return null
}

/**
 * Error codes where switching models will not fix the problem (credits,
 * cancellation, the run's step ceiling, or request size/media limits).
 */
export const NON_SWITCHABLE_ERROR_CODES = new Set([
  'aborted',
  'aiCreditsExhausted',
  'runStepCeiling',
  'contextExhausted',
  'imageUnsupported',
  'compactFailed',
  'compactNothing',
  'outputTruncated',
])

/**
 * Whether "Try with Fast" should be offered inline after an Advanced failure:
 * only when the failed attempt actually ran on Advanced, Fast is available,
 * and Fast supports the request.
 */
export function canOfferTryWithFast({
  modelRole,
  errorCode,
  serverFastSupports,
  estimatedTokens,
  hasImage,
}: {
  modelRole?: ModelRole | null
  errorCode?: string | null
  serverFastSupports?: boolean
  estimatedTokens?: number | null
  hasImage?: boolean
}): boolean {
  if (modelRole !== 'advanced') return false
  if (serverFastSupports === false) return false
  if (errorCode && NON_SWITCHABLE_ERROR_CODES.has(errorCode)) return false

  const fast = validSettings(readFastSettings())
  if (!fast) return false

  if (
    estimatedTokens != null &&
    typeof fast.contextWindow === 'number' &&
    fast.contextWindow > 0 &&
    estimatedTokens >= fast.contextWindow
  ) {
    return false
  }

  if (hasImage && fast.supportsImages !== true) return false

  return true
}

export type FailureKind =
  | 'credits'
  | 'context'
  | 'imageUnsupported'
  | 'compact'
  | 'revisionNotProposed'
  | 'request'

export function classifyFailureKind(code?: string | null): FailureKind {
  if (code === 'aiCreditsExhausted') return 'credits'
  if (code === 'contextExhausted') return 'context'
  if (code === 'imageUnsupported') return 'imageUnsupported'
  if (code === 'compactFailed' || code === 'compactNothing') return 'compact'
  if (code === 'revisionNotProposed') return 'revisionNotProposed'
  return 'request'
}
