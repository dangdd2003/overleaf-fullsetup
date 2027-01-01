import Settings from '@overleaf/settings'

if (Settings.githubSync === undefined) {
  const siteUrl = Settings.siteUrl || 'http://localhost'

  Settings.githubSync = {
    clientId: process.env.GITHUB_CLIENT_ID || '',
    clientSecret: process.env.GITHUB_CLIENT_SECRET || '',
    redirectUri: `${siteUrl}/auth/github/callback`,
    // Generated and persisted by server-ce/init_scripts/100_generate_github_secret.sh
    tokenSecret: process.env.GITHUB_TOKEN_ENCRYPTION_SECRET || '',
    reposDir: '/var/lib/overleaf/data/github-sync/repos',
    apiBase: 'https://api.github.com',
    gitBase: 'https://github.com',
  }
}

if (Settings.enableGithubSync === undefined) {
  // Accounts are linked only by the OAuth sign-in, so GitHub needs its credentials
  Settings.enableGithubSync =
    process.env.GITHUB_SYNC_ENABLED === 'true' &&
    Boolean(Settings.githubSync.clientId && Settings.githubSync.clientSecret)
}

if (
  Settings.githubSyncEncryptorOptions === undefined &&
  Settings.githubSync.tokenSecret
) {
  Settings.githubSyncEncryptorOptions = {
    cipherLabel: '2026.1-v3',
    cipherPasswords: {
      '2026.1-v3': Settings.githubSync.tokenSecret,
    },
  }
}

export default Settings.githubSync
