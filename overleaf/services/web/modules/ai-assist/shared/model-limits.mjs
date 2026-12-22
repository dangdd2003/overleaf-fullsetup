// Working budgets when a model's limits are unknown, not claims about the
// upstream model. A provider type alone does not identify a deployment.
export const FALLBACK_MODEL_LIMITS = Object.freeze({
  contextWindow: 32768,
  maxOutputTokens: 4096,
})
export const MAX_OUTPUT_TOKENS = 65536

/** @param {unknown} value @returns {value is number} */
function valid(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** @param {{contextWindow?: number | null, maxOutputTokens?: number | null} | null} [settings] */
export function resolveModelLimits(settings) {
  const contextWindow = valid(settings?.contextWindow)
    ? settings.contextWindow
    : FALLBACK_MODEL_LIMITS.contextWindow
  const output = valid(settings?.maxOutputTokens)
    ? settings.maxOutputTokens
    : Math.min(FALLBACK_MODEL_LIMITS.maxOutputTokens, Math.max(1, Math.floor(contextWindow / 4)))
  return {
    contextWindow,
    maxOutputTokens: Math.min(output, MAX_OUTPUT_TOKENS, contextWindow),
  }
}
