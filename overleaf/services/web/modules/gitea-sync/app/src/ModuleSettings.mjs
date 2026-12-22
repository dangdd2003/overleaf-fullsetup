import Settings from '@overleaf/settings'

if (Settings.enableGiteaSync === undefined) {
  Settings.enableGiteaSync = process.env.GITEA_SYNC_ENABLED === 'true'
}

if (Settings.giteaSync === undefined) {
  Settings.giteaSync = {
    // Users enter their own server address and access token; nothing is
    // configured per instance here.
    // Generated and persisted by server-ce/init_scripts/100_generate_gitea_secret.sh
    tokenSecret: process.env.GITEA_TOKEN_ENCRYPTION_SECRET || '',
    reposDir: '/var/lib/overleaf/data/gitea-sync/repos',
  }
}

if (
  Settings.giteaSyncEncryptorOptions === undefined &&
  Settings.giteaSync.tokenSecret
) {
  Settings.giteaSyncEncryptorOptions = {
    cipherLabel: '2026.1-v3',
    cipherPasswords: {
      '2026.1-v3': Settings.giteaSync.tokenSecret,
    },
  }
}

export default Settings.giteaSync
