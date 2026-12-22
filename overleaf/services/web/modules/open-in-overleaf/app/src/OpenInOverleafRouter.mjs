import logger from '@overleaf/logger'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import OpenInOverleafController from './OpenInOverleafController.mjs'

//   GET  /docs  link form (`/docs?snip_uri=…`). requireLogin keeps the query
//               through the login round trip.
//   POST /docs  form submission from any site. No CSRF token is possible, so
//               CSRF is off for this route; cross-origin posts still need the
//               site in ALLOWED_ORIGINS when cross-origin blocking is on.
//   GET  /devs  documentation page, public even when public access is off.

// Bound pending previews as well as the requests that create projects.
const openInOverleafRateLimiter = new RateLimiter('open-in-overleaf', {
  points: 20,
  duration: 60,
})

const ipLimit = RateLimiterMiddleware.rateLimit(
  new RateLimiter('open-in-overleaf-ip', { points: 60, duration: 60 }),
  { ipOnly: true }
)

export default {
  apply(webRouter) {
    logger.debug({}, 'Init open-in-overleaf router')

    webRouter.csrf?.disableDefaultCsrfProtection?.('/docs', 'POST')
    // A cross-site POST must not replace a login cookie hidden by SameSite
    webRouter.sessionAutostartMiddleware?.disableSessionAutostartForRoute(
      '/docs',
      'POST',
      (_req, _res, next) => next()
    )
    // Private instances: let a signed-out POST reach stashForLogin, which
    // keeps the body and sends the visitor through login
    AuthenticationController.addEndpointToLoginWhitelist(
      (pathname, req) => pathname === '/docs' && req.method === 'POST'
    )

    webRouter.get(
      '/docs',
      ipLimit,
      AuthenticationController.requireLogin(),
      RateLimiterMiddleware.rateLimit(openInOverleafRateLimiter),
      OpenInOverleafController.openProject
    )
    webRouter.post(
      '/docs',
      ipLimit,
      // Before stashForLogin, so signed-out visitors cannot fill redis
      RateLimiterMiddleware.rateLimit(openInOverleafRateLimiter),
      OpenInOverleafController.stashForLogin,
      AuthenticationController.requireLogin(),
      OpenInOverleafController.openProject
    )

    // Only the initial form endpoint is exempt; confirmation requires core CSRF.
    webRouter.post(
      '/docs/confirm',
      AuthenticationController.requireLogin(),
      ipLimit,
      RateLimiterMiddleware.rateLimit(openInOverleafRateLimiter),
      OpenInOverleafController.confirmProject
    )

    // The guide is public, like overleaf.com/devs
    AuthenticationController.addEndpointToLoginWhitelist('/devs')
    webRouter.get('/devs', OpenInOverleafController.devsPage)
  },
}
