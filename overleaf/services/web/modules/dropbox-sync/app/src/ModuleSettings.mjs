import Settings from '@overleaf/settings'

if (Settings.enableDropboxSync === undefined) {
  Settings.enableDropboxSync = process.env.DROPBOX_ENABLED === 'true'
}

const siteUrl = Settings.siteUrl || 'http://localhost'

Settings.dropboxSync = {
  ...Settings.dropboxSync,
  clientId: process.env.DROPBOX_CLIENT_ID || '',
  clientSecret: process.env.DROPBOX_CLIENT_SECRET || '',
  // Dropbox names the folder in Apps/ after the app, and does not tell the app.
  // Only needed for the link to the folder.
  appName: process.env.DROPBOX_APP_NAME?.trim() || '',
  // Generated and persisted by server-ce/init_scripts/100_generate_dropbox_secret.sh
  tokenEncryptionSecret: process.env.DROPBOX_TOKEN_ENCRYPTION_SECRET || '',
  redirectUri: `${siteUrl}/oauth/dropbox/callback`,
  apiBase: 'https://api.dropboxapi.com',
  contentBase: 'https://content.dropboxapi.com',
  oauthAuthorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
  scopes: [
    'files.content.read',
    'files.content.write',
    'files.metadata.read',
    'account_info.read',
  ],
}

if (
  Settings.dropboxSyncEncryptorOptions === undefined &&
  Settings.dropboxSync.tokenEncryptionSecret
) {
  Settings.dropboxSyncEncryptorOptions = {
    cipherLabel: '2026.12-v3',
    cipherPasswords: {
      '2026.12-v3': Settings.dropboxSync.tokenEncryptionSecret,
    },
  }
}

export default Settings.dropboxSync
