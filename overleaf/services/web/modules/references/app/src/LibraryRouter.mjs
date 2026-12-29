import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import { expressify } from '@overleaf/promise-utils'
import { libraryBody } from './LibraryBodyParser.mjs'
import { getAccess } from './ReferencesAccess.mjs'
import LibraryController from './LibraryController.mjs'

const writeLimiter = new RateLimiter('library-write', { points: 60, duration: 60 })
// The add dialogs ask again as the reference is typed
const matchLimiter = new RateLimiter('library-match', { points: 120, duration: 60 })
// Each parse can fetch up to 20 DOIs from doi.org
const parseLimiter = new RateLimiter('library-parse', { points: 20, duration: 60 })

/** Answers 403 unless My Library is on for the account. */
const requireLibrary = expressify(async (req, res, next) => {
  const access = await getAccess(SessionManager.getLoggedInUserId(req.session))
  if (!access.library) {
    return res.status(403).json({ error: 'feature_not_available' })
  }
  req.referencesAccess = access
  next()
})

const LibraryRouter = {
  apply(webRouter) {
    const auth = AuthenticationController.requireLogin()
    const write = RateLimiterMiddleware.rateLimit(writeLimiter)

    webRouter.get('/library', auth, requireLibrary, LibraryController.renderLibrary)
    webRouter.get('/library/trashed', auth, requireLibrary, LibraryController.renderTrashed)
    webRouter.get('/library/references', auth, requireLibrary, LibraryController.list)
    webRouter.get('/library/references/trashed-count', auth, requireLibrary, LibraryController.trashedCount)
    webRouter.get('/library/references/search', auth, requireLibrary, LibraryController.search)
    webRouter.get('/library/references/export', auth, requireLibrary, LibraryController.export)
    // With the ids in the body, for more of them than a URL can hold
    webRouter.post('/library/references/export', auth, requireLibrary, LibraryController.export)
    webRouter.post(
      '/library/references',
      auth,
      requireLibrary,
      write,
      libraryBody,
      LibraryController.add
    )
    webRouter.post(
      '/library/references/parse',
      auth,
      requireLibrary,
      RateLimiterMiddleware.rateLimit(parseLimiter),
      libraryBody,
      LibraryController.parse
    )
    webRouter.post(
      '/library/references/match',
      auth,
      requireLibrary,
      RateLimiterMiddleware.rateLimit(matchLimiter),
      libraryBody,
      LibraryController.match
    )
    webRouter.patch('/library/references/:id', auth, requireLibrary, write, LibraryController.update)
    webRouter.post('/library/references/trash', auth, requireLibrary, write, LibraryController.trash)
    webRouter.post('/library/references/restore', auth, requireLibrary, write, LibraryController.restore)
    webRouter.post('/library/references/delete', auth, requireLibrary, write, LibraryController.delete)
  },
}

export default LibraryRouter
