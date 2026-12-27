import Settings from '@overleaf/settings'

if (Settings.enableGitlabSync === undefined) {
  Settings.enableGitlabSync = process.env.GITLAB_SYNC_ENABLED === 'true'
}

if (Settings.gitlabSync === undefined) {
  const siteUrl = Settings.siteUrl || 'http://localhost'

  Settings.gitlabSync = {
    clientId: process.env.GITLAB_CLIENT_ID || '',
    clientSecret: process.env.GITLAB_CLIENT_SECRET || '',
    redirectUri: `${siteUrl}/auth/gitlab/callback`,
    // Generated and persisted by server-ce/init_scripts/100_generate_gitlab_secret.sh
    tokenSecret: process.env.GITLAB_TOKEN_ENCRYPTION_SECRET || '',
    reposDir: '/var/lib/overleaf/data/gitlab-sync/repos',
    // The sign-in is for gitlab.com only; fixed in code
    apiBase: 'https://gitlab.com/api/v4',
    gitBase: 'https://gitlab.com',
  }
}

if (
  Settings.gitlabSyncEncryptorOptions === undefined &&
  Settings.gitlabSync.tokenSecret
) {
  Settings.gitlabSyncEncryptorOptions = {
    cipherLabel: '2026.1-v3',
    cipherPasswords: {
      '2026.1-v3': Settings.gitlabSync.tokenSecret,
    },
  }
}

export default Settings.gitlabSync
