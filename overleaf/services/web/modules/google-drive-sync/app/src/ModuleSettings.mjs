import Settings from '@overleaf/settings'

if (Settings.enableGoogleDriveSync === undefined) {
  Settings.enableGoogleDriveSync = process.env.GOOGLE_DRIVE_ENABLED === 'true'
}

const siteUrl = Settings.siteUrl || 'http://localhost'

// A positive whole number from the environment, or the fallback
function intFromEnv(name, fallback) {
  const raw = (process.env[name] || '').trim()
  return /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : fallback
}

Settings.googleDrive = {
  ...Settings.googleDrive,
  clientId: process.env.GOOGLE_DRIVE_CLIENT_ID || '',
  clientSecret: process.env.GOOGLE_DRIVE_CLIENT_SECRET || '',
  // Generated and persisted by server-ce/init_scripts/100_generate_google_drive_secret.sh
  tokenEncryptionSecret: process.env.GOOGLE_DRIVE_TOKEN_ENCRYPTION_SECRET || '',
  redirectUri: `${siteUrl}/oauth/google-drive/callback`,
  // Google only calls https endpoints
  webhookUrl: siteUrl.startsWith('https://')
    ? `${siteUrl}/google-drive/webhook`
    : '',
  // The Drive API quota of the Google Cloud project, per process
  maxRps: intFromEnv('GOOGLE_DRIVE_MAX_RPS', 8),
  folderName: 'Overleaf',
}

if (
  Settings.googleDriveEncryptorOptions === undefined &&
  Settings.googleDrive.tokenEncryptionSecret
) {
  Settings.googleDriveEncryptorOptions = {
    cipherLabel: '2026.12-v3',
    cipherPasswords: {
      '2026.12-v3': Settings.googleDrive.tokenEncryptionSecret,
    },
  }
}

export default Settings.googleDrive
