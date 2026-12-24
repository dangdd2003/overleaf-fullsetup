import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'
import Features from '../../../../../app/src/infrastructure/Features.mjs'

vi.mock(
  '../../../../../app/src/Features/Authentication/AuthenticationController.mjs',
  () => ({ default: { addEndpointToLoginWhitelist: vi.fn() } })
)
vi.mock(
  '../../../../../app/src/Features/Security/RateLimiterMiddleware.mjs',
  () => ({ default: { rateLimit: () => vi.fn() } })
)
vi.mock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({
  RateLimiter: class {},
}))
vi.mock('../../../../../app/src/Features/Email/EmailSender.mjs', () => ({
  default: { promises: { sendEmail: vi.fn() } },
}))

const { default: ContactModule, installHelpMenu } =
  await import('../../../index.mjs')

describe('contact module', function () {
  const { enableContactPage, nav } = Settings
  let webRouter

  beforeEach(function () {
    Settings.nav = {}
    webRouter = { get: vi.fn(), post: vi.fn() }
  })

  afterEach(function () {
    Settings.enableContactPage = enableContactPage
    Settings.nav = nav
  })

  it('is off by default', function () {
    expect(enableContactPage).to.equal(false)
  })

  it('adds no routes, menu entry or support feature when off', function () {
    Settings.enableContactPage = false
    ContactModule.router.apply(webRouter)
    expect(webRouter.get).not.toHaveBeenCalled()
    expect(webRouter.post).not.toHaveBeenCalled()
    expect(Settings.nav).to.deep.equal({})
    expect(Features.hasFeature('support')).to.equal(false)
  })

  it('serves the page and the form when on', function () {
    Settings.enableContactPage = true
    ContactModule.router.apply(webRouter)
    expect(webRouter.get.mock.calls[0][0]).to.equal('/contact')
    expect(webRouter.post.mock.calls[0][0]).to.equal('/support')
    expect(Features.hasFeature('support')).to.equal(true)
    const [help] = Settings.nav.header_extras
    expect(help.dropdown.filter(item => item.isContactUs)).to.have.lengthOf(1)
  })

  it('adds one contact entry to an existing Help menu', function () {
    const help = { text: 'help_and_resources', dropdown: [{ text: 'faq' }] }
    const menu = { header_extras: [help] }
    installHelpMenu(menu)
    installHelpMenu(menu)
    expect(menu.header_extras).to.deep.equal([help])
    expect(help.dropdown).to.deep.equal([
      { text: 'faq' },
      { isContactUs: true },
    ])
  })
})
