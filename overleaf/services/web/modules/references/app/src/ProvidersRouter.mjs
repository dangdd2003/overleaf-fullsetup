import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import ProvidersController from './ProvidersController.mjs'

const rateLimiters = {
  linking: new RateLimiter('references-linking', { points: 10, duration: 60 }),
  libraries: new RateLimiter('references-libraries', {
    points: 20,
    duration: 60,
  }),
  status: new RateLimiter('references-status', { points: 20, duration: 60 }),
  // One request for each pause in typing
  search: new RateLimiter('references-search', { points: 120, duration: 60 }),
  sync: new RateLimiter('references-sync', { points: 20, duration: 60 }),
}

const ProvidersRouter = {
  apply(webRouter) {
    const requireLogin = AuthenticationController.requireLogin()
    const limit = name => RateLimiterMiddleware.rateLimit(rateLimiters[name])

    webRouter.get(
      '/auth/:provider(zotero|mendeley)/oauth',
      requireLogin,
      limit('linking'),
      ProvidersController.startLinking
    )
    webRouter.get(
      '/oauth/:provider(zotero|mendeley)/callback',
      requireLogin,
      limit('linking'),
      ProvidersController.finishLinking
    )
    webRouter.post(
      '/auth/:provider(zotero|mendeley)/unlink',
      requireLogin,
      limit('linking'),
      ProvidersController.unlink
    )
    webRouter.get(
      '/references/:provider(zotero|mendeley)/libraries',
      requireLogin,
      limit('libraries'),
      ProvidersController.getLibraries
    )
    webRouter.get(
      '/references/:provider(zotero|mendeley)/search',
      requireLogin,
      limit('search'),
      ProvidersController.search
    )
    webRouter.get(
      '/references/:provider(zotero|mendeley)/status',
      requireLogin,
      limit('status'),
      ProvidersController.getStatus
    )
    webRouter.get('/library/sync', requireLogin, ProvidersController.getSync)
    webRouter.put(
      '/library/sync/:provider(zotero|mendeley)',
      requireLogin,
      limit('sync'),
      ProvidersController.saveSync
    )
    webRouter.post(
      '/library/sync',
      requireLogin,
      limit('sync'),
      ProvidersController.startSync
    )
  },
}

export default ProvidersRouter
