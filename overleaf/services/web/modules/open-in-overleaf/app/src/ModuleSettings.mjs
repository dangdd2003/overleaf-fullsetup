import Settings from '@overleaf/settings'

if (Settings.enableOpenInOverleaf === undefined) {
  Settings.enableOpenInOverleaf = process.env.OPEN_IN_APP_API_ENABLED === 'true'
}

export default Settings
