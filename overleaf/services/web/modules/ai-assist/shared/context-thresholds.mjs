// Presentation and preflight must use the same input thresholds as the run.
// These are input-side targets, not a promise that the full output cap fits.
const RESERVE_CAP_TOKENS = 20000
export const AUTO_COMPACT_BUFFER_CAP = 13000
export const AUTO_COMPACT_BUFFER_SHARE = 0.15
export const WARN_BUFFER_CAP = 20000
export const WARN_BUFFER_SHARE = 0.2
export const BLOCK_BUFFER_CAP = 3000
export const BLOCK_BUFFER_SHARE = 0.03

/** @param {{contextWindow: number, maxOutputTokens: number}} limits */
export function contextThresholds({ contextWindow, maxOutputTokens }) {
  const window = Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 0
  const output = Number.isFinite(maxOutputTokens) && maxOutputTokens > 0 ? maxOutputTokens : 0
  const reserve = Math.min(output, RESERVE_CAP_TOKENS, Math.floor(window * 0.5))
  const effective = window - reserve
  const buffer = (/** @type {number} */ cap, /** @type {number} */ share) =>
    Math.min(cap, Math.floor(effective * share))
  return {
    effective,
    autoCompactAt: effective - buffer(AUTO_COMPACT_BUFFER_CAP, AUTO_COMPACT_BUFFER_SHARE),
    warnAt: effective - buffer(WARN_BUFFER_CAP, WARN_BUFFER_SHARE),
    blockAt: effective - buffer(BLOCK_BUFFER_CAP, BLOCK_BUFFER_SHARE),
  }
}
