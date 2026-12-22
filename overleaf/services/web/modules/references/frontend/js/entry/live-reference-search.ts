import type { LiveReferenceSearch } from '@/features/source-editor/extensions/language'
import type { UserSettings } from '../../../../../types/user-settings'
import type { ReferencesProvider } from '../../../types'
import { createLiveSearch } from '../citations/search'
import { searchedProviders } from '../providers/references-access'

/** What the editor's cite completion asks the reference managers with. */
export function createLiveReferenceSearch(
  userSettings: UserSettings
): LiveReferenceSearch | undefined {
  const providers: string[] = searchedProviders(userSettings)
  if (providers.length === 0) return undefined
  return async (provider, query, signal) => {
    if (!providers.includes(provider)) return []
    if (signal.aborted) return undefined
    const { search, cancel } = createLiveSearch(provider as ReferencesProvider)
    signal.addEventListener('abort', cancel)
    // Why a search failed is shown in the reference picker
    return (await search(query))?.hits
  }
}
