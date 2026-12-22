import { BibtexNameList } from '../../../../shared/bibtex/bibtex-name.mts'
import { latexToUnicode } from '../../../../shared/bibtex/latex-to-unicode.mts'

const DOI_LINK = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i
const YEAR = /\b\d{4}\b/

// Lower case letters and digits, one space between words
const plain = value =>
  latexToUnicode(String(value ?? ''))
    .replace(/[{}]/g, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/**
 * What finds the same paper again, whatever its key: the DOI, and the first
 * author's surname with the title and year. A token that cannot be made is
 * left out, so the partial indexes skip it.
 * @param {Record<string, string>} fields
 */
export function matchTokensOf(fields) {
  const tokens = {}
  const doi = String(fields.doi ?? '')
    .trim()
    .replace(DOI_LINK, '')
    .toLowerCase()
  if (doi) tokens.doi = doi
  const first = new BibtexNameList(fields.author ?? '').names[0]
  const surname = first ? plain(first.toLast()) : ''
  const title = plain(fields.title)
  const year =
    YEAR.exec(String(fields.year ?? ''))?.[0] ??
    YEAR.exec(String(fields.date ?? ''))?.[0] ??
    ''
  if (surname && title && year) {
    tokens.authorTitleYear = `${surname}|${title}|${year}`
  }
  return tokens
}
