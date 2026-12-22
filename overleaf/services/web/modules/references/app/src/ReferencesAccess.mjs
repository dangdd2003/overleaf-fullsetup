import Settings from '@overleaf/settings'
import {
  REFERENCES_KEYS,
  getAdminOverride,
} from '../../../admin-user-management/app/src/AdminUserFeatures.mjs'

export const PROVIDERS = ['zotero', 'mendeley']

/** A provider without keys is hidden. */
export function isProviderConfigured(provider) {
  const { zotero, mendeley } = Settings.references ?? {}
  if (provider === 'zotero') {
    return Boolean(zotero?.clientKey && zotero?.clientSecret)
  }
  if (provider === 'mendeley') {
    return Boolean(mendeley?.clientId && mendeley?.clientSecret)
  }
  return false
}

/**
 * Effective access for one account: every feature is on unless the admin switched
 * it off. Features that build on another one are off when that one is.
 */
export async function getAccess(userId) {
  const providers = {
    zotero: isProviderConfigured('zotero'),
    mendeley: isProviderConfigured('mendeley'),
  }
  if (!userId || !Settings.enableReferences) {
    return {
      ...Object.fromEntries(REFERENCES_KEYS.map(key => [key, false])),
      librarySizeBytes: 0,
      providers: { zotero: false, mendeley: false },
    }
  }
  const override = await getAdminOverride(userId)
  const access = Object.fromEntries(
    REFERENCES_KEYS.map(key => [
      key,
      typeof override[key] === 'boolean' ? override[key] : true,
    ])
  )
  const anyProvider = providers.zotero || providers.mendeley
  access.accountLinking = access.accountLinking && anyProvider
  access.linkedBibFiles = access.linkedBibFiles && access.accountLinking
  access.librarySync =
    access.librarySync && access.library && access.accountLinking
  access.liveReferenceSearch =
    access.liveReferenceSearch && access.accountLinking
  return {
    ...access,
    librarySizeBytes: Settings.references?.librarySizeBytes ?? Infinity,
    providers: access.accountLinking
      ? providers
      : { zotero: false, mendeley: false },
  }
}
