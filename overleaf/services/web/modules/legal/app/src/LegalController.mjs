import Path from 'node:path'
import Settings from '@overleaf/settings'

function getPageOptions() {
  return {
    title: 'privacy_and_terms',
    lastModified: Settings.legalPage.lastModified,
    appName: Settings.appName || Settings.nav?.title || 'Overleaf',
    sourceUrl: Settings.legalPage.sourceUrl,
    cookieName: Settings.cookieName,
    driveFolderName: Settings.googleDrive?.folderName || 'Overleaf',
    usesHttps: Boolean(Settings.siteUrl?.startsWith('https://')),
  }
}

const LegalController = {
  renderPage(req, res) {
    res.render(
      Path.resolve(import.meta.dirname, '../views/legal'),
      getPageOptions()
    )
  },
}

export default LegalController
