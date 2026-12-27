export type ReferencesProvider = 'zotero' | 'mendeley'

export type ReferencesAccess = {
  accountLinking: boolean
  library: boolean
  librarySync: boolean
  linkedBibFiles: boolean
  citeAutocomplete: boolean
  referencePicker: boolean
  liveReferenceSearch: boolean
  visualBibEditor: boolean
  librarySizeBytes: number | null // null without a limit
  providers: Record<ReferencesProvider, boolean> // configured on this site
  linked: Record<ReferencesProvider, boolean>
}

export type LibraryEntrySource = 'manual' | ReferencesProvider

/** One Library entry as the API returns it. Synced entries are read-only. */
export type LibraryEntry = {
  id: string
  source: LibraryEntrySource
  type: string // biblatex entry type, lower case
  key: string // citation key
  fields: Record<string, string> // raw BibTeX values, lower-case names
  createdAt: string
  updatedAt: string
  trashedAt?: string
}

/** One personal or group library of a reference manager account. */
export type ProviderLibrary = {
  libraryType: 'user' | 'group'
  libraryId: string
  name: string
  collections: { id: string; name: string; parentId: string | null }[]
}

export type SyncedLibrary = {
  libraryType: 'user' | 'group'
  libraryId: string
  collections: { id: string; name: string }[]
  lastSyncedAt: string | null
  error: SyncError | null
}

export type SyncError =
  | 'relink' // access was lost, the account must be linked again
  | 'library_full' // over the Library size: select fewer collections
  | 'provider_error'

/** GET /library/sync */
export type SyncOverview = {
  running: boolean
  providers: Partial<Record<ReferencesProvider, { libraries: SyncedLibrary[] }>>
}

/** GET /references/:provider/status */
export type ProviderStatus = {
  linked: boolean
  state?:
    | 'ok'
    | 'no_library_access' // the key may not read the library
    | 'relink' // the key is not valid any more
    | 'rate_limited'
    | 'provider_error'
  username?: string
  itemCount?: number
}

/** A hit from My Library or a live provider search. */
export type ReferenceHit = {
  source: 'library' | ReferencesProvider
  key: string
  type: string
  fields: Record<string, string>
  bibtex: string // the complete entry to copy into a .bib file
}
