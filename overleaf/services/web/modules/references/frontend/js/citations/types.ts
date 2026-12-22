import type { ReferencesProvider } from '../../../types'

export type CitationSource = 'project' | 'library' | ReferencesProvider

/** One entry the cite autocomplete and the reference picker can offer. */
export type CitationHit = {
  source: CitationSource
  key: string
  // What a list shows; the server has the rest of an outside entry
  fields: Record<string, string>
  // Where an entry from outside the project is, for its source
  id?: string
  // The key of the same work in the project's .bib files, if it is there
  projectKey?: string
}

export const idOf = ({ source, id, key }: CitationHit) =>
  id === undefined ? key : `${source}:${id}`
