import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import ContactPageController from './ContactPageController.mjs'

const supportRateLimiter = new RateLimiter('support-request', {
  points: 5,
  duration: 60 * 60,
})

const ContactPageRouter = {
  apply(webRouter) {
    // Public, also for people who cannot log in
    AuthenticationController.addEndpointToLoginWhitelist('/contact')
    AuthenticationController.addEndpointToLoginWhitelist('/support')

    webRouter.get('/contact', ContactPageController.renderPage)
    webRouter.post(
      '/support',
      RateLimiterMiddleware.rateLimit(supportRateLimiter, { ipOnly: true }),
      ContactPageController.sendMessage
    )
  },
}

export default ContactPageRouter
