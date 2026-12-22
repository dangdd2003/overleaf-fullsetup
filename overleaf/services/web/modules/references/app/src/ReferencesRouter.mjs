import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import { expressify } from '@overleaf/promise-utils'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { getAccess } from './ReferencesAccess.mjs'
import ProvidersRouter from './ProvidersRouter.mjs'
import LibraryRouter from './LibraryRouter.mjs'
import ProjectReferencesRouter from './ProjectReferencesRouter.mjs'

// Pages whose frontend shows or hides References features
const PAGES = [
  '/project',
  /^\/project\/(all|owned|shared|archived|trashed|untagged|tags\/.+)$/,
  /^\/project\/[0-9a-f]{24}$/,
  '/library',
  '/library/trashed',
  '/user/settings',
]

/**
 * Hands the account's References access to the page as
 * ExposedSettings.references, with the reference managers it has linked.
 */
async function exposeAccess(req, res, next) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (userId && res.locals.ExposedSettings) {
    const [access, user] = await Promise.all([
      getAccess(userId),
      db.users.findOne(
        { _id: new ObjectId(String(userId)) },
        { projection: { refProviders: 1 } }
      ),
    ])
    res.locals.ExposedSettings = {
      ...res.locals.ExposedSettings,
      references: {
        ...access,
        linked: {
          zotero: Boolean(user?.refProviders?.zotero),
          mendeley: Boolean(user?.refProviders?.mendeley),
        },
      },
    }
  }
  next()
}

/** Answers 403 unless the account has the given References feature. */
export function requireReferencesAccess(feature) {
  return expressify(async (req, res, next) => {
    const userId = SessionManager.getLoggedInUserId(req.session)
    const access = await getAccess(userId)
    if (!access[feature]) {
      return res.status(403).json({ error: 'feature_not_available' })
    }
    req.referencesAccess = access
    next()
  })
}

const ReferencesRouter = {
  apply(webRouter) {
    webRouter.get(PAGES, expressify(exposeAccess))
    ProvidersRouter.apply(webRouter)
    LibraryRouter.apply(webRouter)
    ProjectReferencesRouter.apply(webRouter)
  },
}

export default ReferencesRouter
