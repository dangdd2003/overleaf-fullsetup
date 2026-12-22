import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import AuthorizationMiddleware from '../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import ProjectReferencesController from './ProjectReferencesController.mjs'

const addRateLimiter = new RateLimiter('references-project-add', {
  points: 60,
  duration: 60,
})

const ProjectReferencesRouter = {
  apply(webRouter) {
    webRouter.post(
      '/project/:Project_id/references/add',
      AuthenticationController.requireLogin(),
      AuthorizationMiddleware.ensureUserCanWriteProjectContent,
      RateLimiterMiddleware.rateLimit(addRateLimiter),
      ProjectReferencesController.addReference
    )
  },
}

export default ProjectReferencesRouter
