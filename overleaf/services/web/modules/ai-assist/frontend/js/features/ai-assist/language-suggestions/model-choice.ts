import {
  readFastSettings,
  readReasoningEffort,
  readSettings,
} from '../provider-store'
import { ProviderSettings, ProviderType } from '../providers/types'
import { writingToolsSettings } from '../writing-tools/model-settings'
import {
  wantsStyle,
  type EnglishVariant,
  type LanguageSuggestionsPreferences,
  type ModelSlot,
} from './preferences'

/** A slot's saved provider, when it names a model. */
export function slotSettings(slot: ModelSlot): ProviderSettings | null {
  const settings = slot === 'main' ? readSettings() : readFastSettings()
  return settings?.model ? settings : null
}

/** Whether the user may pick the slot: it is set up. */
export function isSlotAvailable(slot: ModelSlot): boolean {
  return slotSettings(slot) !== null
}

/** Advanced is opt-in; unavailable choices fall back to Fast. */
export function effectiveSlot(preferred: ModelSlot | null): ModelSlot | null {
  if (preferred === 'main' && isSlotAvailable('main')) return 'main'
  return isSlotAvailable('fast') ? 'fast' : null
}

export type ResolvedModel = {
  slot: ModelSlot
  /** The model id, for the cache key. */
  model: string
  /** The provider type as saved. */
  storedType: ProviderType
  /** What requests are sent with. */
  settings: ProviderSettings
}

/** Resolves a specific slot independently without falling back to the other slot. */
export function resolveSlotModel(slot: ModelSlot): ResolvedModel | null {
  const stored = slotSettings(slot)
  if (!stored) return null
  const settings = writingToolsSettings(stored, readReasoningEffort(stored.type))
  return {
    slot,
    model: stored.model,
    storedType: stored.type,
    settings,
  }
}

/** The model a check runs on, with thinking off; null when no slot is set up. */
export function resolveModel(
  preferred: ModelSlot | null
): ResolvedModel | null {
  const slot = effectiveSlot(preferred)
  if (!slot) return null
  return resolveSlotModel(slot)
}

/** The host a slot's requests go to, as the consent prompts name it. */
export function providerHost(settings: ProviderSettings): string {
  try {
    return new URL(settings.baseUrl).host
  } catch {
    return settings.baseUrl
  }
}

/** What a cached result depends on besides the sentence itself. */
export type KeyContext = {
  slot: ModelSlot
  model: string
  variant: EnglishVariant
  /** Style rewording asked for too: a result without it is a different one. */
  style: boolean
}

export function keyContext(
  preferences: LanguageSuggestionsPreferences
): KeyContext | null {
  const resolved = resolveModel(preferences.model)
  return resolved
    ? {
        slot: resolved.slot,
        model: resolved.model,
        variant: preferences.englishVariant,
        style: wantsStyle(preferences),
      }
    : null
}
