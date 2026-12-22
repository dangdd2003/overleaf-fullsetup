import getMeta from '@/utils/meta'
import { PROVIDERS } from '../library/providers'
import type { ReferencesAccess, ReferencesProvider } from '../../../types'
import type { UserSettings } from '../../../../../types/user-settings'

export function getReferencesAccess(): ReferencesAccess | undefined {
  return getMeta('ol-ExposedSettings').references
}

export function isProviderLinkable(
  access: ReferencesAccess | undefined,
  provider: ReferencesProvider
) {
  return Boolean(access?.accountLinking && access.providers[provider])
}

/** The linked reference managers this account can search live. */
export function liveSearchProviders(): ReferencesProvider[] {
  const access = getReferencesAccess()
  if (!access?.liveReferenceSearch) return []
  return PROVIDERS.filter(
    provider => access.providers[provider] && access.linked[provider]
  )
}

/** The reference managers that the user's settings search as they cite. */
export const searchedProviders = (
  userSettings: UserSettings
): ReferencesProvider[] =>
  userSettings.referencesSearchMode === 'simple'
    ? []
    : liveSearchProviders().filter(
        provider => userSettings[provider]?.enabled !== false
      )
