import { pickAvailableKey } from '@/features/bibtex/citation-key'
import { WorkIndex } from '../shared/same-reference'
import { queryWords, searchableText } from './match'
import type { CitationHit } from './types'

const MAX_HITS = 200

// The entries of the project's .bib files, kept here so that searching them
// and recognising them in other lists takes no request and no waiting
let entries: { hit: CitationHit; text: string }[] = []
let keys: string[] = []
let works = new WorkIndex<CitationHit>()

/** Set by the editor each time the project's .bib files were indexed. */
export function setProjectEntries(hits: CitationHit[]) {
  entries = hits.map(hit => ({ hit, text: searchableText(hit) }))
  keys = hits.map(({ key }) => key)
  works = new WorkIndex(hits)
}

/** An entry that was just copied, until the files are indexed again. */
export function addProjectEntry({ fields }: CitationHit, key: string) {
  const hit: CitationHit = { source: 'project', key, fields }
  entries.push({ hit, text: searchableText(hit) })
  keys.push(key)
  works.add(hit)
}

export const getProjectEntries = () => entries.map(({ hit }) => hit)

export const getProjectKeys = () => keys

export function searchProject(query: string): CitationHit[] {
  const words = queryWords(query)
  return entries
    .filter(({ text }) => words.every(word => text.includes(word)))
    .slice(0, MAX_HITS)
    .map(({ hit }) => hit)
}

/**
 * Marks an outside entry that the project has already. Another work that has
 * its key gets a free one, so that a citation never points to the wrong entry.
 */
export function comparedToProject(hit: CitationHit): CitationHit {
  const projectKey = works.find(hit.fields)?.key
  return projectKey === undefined
    ? { ...hit, key: pickAvailableKey(hit.key, keys) }
    : { ...hit, projectKey }
}

/** Leaves out a work that an earlier list, or the same one, has already. */
export function withoutRepeats(lists: CitationHit[][]): CitationHit[][] {
  const seen = new WorkIndex<CitationHit>()
  return lists.map(hits =>
    hits.filter(hit => {
      if (seen.find(hit.fields)) return false
      seen.add(hit)
      return true
    })
  )
}
