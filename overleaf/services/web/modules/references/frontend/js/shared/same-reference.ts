import { foldText } from '../citations/latex-text'
import { displayYear, type RawFields } from './format'

const doiOf = ({ doi = '' }: RawFields) =>
  doi
    .trim()
    .toLowerCase()
    .replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/, '')

const titleOf = ({ title = '' }: RawFields) =>
  foldText(title)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

type Indexed<T> = { entry: T; doi: string; year: string }

/**
 * Finds the entry that is the same work as another, whatever their keys: by
 * DOI, else by title and year. A DOI or a year that only one of them has says
 * nothing.
 */
export class WorkIndex<T extends { fields: RawFields }> {
  private byDoi = new Map<string, T>()
  private byTitle = new Map<string, Indexed<T>[]>()

  constructor(entries: T[] = []) {
    for (const entry of entries) this.add(entry)
  }

  add(entry: T) {
    const { fields } = entry
    const doi = doiOf(fields)
    const title = titleOf(fields)
    if (doi && !this.byDoi.has(doi)) this.byDoi.set(doi, entry)
    if (!title) return
    const indexed = { entry, doi, year: displayYear(fields) }
    const same = this.byTitle.get(title)
    if (same) same.push(indexed)
    else this.byTitle.set(title, [indexed])
  }

  find(fields: RawFields): T | undefined {
    const doi = doiOf(fields)
    const found = doi && this.byDoi.get(doi)
    if (found) return found
    const year = displayYear(fields)
    return this.byTitle
      .get(titleOf(fields))
      ?.find(
        other =>
          !(doi && other.doi) &&
          (!year || !other.year || year === other.year)
      )?.entry
  }
}

export const isSameReference = (a: RawFields, b: RawFields) =>
  new WorkIndex([{ fields: a }]).find(b) !== undefined
