import { expect } from 'chai'
import UserHelper from './helpers/User.mjs'

const User = UserHelper.promises

describe('Home', function () {
  describe('GET /latex', function () {
    it('should redirect a signed-out user to /', async function () {
      const user = new User()
      const { response } = await user.doRequest('get', {
        url: '/latex',
        followRedirect: false,
      })
      expect(response.statusCode).to.equal(302)
      expect(response.headers.location).to.equal('/')
    })
  })

  describe('GET /', function () {
    it('should redirect a logged-in user to /project', async function () {
      const user = new User()
      await user.login()
      const { response } = await user.doRequest('get', {
        url: '/',
        followRedirect: false,
      })
      expect(response.statusCode).to.equal(302)
      expect(response.headers.location).to.equal('/project')
    })
  })
})
