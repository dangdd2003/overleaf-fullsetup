/* eslint-disable
    max-len,
*/
// TODO: This file was created by bulk-decaffeinate.
// Fix any style issues and re-enable lint.
/*
 * decaffeinate suggestions:
 * DS102: Remove unnecessary code created because of implicit returns
 * Full docs: https://github.com/decaffeinate/decaffeinate/blob/master/docs/suggestions.md
 */
import HomeController from './HomeController.mjs'
import AuthenticationController from '../Authentication/AuthenticationController.mjs'
import Features from '../../infrastructure/Features.mjs'

import UniversityController from './UniversityController.mjs'

export default {
  apply(webRouter) {
    webRouter.get('/', HomeController.index)
    webRouter.get('/latex', (req, res) => res.redirect(302, '/'))
    AuthenticationController.addEndpointToLoginWhitelist('/latex')
    webRouter.get('/home', HomeController.home)
    if (Features.hasFeature('homepage')) {
      AuthenticationController.addEndpointToLoginWhitelist('/')
      AuthenticationController.addEndpointToLoginWhitelist('/home')
    }

    webRouter.get(
      '/planned_maintenance',
      HomeController.externalPage('planned_maintenance', 'Planned Maintenance')
    )

    webRouter.get('/university', UniversityController.getIndexPage)
    return webRouter.get('/university/*', UniversityController.getPage)
  },
}
