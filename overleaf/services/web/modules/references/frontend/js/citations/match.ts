import { decodeLatex, foldText } from './latex-text'
import type { CitationHit } from './types'

// As in "Knuth, 1986" or a pasted title
const PUNCTUATION_AROUND = /^[,;:."'()]+|[,;:."'()]+$/g

/** The words of a query, folded the same way as the searched text. */
export function queryWords(query: string): string[] {
  return foldText(query)
    .split(/\s+/)
    .map(word => word.replace(PUNCTUATION_AROUND, ''))
    .filter(Boolean)
}

/** The journal and year, from BibTeX's or BibLaTeX's field names. */
export function journalOf(fields: Record<string, string>) {
  return fields.journal || fields.journaltitle || ''
}

export function yearOf(fields: Record<string, string>) {
  return fields.year || (fields.date?.match(/^\d{4}/)?.[0] ?? '')
}

/** The searchable text of an entry: key, author, title, journal, year. */
export function searchableText(hit: Pick<CitationHit, 'key' | 'fields'>) {
  const { author = '', editor = '', title = '' } = hit.fields
  return foldText(
    [
      hit.key,
      author || editor,
      title,
      journalOf(hit.fields),
      yearOf(hit.fields),
    ].join(' ')
  )
}

/** Every word of the query must appear somewhere in the entry. */
export function matchesQuery(
  hit: Pick<CitationHit, 'key' | 'fields'>,
  query: string
): boolean {
  const words = queryWords(query)
  if (words.length === 0) return true
  const text = searchableText(hit)
  return words.every(word => text.includes(word))
}

export type TextSegment = { text: string; highlighted: boolean }

/**
 * Splits the decoded text into segments, marking every place a query word
 * occurs. Case and accents are ignored when finding them.
 */
export function highlightSegments(text: string, query: string): TextSegment[] {
  const decoded = decodeLatex(text)
  const folded: { char: string; index: number }[] = []
  for (let index = 0; index < decoded.length; index++) {
    for (const char of foldText(decoded[index])) {
      folded.push({ char, index })
    }
  }
  const foldedText = folded.map(item => item.char).join('')
  const marked = new Array<boolean>(decoded.length).fill(false)
  for (const word of new Set(queryWords(query))) {
    let from = foldedText.indexOf(word)
    while (from !== -1) {
      const first = folded[from].index
      const last = folded[from + word.length - 1].index
      for (let i = first; i <= last; i++) marked[i] = true
      from = foldedText.indexOf(word, from + 1)
    }
  }
  const segments: TextSegment[] = []
  for (let i = 0; i < decoded.length; i++) {
    const highlighted = marked[i]
    const last = segments[segments.length - 1]
    if (last && last.highlighted === highlighted) {
      last.text += decoded[i]
    } else {
      segments.push({ text: decoded[i], highlighted })
    }
  }
  return segments
}
