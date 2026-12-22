import { BibtexNameList } from '@shared/bibtex/bibtex-name.mts'
import { latexToUnicode } from '@shared/bibtex/latex-to-unicode.mts'

export type RawFields = Record<string, string>

/** Raw BibTeX text reduced to plain text for display. */
export function plainText(raw: string | undefined): string {
  return latexToUnicode(raw ?? '')
    .replaceAll(/[{}\\]/g, '')
    .replaceAll('~', ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
}

export function displayTitle(fields: RawFields): string {
  return plainText(fields.title) || plainText(fields.subtitle)
}

export function displayYear(fields: RawFields): string {
  const year = plainText(fields.year)
  if (year) return year
  return plainText(fields.date).match(/^\d{4}/)?.[0] ?? ''
}

/** "Last", "Last & Last", or "Last et al." for three or more authors. */
export function formatAuthors(fields: RawFields): string {
  return plainText(
    new BibtexNameList(fields.author || fields.editor || '').summarize()
  )
}
