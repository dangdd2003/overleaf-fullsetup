import bodyParser from '../../../../app/src/infrastructure/BodyParserWrapper.mjs'
import references from './ModuleSettings.mjs'

// The routes that are sent the text or the entries of a whole Library at once
const LARGE_BODY_PATHS = [
  '/library/references',
  '/library/references/parse',
  '/library/references/match',
]

// Room for a 20 MB Library, or the larger size the admin allows, with every
// byte escaped in JSON
const { librarySizeBytes } = references
export const LIBRARY_BODY_LIMIT =
  2 *
  Math.max(
    20 * 1024 * 1024,
    Number.isFinite(librarySizeBytes) ? librarySizeBytes : 0
  )

const parseJson = bodyParser.json({ limit: LIBRARY_BODY_LIMIT })

/**
 * Keeps the app's parsers, which run before the session is read, from reading
 * these bodies. `libraryBody` reads them once the user is known, so nobody
 * else can send that much.
 */
export function deferLibraryBody(app) {
  app.post(LARGE_BODY_PATHS, (req, res, next) => {
    // body-parser skips a request that is marked as read
    req._body = true
    req.body = {}
    next()
  })
}

/** Route middleware for those paths, to go after the access checks. */
export function libraryBody(req, res, next) {
  req._body = false
  parseJson(req, res, next)
}
