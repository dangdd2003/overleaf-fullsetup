import Settings from '@overleaf/settings'
import {
  fetchOnlyWebSettings,
  normalizeWebSearchSettings,
} from './AiAssistWebTools.mjs'

// Never merge browser-supplied endpoints or keys into shared credentials.
// An old client may still explicitly opt out, but cannot enable a disabled tool.
export async function resolveWebSearchSettings(clientSettings, providerStore) {
  if (
    !Settings.aiAssist?.webToolsEnabled ||
    clientSettings?.sourceMode === 'disabled'
  )
    return null
  const admin = await providerStore.getInternalWebSearch()
  if (admin?.sourceMode === 'disabled') return null
  if (admin && admin.sourceMode !== 'server') {
    // All search providers unchecked still allows public-page fetch, not a
    // silent fallback to a deployment search provider the admin turned off.
    return normalizeWebSearchSettings(admin, { trustedCacheOverrides: admin }) ?? fetchOnlyWebSettings(admin)
  }
  return Settings.aiAssist.serverWebSearch?.enabled
    ? Settings.aiAssist.serverWebSearch
    : fetchOnlyWebSettings()
}
