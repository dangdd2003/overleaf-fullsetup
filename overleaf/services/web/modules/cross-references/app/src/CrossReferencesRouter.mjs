import { expressify } from '@overleaf/promise-utils'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import AuthorizationMiddleware from '../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import { hasAccess } from './CrossReferencesAccess.mjs'
import CrossReferencesController from './CrossReferencesController.mjs'

const targetRateLimiter = new RateLimiter('cross-references-target', {
  points: 300,
  duration: 60,
})
const usagesRateLimiter = new RateLimiter('cross-references-usages', {
  points: 30,
  duration: 60,
})
const problemsRateLimiter = new RateLimiter('cross-references-problems', {
  points: 60,
  duration: 60,
})
const renameRateLimiter = new RateLimiter('cross-references-rename', {
  points: 30,
  duration: 60,
})

const BASE = '/project/:Project_id/cross-references'

/** Hands the account's access to the editor page. */
async function exposeAccess(req, res, next) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (res.locals.ExposedSettings) {
    res.locals.ExposedSettings = {
      ...res.locals.ExposedSettings,
      crossReferences: await hasAccess(userId),
    }
  }
  next()
}

async function requireAccess(req, res, next) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (!(await hasAccess(userId))) {
    return res.status(403).json({ error: 'feature_not_available' })
  }
  next()
}

const CrossReferencesRouter = {
  apply(webRouter) {
    webRouter.get(/^\/project\/[0-9a-f]{24}$/, expressify(exposeAccess))
    webRouter.get(
      `${BASE}/target`,
      AuthenticationController.requireLogin(),
      expressify(requireAccess),
      AuthorizationMiddleware.ensureUserCanReadProject,
      RateLimiterMiddleware.rateLimit(targetRateLimiter),
      expressify(CrossReferencesController.getTarget)
    )
    webRouter.get(
      `${BASE}/usages`,
      AuthenticationController.requireLogin(),
      expressify(requireAccess),
      AuthorizationMiddleware.ensureUserCanReadProject,
      RateLimiterMiddleware.rateLimit(usagesRateLimiter),
      expressify(CrossReferencesController.getUsages)
    )
    webRouter.get(
      `${BASE}/doc/:doc_id/problems`,
      AuthenticationController.requireLogin(),
      expressify(requireAccess),
      AuthorizationMiddleware.ensureUserCanReadProject,
      RateLimiterMiddleware.rateLimit(problemsRateLimiter),
      expressify(CrossReferencesController.getProblems)
    )
    webRouter.post(
      `${BASE}/rename/preview`,
      AuthenticationController.requireLogin(),
      expressify(requireAccess),
      AuthorizationMiddleware.ensureUserCanWriteOrReviewProjectContent,
      RateLimiterMiddleware.rateLimit(renameRateLimiter),
      expressify(CrossReferencesController.previewRename)
    )
    webRouter.post(
      `${BASE}/rename`,
      AuthenticationController.requireLogin(),
      expressify(requireAccess),
      AuthorizationMiddleware.ensureUserCanWriteOrReviewProjectContent,
      RateLimiterMiddleware.rateLimit(renameRateLimiter),
      expressify(CrossReferencesController.rename)
    )
  },
}

export default CrossReferencesRouter
