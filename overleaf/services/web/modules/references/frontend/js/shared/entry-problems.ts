import type { TFunction } from 'i18next'
import { BibtexEntry } from '@shared/bibtex/bibtex-entry.mts'
import { BibtexFieldValue } from '@shared/bibtex/bibtex-field-value.mts'
import type { RawFields } from './format'

/** The keys that more than one entry has. */
export function duplicateKeys(keys: string[]): Set<string> {
  const seen = new Set<string>()
  return new Set(keys.filter(key => seen.size === seen.add(key).size))
}

/** Upstream's required fields of the type that an entry of raw fields lacks. */
export function missingFieldGroups(type: string, fields: RawFields) {
  // Only whether a field is there counts, not its value
  const names = Object.keys(fields).filter(name => fields[name].trim())
  return new BibtexEntry({
    type,
    fields: new Map(names.map(name => [name, new BibtexFieldValue()])),
  }).getMissingFieldGroups()
}

/** What is wrong with an entry, shown next to its key in the list. */
export function entryProblem(
  t: TFunction,
  duplicate: boolean,
  missingFields: string[]
) {
  if (duplicate) return t('bibtex_duplicates_keys')
  return missingFields.length > 0
    ? `${t('required_fields_missing')}: ${missingFields.join(', ')}`
    : undefined
}
