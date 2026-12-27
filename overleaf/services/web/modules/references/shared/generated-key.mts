import { getEntryType } from '../../../shared/bibtex/entry-types.mts'
import { latexToUnicode } from '../../../shared/bibtex/latex-to-unicode.mts'
import { foldLetters } from './fold-letters.mts'

// Small words a key would not be told apart by
const STOP_WORDS = new Set(
  (
    'a an the and or but nor of on in at to for from by with without into ' +
    'onto over under about via as is are was were be been being its it this ' +
    'that these those what which who whom how why when where do does can we ' +
    'our you your their they not no toward towards using'
  ).split(' ')
)

// Already in the base, or in the title word added first
const USED_FIELDS = new Set(['author', 'editor', 'title', 'year', 'date'])

/** Suffixes a, b, ... so the key is not taken (matches citation-key.ts). */
export function pickAvailableKey(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let n = 0; ; n++) {
    let rest = n
    let suffix = ''
    do {
      suffix = String.fromCharCode(97 + (rest % 26)) + suffix
      rest = Math.floor(rest / 26) - 1
    } while (rest >= 0)
    if (!taken.has(base + suffix)) return base + suffix
  }
}

/** The first word of a value that is not a stop word, capitalised. */
function meaningfulWord(value: string): string {
  const word = foldLetters(latexToUnicode(value).replace(/[{}]/g, ''))
    .split(/[^A-Za-z0-9]+/)
    .find(word => word && !STOP_WORDS.has(word.toLowerCase()))
  return word ? word[0].toUpperCase() + word.slice(1) : ''
}

/**
 * A key Overleaf makes for an entry, not one of `taken`. The base
 * ("Vaswani2017"), then "_" and the first meaningful word of the title
 * ("Vaswani2017_Attention"), then of each other field of the entry type in
 * upstream's order, skipping missing ones, and a, b, ... only as a last resort.
 */
export function generateCitationKey(
  base: string,
  type: string,
  fields: Record<string, string>,
  taken: Set<string>
): string {
  let key = base || 'ref'
  if (!taken.has(key)) return key
  const names = [
    'title',
    ...getEntryType(type).fields.filter(name => !USED_FIELDS.has(name)),
  ]
  for (const name of names) {
    const word = meaningfulWord(fields[name] ?? '')
    if (!word) continue
    key += `_${word}`
    if (!taken.has(key)) return key
  }
  return pickAvailableKey(key, taken)
}
