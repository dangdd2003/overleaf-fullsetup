import Settings from '@overleaf/settings'

if (Settings.enableReferences === undefined) {
  Settings.enableReferences = process.env.REFERENCES_ENABLED === 'true'
}

// The OAuth callbacks are derived from the resolved site URL, so they always
// match OVERLEAF_SITE_URL.
const siteUrl = Settings.siteUrl || 'http://localhost'

const librarySizeLimitMb = parseFloat(
  process.env.REFERENCES_LIBRARY_SIZE_LIMIT_MB
)

Settings.references = {
  syncIntervalMinutes: 60,
  searchCacheSeconds: 300,
  // Storage of each user's Library; no limit when unset
  librarySizeBytes:
    librarySizeLimitMb > 0 ? librarySizeLimitMb * 1024 * 1024 : Infinity,
  // Generated and persisted by server-ce/init_scripts/100_generate_references_secret.sh
  tokenEncryptionSecret: process.env.REFERENCES_TOKEN_ENCRYPTION_SECRET || '',
  zotero: {
    clientKey: process.env.ZOTERO_CLIENT_KEY || '',
    clientSecret: process.env.ZOTERO_CLIENT_SECRET || '',
    callbackUrl: `${siteUrl}/oauth/zotero/callback`,
  },
  mendeley: {
    clientId: process.env.MENDELEY_CLIENT_ID || '',
    clientSecret: process.env.MENDELEY_CLIENT_SECRET || '',
    callbackUrl: `${siteUrl}/oauth/mendeley/callback`,
  },
  ...Settings.references,
}

if (
  Settings.referencesEncryptorOptions === undefined &&
  Settings.references.tokenEncryptionSecret
) {
  Settings.referencesEncryptorOptions = {
    cipherLabel: '2026.12-v3',
    cipherPasswords: {
      '2026.12-v3': Settings.references.tokenEncryptionSecret,
    },
  }
}

// LinkedFilesController only accepts the providers listed here
if (Settings.enableReferences) {
  const { zotero, mendeley } = Settings.references
  Settings.enabledLinkedFileTypes = [
    ...new Set([
      ...(Settings.enabledLinkedFileTypes ?? []),
      ...(zotero.clientKey && zotero.clientSecret ? ['zotero'] : []),
      ...(mendeley.clientId && mendeley.clientSecret ? ['mendeley'] : []),
    ]),
  ]
}

export default Settings.references
