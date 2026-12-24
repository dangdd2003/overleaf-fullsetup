import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'

const sendEmail = vi.fn()
vi.mock('../../../../../app/src/Features/Email/EmailSender.mjs', () => ({
  default: { promises: { sendEmail } },
}))

const { default: ContactPageController } =
  await import('../../../app/src/ContactPageController.mjs')

describe('ContactPageController', function () {
  const { adminEmail, email, nav, statusPageUrl } = Settings
  const body = {
    email: 'sender@example.com',
    subject: 'Help\r\nBcc: x@example.com',
    subSubject: 'other',
    projectUrl: '',
    message: 'Hello',
  }

  function send(overrides = {}) {
    return new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        status(code) {
          this.statusCode = code
          return this
        },
        json() {
          resolve(this.statusCode)
        },
      }
      const req = {
        body: { ...body, ...overrides },
        session: {},
        i18n: { translate: key => key },
      }
      ContactPageController.sendMessage(req, res, reject)
    })
  }

  beforeEach(function () {
    sendEmail.mockReset().mockResolvedValue()
    Settings.adminEmail = 'admin@example.com'
    Settings.email = { parameters: {} }
  })

  afterEach(function () {
    Settings.adminEmail = adminEmail
    Settings.email = email
    Settings.nav = nav
    Settings.statusPageUrl = statusPageUrl
  })

  describe('renderPage', function () {
    function render(session = {}) {
      const res = { render: vi.fn() }
      ContactPageController.renderPage({ session }, res)
      return res.render.mock.calls[0][1]
    }

    beforeEach(function () {
      Settings.adminEmail = undefined
      Settings.statusPageUrl = undefined
      Settings.nav = {}
    })

    it('omits unconfigured support details', function () {
      expect(render()).to.include({
        contactEmail: undefined,
        statusPageUrl: undefined,
        supportTitle: undefined,
        supportText: undefined,
      })
    })

    it('shows the admin address and the configured support details', function () {
      Settings.adminEmail = 'help@example.org'
      Settings.statusPageUrl = 'https://status.example.org'
      Settings.nav.login_support_title = 'Need help?'
      Settings.nav.login_support_text = 'Weekdays only'
      expect(render()).to.include({
        contactEmail: 'help@example.org',
        statusPageUrl: 'https://status.example.org',
        supportTitle: 'Need help?',
        supportText: 'Weekdays only',
      })
    })

    it('hides the placeholder address and accepts text without a title', function () {
      Settings.adminEmail = 'placeholder@example.com'
      Settings.nav.login_support_text = 'Weekdays only'
      expect(render()).to.include({
        contactEmail: undefined,
        supportTitle: undefined,
        supportText: 'Weekdays only',
      })
    })

    it('offers the topics that the form accepts', async function () {
      const { topics } = render()
      expect(topics).to.deep.equal([
        'using_latex',
        'using_the_overleaf_editor',
        'logging_in_or_managing_your_account',
        'other',
      ])
      Settings.adminEmail = 'admin@example.com'
      for (const subSubject of topics) {
        expect(await send({ subSubject })).to.equal(200)
      }
    })

    it('uses the default website layout theme for signed-in users', function () {
      const locals = render({ user: { _id: 'user', email: body.email } })
      expect(locals).not.to.have.property('initialTheme')
      expect(locals.userEmail).to.equal(body.email)
    })
  })

  it('emails the admin, with replies going to the sender', async function () {
    expect(await send()).to.equal(200)
    const [options] = sendEmail.mock.calls[0]
    expect(options.to).to.equal('admin@example.com')
    expect(options.replyTo).to.equal('sender@example.com')
    expect(options.subject).to.equal('[Contact] Help Bcc: x@example.com')
    expect(options.text).to.contain('Hello')
  })

  it.each([undefined, 'placeholder@example.com'])(
    'reports an error when the admin address is %s',
    async function (address) {
      Settings.adminEmail = address
      expect(await send()).to.equal(503)
      expect(sendEmail).not.toHaveBeenCalled()
    }
  )

  it('drops messages from bots', async function () {
    expect(await send({ important_message: 'spam' })).to.equal(200)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('rejects an invalid email address', async function () {
    expect(await send({ email: 'nope' })).to.equal(400)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('reports an error when SMTP is not set up', async function () {
    Settings.email = undefined
    expect(await send()).to.equal(503)
  })

  it('reports an error when sending fails', async function () {
    sendEmail.mockRejectedValue(new Error('smtp'))
    expect(await send()).to.equal(503)
  })
})
