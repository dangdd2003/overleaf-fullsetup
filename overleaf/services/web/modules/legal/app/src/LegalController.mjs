import Path from 'node:path'
import Settings from '@overleaf/settings'

function translateOrFallback(req, key, fallback) {
  if (typeof req?.i18n?.translate === 'function') {
    const translated = req.i18n.translate(key)
    if (translated && translated !== key) {
      return translated
    }
  }
  return fallback
}

function getPageOptions(req) {
  return {
    title: translateOrFallback(req, 'privacy_and_terms', 'Privacy & Terms'),
    lastModified: Settings.legalPage.lastModified,
    appName: Settings.appName || Settings.nav?.title || 'Overleaf',
    sourceUrl: Settings.legalPage.sourceUrl,
    cookieName: Settings.cookieName,
    deviceCookieName: Settings.deviceHistory?.cookieName || 'deviceHistory',
    driveFolderName: Settings.googleDrive?.folderName || 'Overleaf',
    usesHttps: Boolean(Settings.siteUrl?.startsWith('https://')),
  }
}

const LegalController = {
  renderPage(req, res) {
    res.render(
      Path.resolve(import.meta.dirname, '../views/legal'),
      getPageOptions(req)
    )
  },
}

export default LegalController
