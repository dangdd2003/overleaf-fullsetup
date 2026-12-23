import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import assert from 'node:assert'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pug from 'pug'
import sinon from 'sinon'
import {
  InvalidRequestError,
  setReqValidationModeForTests,
} from '@overleaf/validation-tools'
import MockResponse from '../helpers/MockResponse.mjs'
import MockRequest from '../helpers/MockRequest.mjs'

const modulePath = '../../../../app/src/Features/User/UserPagesController'

describe('UserPagesController', function () {
  beforeEach(async function (ctx) {
    ctx.settings = {
      apis: {
        v1: {
          url: 'some.host',
          user: 'one',
          pass: 'two',
        },
      },
    }
    ctx.user = {
      _id: (ctx.user_id = 'kwjewkl'),
      features: {},
      email: 'joe@example.com',
      ip_address: '1.1.1.1',
      session_created: 'timestamp',
      thirdPartyIdentifiers: [
        {
          providerId: 'google',
          externalUserId: 'testId',
        },
      ],
      refProviders: {
        mendeley: { encrypted: 'aaaa' },
        zotero: { encrypted: 'bbbb' },
        papers: { encrypted: 'cccc' },
      },
    }
    ctx.adminEmail = 'group-admin-email@overleaf.com'
    ctx.subscriptionViewModel = {
      memberGroupSubscriptions: [],
    }

    ctx.UserGetter = {
      getUser: sinon.stub(),
      promises: { getUser: sinon.stub() },
    }
    ctx.UserSessionsManager = { getAllUserSessions: sinon.stub() }
    ctx.dropboxStatus = {}
    ctx.ErrorController = { notFound: sinon.stub() }
    ctx.SessionManager = {
      getLoggedInUserId: sinon.stub().returns(ctx.user._id),
      getSessionUser: sinon.stub().returns(ctx.user),
    }
    ctx.AuthenticationController = {
      getRedirectFromSession: sinon.stub(),
      setRedirectInSession: sinon.stub(),
    }
    ctx.Features = {
      hasFeature: sinon.stub().returns(false),
    }
    ctx.PersonalAccessTokenManager = {
      listTokens: sinon.stub().returns([]),
    }
    ctx.SubscriptionLocator = {
      promises: {
        getAdminEmail: sinon.stub().returns(ctx.adminEmail),
        getMemberSubscriptions: sinon.stub().resolves(),
      },
    }
    ctx.SplitTestHandler = {
      promises: {
        getAssignment: sinon.stub().returns('default'),
      },
    }
    ctx.Modules = {
      promises: {
        hooks: {
          fire: sinon.stub().resolves(),
        },
      },
    }

    vi.doMock('@overleaf/settings', () => ({
      default: ctx.settings,
    }))

    vi.doMock('../../../../app/src/Features/User/UserGetter', () => ({
      default: ctx.UserGetter,
    }))

    vi.doMock('../../../../app/src/Features/User/UserSessionsManager', () => ({
      default: ctx.UserSessionsManager,
    }))

    vi.doMock('../../../../app/src/Features/Errors/ErrorController', () => ({
      default: ctx.ErrorController,
    }))

    vi.doMock(
      '../../../../app/src/Features/Authentication/AuthenticationController',
      () => ({
        default: ctx.AuthenticationController,
      })
    )

    vi.doMock(
      '../../../../app/src/Features/Subscription/SubscriptionLocator',
      () => ({
        default: ctx.SubscriptionLocator,
      })
    )

    vi.doMock('../../../../app/src/infrastructure/Features', () => ({
      default: ctx.Features,
    }))

    vi.doMock(
      '../../../../modules/oauth2-server/app/src/OAuthPersonalAccessTokenManager',
      () => ({
        default: ctx.PersonalAccessTokenManager,
      })
    )

    vi.doMock(
      '../../../../app/src/Features/Authentication/SessionManager',
      () => ({
        default: ctx.SessionManager,
      })
    )

    vi.doMock(
      '../../../../app/src/Features/SplitTests/SplitTestHandler',
      () => ({
        default: ctx.SplitTestHandler,
      })
    )

    vi.doMock('../../../../app/src/infrastructure/Modules', () => ({
      default: ctx.Modules,
    }))
    ctx.request = sinon.stub()
    vi.doMock('request', () => ({
      default: ctx.request,
    }))

    ctx.UserPagesController = (await import(modulePath)).default
    ctx.req = new MockRequest(vi)
    ctx.req.capabilitySet = new Set()
    ctx.req.session.user = ctx.user
    ctx.res = new MockResponse(vi)
  })

  afterEach(function () {
    setReqValidationModeForTests(null)
  })

  describe('registerPage', function () {
    it('should render the register page', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          ctx.res.renderedTemplate.should.equal('user/register')
          resolve()
        }
        ctx.UserPagesController.registerPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should set sharedProjectData', async function (ctx) {
      ctx.req.session.sharedProjectData = {
        project_name: 'myProject',
        user_first_name: 'user_first_name_here',
      }
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          ctx.res.renderedVariables.sharedProjectData.project_name.should.equal(
            'myProject'
          )
          ctx.res.renderedVariables.sharedProjectData.user_first_name.should.equal(
            'user_first_name_here'
          )
          resolve()
        }
        ctx.UserPagesController.registerPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should set newTemplateData', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.req.session.templateData = { templateName: 'templateName' }

        ctx.res.callback = () => {
          ctx.res.renderedVariables.newTemplateData.templateName.should.equal(
            'templateName'
          )
          resolve()
        }
        ctx.UserPagesController.registerPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should not set the newTemplateData if there is nothing in the session', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          assert.equal(
            ctx.res.renderedVariables.newTemplateData.templateName,
            undefined
          )
          resolve()
        }
        ctx.UserPagesController.registerPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should set postLoginRedirect when redir query param is passed and mark noindex', async function (ctx) {
      ctx.req.query = { redir: '/project' }
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          ctx.AuthenticationController.setRedirectInSession.calledWithExactly(
            ctx.req,
            '/project'
          ).should.equal(true)
          ctx.res.renderedVariables.metadata.robotsNoindexNofollow.should.equal(
            true
          )
          resolve()
        }
        ctx.UserPagesController.registerPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })
  })

  describe('registerPage template', function () {
    const registerTemplatePath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../../app/views/user/register.pug'
    )

    function renderRegisterTemplate(ctx, { publicRegistration, settings = {} }) {
      ctx.UserPagesController.registerPage(ctx.req, ctx.res)
      const mergedSettings = {
        appName: 'Overleaf',
        adminEmail: 'admin@example.com',
        i18n: { subdomainLang: {} },
        nav: {},
        devToolbar: { enabled: false },
        ...settings,
      }
      return pug.renderFile(registerTemplatePath, {
        ...ctx.res.renderedVariables,
        hasFeature: name =>
          name === 'public-registration' ? publicRegistration : false,
        settings: mergedSettings,
        translate: (key, opts) =>
          opts?.adminEmail ? `${key}:${opts.adminEmail}` : key,
        csrfToken: 'test-csrf-token',
        scriptNonce: 'test-nonce',
        currentLngCode: 'en',
        currentUrl: '/register',
        buildCssPath: () => '/app.css',
        buildJsPath: () => '/app.js',
        buildBaseAssetPath: () => '/',
        buildImgPath: () => '/img.png',
        entrypointStyles: () => [],
        entrypointScripts: () => [],
        mathJaxPath: '/mathjax',
        dictionariesRoot: '/dicts',
        ExposedSettings: {},
        getUserEmail: () => '',
        getLoggedInUserId: () => '',
        getSessionUser: () => null,
        getSessionAnalyticsId: () => '',
        hasAdminAccess: () => false,
        canRedirectToAdminDomain: () => false,
        hasAdminCapability: () => false,
        hasNonAdminDomainCapability: () => false,
        nav: { header_extras: [], left_footer: [], right_footer: [] },
        showThinFooter: true,
        moduleIncludes: () => '',
        customerIoEnabled: false,
        deferScripts: true,
        shouldLoadHotjar: false,
        isManagedAccount: false,
        userRestrictions: [],
        projectDashboardReact: false,
        usersBestSubscription: null,
        websiteRedesignOverride: false,
        fixedSizeDocument: false,
        initialTheme: 'light',
      })
    }

    it('renders the contact-admin message when public-registration is disabled', function (ctx) {
      const html = renderRegisterTemplate(ctx, { publicRegistration: false })
      expect(html).to.include('contact_admin_to_create_account')
      expect(html).to.include('admin@example.com')
      expect(html).to.not.include('name="registerForm"')
      expect(html).to.not.include('action="/register"')
      expect(html).to.not.include('recaptcha.net')
    })

    it('renders the signup form when public-registration is enabled', function (ctx) {
      const html = renderRegisterTemplate(ctx, { publicRegistration: true })
      expect(html).to.include('name="registerForm"')
      expect(html).to.include('action="/register"')
      expect(html).to.include('method="POST"')
      expect(html).to.include('data-ol-async-form')
      expect(html).to.include('name="email"')
      expect(html).to.include('type="email"')
      expect(html).to.include('name="password"')
      expect(html).to.include('type="password"')
      expect(html).to.not.include('contact_admin_to_create_account')
      expect(html).to.not.include('recaptcha.net')
    })

    it('renders the reCAPTCHA widget when public-registration and siteKey are enabled', function (ctx) {
      const html = renderRegisterTemplate(ctx, {
        publicRegistration: true,
        settings: {
          recaptcha: { siteKey: 'test-site-key', disabled: {} },
        },
      })
      expect(html).to.include('g-recaptcha')
      expect(html).to.include('recaptcha.net')
      expect(html).to.include('data-sitekey="test-site-key"')
      expect(html).to.include('captcha-action-name="register"')
    })
  })

  describe('registerConfirmEmailPage', function () {
    it('redirects to /project without a pending code', function (ctx) {
      ctx.UserPagesController.registerConfirmEmailPage(ctx.req, ctx.res)
      ctx.res.redirectedTo.should.equal('/project')
    })

    it('renders the confirm page', function (ctx) {
      ctx.req.session.pendingRegistration = { email: 'ada@example.com' }
      ctx.UserPagesController.registerConfirmEmailPage(ctx.req, ctx.res)
      ctx.res.renderedTemplate.should.equal('user/registerConfirmEmail')
      ctx.res.renderedVariables.email.should.equal('ada@example.com')
    })
  })

  describe('signupRedirect', function () {
    it('should redirect /signup to /register', function (ctx) {
      ctx.req.query = {}
      ctx.UserPagesController.signupRedirect(ctx.req, ctx.res)
      ctx.res.redirectedTo.should.equal('/register')
    })

    it('should preserve query string when redirecting /signup to /register', function (ctx) {
      ctx.req.query = { redir: '/project', utm_source: 'test' }
      ctx.UserPagesController.signupRedirect(ctx.req, ctx.res)
      ctx.res.redirectedTo.should.equal(
        '/register?redir=%2Fproject&utm_source=test'
      )
    })
  })

  describe('loginForm', function () {
    it('should render the login page', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          ctx.res.renderedTemplate.should.equal('user/login')
          resolve()
        }
        ctx.UserPagesController.loginPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    describe('when an explicit redirect is set via query string', function () {
      const redir = '/somewhere/in/particular'

      beforeEach(function (ctx) {
        ctx.AuthenticationController.getRedirectFromSession = sinon
          .stub()
          .returns(null)
        ctx.AuthenticationController.setRedirectInSession = sinon.stub()
        ctx.req.query = { redir }
      })

      it('should set a redirect', async function (ctx) {
        await new Promise((resolve, reject) => {
          ctx.res.callback = page => {
            ctx.AuthenticationController.setRedirectInSession.callCount.should.equal(
              1
            )
            expect(
              ctx.AuthenticationController.setRedirectInSession.lastCall.args[1]
            ).to.equal(redir)
            resolve()
          }
          ctx.UserPagesController.loginPage(
            ctx.req,
            ctx.res,
            ctx.rejectOnError(reject)
          )
        })
      })
    })

    describe('request validation', function () {
      beforeEach(function (ctx) {
        // a bracketed query param (e.g. ?redir[foo]=bar) parses to a nested
        // object, which the query schema (string | string[] values only)
        // rejects
        ctx.req.query = { redir: { foo: 'bar' } }
        ctx.AuthenticationController.getRedirectFromSession = sinon
          .stub()
          .returns(null)
      })

      it('should still process the request in log mode', async function (ctx) {
        setReqValidationModeForTests('log')
        await new Promise((resolve, reject) => {
          ctx.res.callback = () => {
            expect(
              ctx.AuthenticationController.setRedirectInSession
            ).to.have.been.calledWith(ctx.req, { foo: 'bar' })
            resolve()
          }
          ctx.UserPagesController.loginPage(
            ctx.req,
            ctx.res,
            ctx.rejectOnError(reject)
          )
        })
      })

      it('should reject the request when enforced', function (ctx) {
        setReqValidationModeForTests('enforce')
        expect(() =>
          ctx.UserPagesController.loginPage(ctx.req, ctx.res)
        ).to.throw(InvalidRequestError)
        expect(ctx.AuthenticationController.setRedirectInSession).to.not.have
          .been.called
      })
    })
  })

  describe('sessionsPage', function () {
    beforeEach(function (ctx) {
      ctx.UserSessionsManager.getAllUserSessions.callsArgWith(2, null, [])
    })

    it('should render user/sessions', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          ctx.res.renderedTemplate.should.equal('user/sessions')
          resolve()
        }
        ctx.UserPagesController.sessionsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should include current session data in the view', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          expect(ctx.res.renderedVariables.currentSession).to.deep.equal({
            ip_address: '1.1.1.1',
            session_created: 'timestamp',
          })
          resolve()
        }
        ctx.UserPagesController.sessionsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should have called getAllUserSessions', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = page => {
          ctx.UserSessionsManager.getAllUserSessions.callCount.should.equal(1)
          resolve()
        }
        ctx.UserPagesController.sessionsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    describe('when getAllUserSessions produces an error', function () {
      beforeEach(function (ctx) {
        ctx.UserSessionsManager.getAllUserSessions.callsArgWith(
          2,
          new Error('woops')
        )
      })

      it('should call next with an error', async function (ctx) {
        await new Promise(resolve => {
          ctx.next = err => {
            assert(err !== null)
            assert(err instanceof Error)
            resolve()
          }
          ctx.UserPagesController.sessionsPage(ctx.req, ctx.res, ctx.next)
        })
      })
    })
  })

  describe('settingsPage', function () {
    beforeEach(function (ctx) {
      ctx.request.get = sinon
        .stub()
        .callsArgWith(1, null, { statusCode: 200 }, { has_password: true })
      ctx.UserGetter.promises.getUser = sinon.stub().resolves(ctx.user)
    })

    it('should render user/settings', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          ctx.res.renderedTemplate.should.equal('user/settings')
          resolve()
        }
        ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should send user', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          ctx.res.renderedVariables.user.id.should.equal(ctx.user._id)
          ctx.res.renderedVariables.user.email.should.equal(ctx.user.email)
          resolve()
        }
        ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it("should set 'shouldAllowEditingDetails' to true", async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          ctx.res.renderedVariables.shouldAllowEditingDetails.should.equal(true)
          resolve()
        }
        ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should restructure thirdPartyIdentifiers data for template use', async function (ctx) {
      const expectedResult = {
        google: 'testId',
      }
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          expect(ctx.res.renderedVariables.thirdPartyIds).to.include(
            expectedResult
          )
          resolve()
        }
        ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it("should set and clear 'projectSyncSuccessMessage'", async function (ctx) {
      ctx.req.session.projectSyncSuccessMessage = 'Some Sync Success'
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          ctx.res.renderedVariables.projectSyncSuccessMessage.should.equal(
            'Some Sync Success'
          )
          expect(ctx.req.session.projectSyncSuccessMessage).to.not.exist
          resolve()
        }
        ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it("should set and clear 'projectSyncErrorMessage'", async function (ctx) {
      ctx.req.session.projectSyncErrorMessage = 'Some Sync Error'
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          ctx.res.renderedVariables.projectSyncErrorMessage.should.equal(
            'Some Sync Error'
          )
          expect(ctx.req.session.projectSyncErrorMessage).to.not.exist
          resolve()
        }
        ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it("should leave 'projectSyncErrorMessage' undefined when not set on the session", async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          expect(ctx.res.renderedVariables.projectSyncErrorMessage).to.not.exist
          resolve()
        }
        ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should cast refProviders to booleans', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          expect(ctx.res.renderedVariables.user.refProviders).to.deep.equal({
            mendeley: true,
            papers: true,
            zotero: true,
          })
          resolve()
        }
        ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should send the correct managed user admin email', async function (ctx) {
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          expect(
            ctx.res.renderedVariables.currentManagedUserAdminEmail
          ).to.equal(ctx.adminEmail)
          resolve()
        }
        ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    it('should send info for groups with SSO enabled', async function (ctx) {
      ctx.user.enrollment = {
        sso: [
          {
            groupId: 'abc123abc123',
            primary: true,
            linkedAt: new Date(),
          },
        ],
      }
      const group1 = {
        _id: 'abc123abc123',
        teamName: 'Group SSO Rulz',
        admin_id: {
          email: 'admin.email@ssolove.com',
        },
        linked: true,
      }
      const group2 = {
        _id: 'def456def456',
        admin_id: {
          email: 'someone.else@noname.co.uk',
        },
        linked: false,
      }

      ctx.Modules.promises.hooks.fire
        .withArgs('getUserGroupsSSOEnrollmentStatus')
        .resolves([[group1, group2]])
      await new Promise((resolve, reject) => {
        ctx.res.callback = () => {
          expect(
            ctx.res.renderedVariables.memberOfSSOEnabledGroups
          ).to.deep.equal([
            {
              groupId: 'abc123abc123',
              groupName: 'Group SSO Rulz',
              adminEmail: 'admin.email@ssolove.com',
              linked: true,
            },
            {
              groupId: 'def456def456',
              groupName: undefined,
              adminEmail: 'someone.else@noname.co.uk',
              linked: false,
            },
          ])
          resolve()
        }

        ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res,
          ctx.rejectOnError(reject)
        )
      })
    })

    describe('AI review tools', function () {
      beforeEach(function (ctx) {
        ctx.settings.enableCollaboration = true
      })

      afterEach(function (ctx) {
        delete ctx.settings.enableCollaboration
      })

      it('should send aiReviewToolsAvailable and aiReviewTools as true', async function (ctx) {
        ctx.user.aiFeatures = { reviewTools: true }
        await new Promise((resolve, reject) => {
          ctx.res.callback = () => {
            ctx.res.renderedVariables.aiReviewToolsAvailable.should.equal(true)
            ctx.res.renderedVariables.aiReviewTools.should.equal(true)
            resolve()
          }
          ctx.UserPagesController.settingsPage(
            ctx.req,
            ctx.res,
            ctx.rejectOnError(reject)
          )
        })
      })

      it('should send aiReviewTools as false when it is off', async function (ctx) {
        ctx.user.aiFeatures = { enabled: true, reviewTools: false }
        await new Promise((resolve, reject) => {
          ctx.res.callback = () => {
            ctx.res.renderedVariables.aiReviewToolsAvailable.should.equal(true)
            ctx.res.renderedVariables.aiReviewTools.should.equal(false)
            resolve()
          }
          ctx.UserPagesController.settingsPage(
            ctx.req,
            ctx.res,
            ctx.rejectOnError(reject)
          )
        })
      })

      it('should send aiReviewTools as false by default', async function (ctx) {
        await new Promise((resolve, reject) => {
          ctx.res.callback = () => {
            ctx.res.renderedVariables.aiReviewTools.should.equal(false)
            resolve()
          }
          ctx.UserPagesController.settingsPage(
            ctx.req,
            ctx.res,
            ctx.rejectOnError(reject)
          )
        })
      })

      it('should send aiReviewToolsAvailable as false when collaboration is disabled', async function (ctx) {
        delete ctx.settings.enableCollaboration
        ctx.user.aiFeatures = { reviewTools: true }
        await new Promise((resolve, reject) => {
          ctx.res.callback = () => {
            ctx.res.renderedVariables.aiReviewToolsAvailable.should.equal(false)
            resolve()
          }
          ctx.UserPagesController.settingsPage(
            ctx.req,
            ctx.res,
            ctx.rejectOnError(reject)
          )
        })
      })
    })

    describe('when ldap.updateUserDetailsOnLogin is true', function () {
      beforeEach(function (ctx) {
        ctx.settings.ldap = { updateUserDetailsOnLogin: true }
      })

      afterEach(function (ctx) {
        delete ctx.settings.ldap
      })

      it('should set "shouldAllowEditingDetails" to false', async function (ctx) {
        await new Promise((resolve, reject) => {
          ctx.res.callback = () => {
            ctx.res.renderedVariables.shouldAllowEditingDetails.should.equal(
              false
            )
            resolve()
          }
          ctx.UserPagesController.settingsPage(
            ctx.req,
            ctx.res,
            ctx.rejectOnError(reject)
          )
        })
      })
    })

    describe('when saml.updateUserDetailsOnLogin is true', function () {
      beforeEach(function (ctx) {
        ctx.settings.saml = { updateUserDetailsOnLogin: true }
      })

      afterEach(function (ctx) {
        delete ctx.settings.saml
      })

      it('should set "shouldAllowEditingDetails" to false', async function (ctx) {
        await new Promise((resolve, reject) => {
          ctx.res.callback = () => {
            ctx.res.renderedVariables.shouldAllowEditingDetails.should.equal(
              false
            )
            resolve()
          }
          ctx.UserPagesController.settingsPage(
            ctx.req,
            ctx.res,
            ctx.rejectOnError(reject)
          )
        })
      })
    })

    describe('request validation', function () {
      beforeEach(function (ctx) {
        // an unrecognized query param (e.g. a tracking param on an old
        // link) is rejected by the strict query schema
        ctx.req.query = {
          remove: 'someone@example.com',
          utm_source: 'newsletter',
        }
      })

      it('should still process the request in log mode', async function (ctx) {
        setReqValidationModeForTests('log')
        await new Promise((resolve, reject) => {
          ctx.res.callback = () => {
            ctx.res.renderedVariables.reconfirmationRemoveEmail.should.equal(
              'someone@example.com'
            )
            resolve()
          }
          ctx.UserPagesController.settingsPage(
            ctx.req,
            ctx.res,
            ctx.rejectOnError(reject)
          )
        })
      })

      it('should reject an invalid remove query value', async function (ctx) {
        setReqValidationModeForTests('enforce')
        ctx.req.query = { remove: { foo: 'bar' } }
        await ctx.UserPagesController.settingsPage(
          ctx.req,
          ctx.res
        ).should.be.rejectedWith(InvalidRequestError)
        expect(ctx.UserGetter.promises.getUser).to.not.have.been.called
      })
    })

    describe('with an oauth-complete query param', function () {
      it('accepts any string value', async function (ctx) {
        ctx.req.query = { 'oauth-complete': 'github' }
        await new Promise((resolve, reject) => {
          ctx.res.callback = () => {
            ctx.res.renderedTemplate.should.equal('user/settings')
            resolve()
          }
          ctx.UserPagesController.settingsPage(
            ctx.req,
            ctx.res,
            ctx.rejectOnError(reject)
          )
        })
      })
    })
  })
})
