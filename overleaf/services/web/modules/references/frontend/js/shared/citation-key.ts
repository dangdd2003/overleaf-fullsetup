import { BibtexNameList } from '@shared/bibtex/bibtex-name.mts'
import type { RawFields } from './format'

const YEAR = /\b\d{4}\b/

/**
 * The key Overleaf makes for an entry: the first author's surname without
 * accents or punctuation, then the year ("LeCun2015"). "unknown2015" with no
 * author, the surname alone with no year. Matches baseCitationKey on the server.
 */
export function baseCitationKey(fields: RawFields): string {
  const first = new BibtexNameList(fields.author ?? '').names[0]
  const surname = first
    ? first
        .toLast()
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .replace(/[^A-Za-z0-9]/g, '')
    : ''
  const year =
    (fields.year ?? '').trim().match(YEAR)?.[0] ??
    (fields.date ?? '').trim().match(YEAR)?.[0] ??
    ''
  if (!year) return surname
  return (surname || 'unknown') + year
}
