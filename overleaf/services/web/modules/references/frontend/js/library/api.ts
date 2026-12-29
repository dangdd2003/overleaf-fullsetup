import { getJSON, postJSON, patchJSON, putJSON } from '@/infrastructure/fetch-json'
import getMeta from '@/utils/meta'
import i18n from 'i18next'
import type {
  LibraryEntry,
  ProviderLibrary,
  ReferencesProvider,
  SyncOverview,
} from '../../../types'
import type { ParseResult } from '../shared/pasted-entry'
import type { RawFields } from '../shared/format'

export type EntryPayload = { type: string; key: string; fields: RawFields }

export type LibraryList = {
  entries: LibraryEntry[]
  usedBytes: number
  limitBytes: number | null // null without a limit
}

export const libraryApi = {
  list: (trashed: boolean) =>
    getJSON<LibraryList>(`/library/references?trashed=${trashed}`),

  trashedCount: async () => {
    const { count } = await getJSON<{ count: number }>(
      '/library/references/trashed-count'
    )
    return count
  },

  add: (entries: EntryPayload[]) =>
    postJSON<{ entries: LibraryEntry[] }>('/library/references', {
      body: { entries },
    }),

  parse: async (text: string): Promise<ParseResult> => {
    const result = await postJSON<{
      entries: EntryPayload[]
      errors: { input: string; error: string }[]
    }>('/library/references/parse', { body: { text } })
    return {
      entries: result.entries,
      errors: result.errors.map(({ input }) =>
        i18n.t('reference_not_found', { reference: input })
      ),
    }
  },

  match: (entries: EntryPayload[]) =>
    postJSON<{ matches: boolean[] }>('/library/references/match', {
      body: { entries },
    }),

  update: (id: string, entry: EntryPayload) =>
    patchJSON<{ entry: LibraryEntry }>(`/library/references/${id}`, {
      body: entry,
    }),

  trash: (ids: string[]) =>
    postJSON('/library/references/trash', { body: { ids } }),

  restore: (ids: string[]) =>
    postJSON('/library/references/restore', { body: { ids } }),

  remove: (ids: string[]) =>
    postJSON('/library/references/delete', { body: { ids } }),

  exportUrl: (id: string) => `/library/references/export?ids=${id}`,

  /** The .bib text of any number of entries, which a URL could not hold. */
  export: async (ids: string[]) => {
    const response = await fetch('/library/references/export', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Csrf-Token': getMeta('ol-csrfToken'),
      },
      body: JSON.stringify({ ids }),
    })
    if (!response.ok) throw new Error(`export failed: ${response.status}`)
    return await response.text()
  },

  syncOverview: () => getJSON<SyncOverview>('/library/sync'),

  startSync: (force: boolean) =>
    postJSON<{ queued: boolean }>('/library/sync', { body: { force } }),

  saveProviderSync: (
    provider: ReferencesProvider,
    libraries: {
      libraryType: string
      libraryId: string
      collections: { id: string; name: string }[]
    }[]
  ) =>
    putJSON(`/library/sync/${provider}`, { body: { libraries } }),

  providerLibraries: (provider: ReferencesProvider) =>
    getJSON<{ libraries: ProviderLibrary[] }>(
      `/references/${provider}/libraries`
    ),
}
