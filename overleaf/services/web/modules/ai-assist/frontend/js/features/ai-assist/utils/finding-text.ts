import i18next from 'i18next'

/**
 * Who reads a finding: the author, in the interface language, or the model
 * in a repair prompt, always in English.
 */
export type Reader = 'author' | 'model'

export type FindingText = (
  key: string,
  english: string,
  values?: Record<string, unknown>
) => string

export function findingText(reader: Reader): FindingText {
  return (key, english, values = {}) =>
    i18next.t(key, english, reader === 'model' ? { ...values, lng: 'en' } : values)
}
