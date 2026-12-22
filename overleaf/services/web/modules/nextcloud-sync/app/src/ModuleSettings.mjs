import Settings from '@overleaf/settings'

if (Settings.enableNextcloudSync === undefined) {
  Settings.enableNextcloudSync = process.env.NEXTCLOUD_ENABLED === 'true'
}

Settings.nextcloudSync = {
  ...Settings.nextcloudSync,
  tokenEncryptionSecret: process.env.NEXTCLOUD_TOKEN_ENCRYPTION_SECRET || '',
}

if (
  Settings.nextcloudSyncEncryptorOptions === undefined &&
  Settings.nextcloudSync.tokenEncryptionSecret
) {
  Settings.nextcloudSyncEncryptorOptions = {
    cipherLabel: '2026.12-v3',
    cipherPasswords: {
      '2026.12-v3': Settings.nextcloudSync.tokenEncryptionSecret,
    },
  }
}

export default Settings.nextcloudSync
