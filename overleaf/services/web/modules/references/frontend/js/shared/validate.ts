import { BIBTEX_CITATION_KEY_REGEX } from '@shared/bibtex/bibtex-identifier.mts'

/** BibTeX counts every brace, escaped or not, to find where a value ends. */
export function hasBalancedBraces(value: string): boolean {
  let depth = 0
  for (const char of value) {
    if (char === '{') depth++
    else if (char === '}' && --depth < 0) return false
  }
  return depth === 0
}

export const isValidKey = (key: string) => BIBTEX_CITATION_KEY_REGEX.test(key)

/** Whether an entry can be written without breaking the file around it. */
export function isValidEntry(entry: {
  key: string
  fields: Record<string, string>
}): boolean {
  return (
    isValidKey(entry.key) &&
    Object.values(entry.fields).every(hasBalancedBraces)
  )
}
