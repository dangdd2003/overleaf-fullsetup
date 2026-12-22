// The picker and both chat endpoints use the same ordered choices. Auto is
// represented by an absent effort; providers translate None to their off mode.
export const REASONING_EFFORTS = /** @type {const} */ ({
  openai: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  anthropic: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  google: ['none', 'low', 'medium', 'high'],
  ollama: ['none', 'low', 'medium', 'high'],
})

/**
 * Migrate the old switch only when there is no explicit effort to keep.
 * @param {Record<string, unknown>} [efforts]
 * @param {Record<string, unknown>} [thinking]
 */
export function normalizeReasoningEfforts(efforts, thinking) {
  const result = {}
  for (const [type, levels] of Object.entries(REASONING_EFFORTS)) {
    const effort = levels.find(level => level === efforts?.[type])
    if (effort) result[type] = effort
    else if (type !== 'openai' && thinking?.[type] === false) result[type] = 'none'
  }
  return result
}
