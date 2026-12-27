import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import LegalController from './LegalController.mjs'

// Upstream public/robots.txt, with only the homepage, the legal page and the
// static assets they load opened to crawlers, for link previews, search
// results and Google's OAuth branding verification
const ROBOTS_TXT = `User-agent: *
Allow: /$
Allow: /legal
Allow: /img/
Allow: /images/
Allow: /js/
Allow: /stylesheets/
Allow: /fonts/
Allow: /favicon
Allow: /apple-touch-icon
Allow: /app-icon
Disallow: /
`

const LegalRouter = {
  // The app-level hook runs before the static middleware that serves
  // public/robots.txt
  applyAppMiddleware(app) {
    app.get('/robots.txt', (req, res) => {
      res.type('text/plain').send(ROBOTS_TXT)
    })
  },

  apply(webRouter) {
    // Public page, also reachable on private instances before login
    AuthenticationController.addEndpointToLoginWhitelist('/legal')
    webRouter.get('/legal', LegalController.renderPage)
  },
}

export default LegalRouter
