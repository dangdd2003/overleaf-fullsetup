import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'
import OError from '@overleaf/o-error'

const modulePath =
  '../../../../app/src/Features/User/UserRegistrationController.mjs'

describe('UserRegistrationController', function () {
  beforeEach(async function (ctx) {
    ctx.user = {
      _id: 'user-123',
      email: 'ada@example.com',
    }
    ctx.req = {
      body: {
        email: 'ada@example.com',
        password: 'strong-password-123',
      },
      session: {
        analyticsId: 'anon-1',
      },
      i18n: {
        translate: key => key,
      },
    }
    ctx.res = {
      statusCode: 200,
      jsonBody: null,
      status(code) {
        this.statusCode = code
        return this
      },
      json(body) {
        this.jsonBody = body
        return this
      },
    }

    ctx.AuthenticationManager = {
      validateEmail: sinon.stub().returns(null),
      validatePassword: sinon.stub().returns(null),
      getMessageForInvalidPasswordError: sinon.stub().returns({
        type: 'error',
        key: 'password-too-short',
        text: 'invalid_password_too_short',
      }),
    }
    ctx.UserRegistrationHandler = {
      promises: {
        registerNewUser: sinon.stub().resolves(ctx.user),
      },
    }
    ctx.AuthenticationController = {
      setAuditInfo: sinon.stub(),
      promises: {
        finishLogin: sinon.stub().resolves(),
      },
    }
    ctx.consume = sinon.stub().resolves()
    ctx.AsyncFormHelper = { redirect: sinon.stub() }
    ctx.UserUpdater = {
      promises: {
        confirmEmail: sinon.stub().resolves(),
        updateUser: sinon.stub().resolves(),
      },
    }
    ctx.expires = Date.now() + 60_000
    ctx.UserEmailsConfirmationHandler = {
      promises: {
        sendConfirmationCode: sinon.stub().resolves({
          confirmCode: '123456',
          confirmCodeExpiresTimestamp: ctx.expires,
        }),
      },
    }
    ctx.EmailHelper = {
      parseEmail: sinon.stub().callsFake(e => e?.trim().toLowerCase() || null),
    }

    vi.doMock(
      '../../../../app/src/Features/Authentication/AuthenticationManager.mjs',
      () => ({ default: ctx.AuthenticationManager })
    )
    vi.doMock(
      '../../../../app/src/Features/User/UserRegistrationHandler.mjs',
      () => ({ default: ctx.UserRegistrationHandler })
    )
    vi.doMock(
      '../../../../app/src/Features/Authentication/AuthenticationController.mjs',
      () => ({ default: ctx.AuthenticationController })
    )
    vi.doMock('../../../../app/src/Features/Helpers/EmailHelper.mjs', () => ({
      default: ctx.EmailHelper,
    }))

    vi.doMock('../../../../app/src/infrastructure/RateLimiter.mjs', () => ({
      RateLimiter: class {
        consume = ctx.consume
      },
    }))
    vi.doMock(
      '../../../../app/src/Features/Helpers/AsyncFormHelper.mjs',
      () => ({ default: ctx.AsyncFormHelper })
    )
    vi.doMock('../../../../app/src/Features/User/UserUpdater.mjs', () => ({
      default: ctx.UserUpdater,
    }))
    vi.doMock('../../../../app/src/Features/User/UserGetter.mjs', () => ({
      default: { promises: { getUser: sinon.stub().resolves(ctx.user) } },
    }))
    vi.doMock(
      '../../../../app/src/Features/User/UserAuditLogHandler.mjs',
      () => ({ default: { promises: { addEntry: sinon.stub().resolves() } } })
    )
    vi.doMock(
      '../../../../app/src/Features/User/UserEmailsConfirmationHandler.mjs',
      () => ({ default: ctx.UserEmailsConfirmationHandler })
    )

    ctx.controller = (await import(modulePath)).default
  })

  it('rejects an invalid email with 400', async function (ctx) {
    ctx.AuthenticationManager.validateEmail.returns({ message: 'bad' })
    await ctx.controller.register(ctx.req, ctx.res, sinon.stub())
    expect(ctx.res.statusCode).to.equal(400)
    expect(ctx.res.jsonBody).to.deep.equal({
      message: {
        type: 'error',
        text: 'email_address_is_invalid',
      },
    })
    expect(
      ctx.UserRegistrationHandler.promises.registerNewUser.called
    ).to.equal(false)
  })

  it('rejects an invalid password with 400', async function (ctx) {
    const err = new Error('too short')
    ctx.AuthenticationManager.validatePassword.returns(err)
    await ctx.controller.register(ctx.req, ctx.res, sinon.stub())
    expect(ctx.res.statusCode).to.equal(400)
    expect(ctx.res.jsonBody).to.deep.equal({
      message: {
        type: 'error',
        key: 'password-too-short',
        text: 'invalid_password_too_short',
      },
    })
    expect(
      ctx.UserRegistrationHandler.promises.registerNewUser.called
    ).to.equal(false)
  })

  it('returns 409 when the email is already registered', async function (ctx) {
    ctx.UserRegistrationHandler.promises.registerNewUser.rejects(
      new OError('EmailAlreadyRegistered')
    )
    await ctx.controller.register(ctx.req, ctx.res, sinon.stub())
    expect(ctx.res.statusCode).to.equal(409)
    expect(ctx.res.jsonBody).to.deep.equal({
      message: {
        type: 'error',
        text: 'email_already_registered',
      },
    })
  })

  it('returns 400 with password-must-be-strong key on PasswordReusedError', async function (ctx) {
    const reusedErr = new Error('reused')
    reusedErr.name = 'PasswordReusedError'
    ctx.UserRegistrationHandler.promises.registerNewUser.rejects(reusedErr)
    await ctx.controller.register(ctx.req, ctx.res, sinon.stub())
    expect(ctx.res.statusCode).to.equal(400)
    expect(ctx.res.jsonBody.message.key).to.equal('password-must-be-strong')
    expect(ctx.res.jsonBody.message.type).to.equal('error')
  })

  it('registers without logging in, and sends a confirmation code', async function (ctx) {
    await ctx.controller.register(ctx.req, ctx.res, sinon.stub())
    expect(
      ctx.UserRegistrationHandler.promises.registerNewUser.calledOnceWithExactly(
        {
          email: 'ada@example.com',
          password: 'strong-password-123',
          analyticsId: 'anon-1',
          subscribeToNewsletter: undefined,
          mustReconfirm: true,
        }
      )
    ).to.equal(true)
    expect(
      ctx.UserEmailsConfirmationHandler.promises.sendConfirmationCode.calledOnceWithExactly(
        'ada@example.com',
        true
      )
    ).to.equal(true)
    expect(ctx.req.session.pendingRegistration).to.deep.equal({
      userId: 'user-123',
      email: 'ada@example.com',
      confirmCode: '123456',
      confirmCodeExpiresTimestamp: ctx.expires,
    })
    expect(ctx.AsyncFormHelper.redirect.firstCall.args[2]).to.equal(
      '/register/confirm-email'
    )
    expect(ctx.AuthenticationController.promises.finishLogin.called).to.equal(
      false
    )
  })

  it('does not log the user in when the confirmation email fails', async function (ctx) {
    ctx.UserEmailsConfirmationHandler.promises.sendConfirmationCode.rejects(
      new Error('smtp down')
    )
    await ctx.controller.register(ctx.req, ctx.res, sinon.stub())
    expect(ctx.AuthenticationController.promises.finishLogin.called).to.equal(
      false
    )
    expect(ctx.AsyncFormHelper.redirect.called).to.equal(true)
    // and no code at all is accepted until one was sent
    ctx.req.body = { code: 'undefined' }
    await ctx.controller.confirmCode(ctx.req, ctx.res, sinon.stub())
    expect(ctx.res.statusCode).to.equal(403)
  })

  describe('confirmCode', function () {
    beforeEach(function (ctx) {
      ctx.req.ip = '127.0.0.1'
      ctx.req.body = { code: '123456' }
      ctx.req.session.pendingRegistration = {
        userId: 'user-123',
        email: 'ada@example.com',
        confirmCode: '123456',
        confirmCodeExpiresTimestamp: ctx.expires,
      }
    })

    function expectNoLogin(ctx, status) {
      expect(ctx.res.statusCode).to.equal(status)
      expect(ctx.UserUpdater.promises.confirmEmail.called).to.equal(false)
      expect(ctx.AuthenticationController.promises.finishLogin.called).to.equal(
        false
      )
    }

    it('confirms the email and completes login', async function (ctx) {
      await ctx.controller.confirmCode(ctx.req, ctx.res, sinon.stub())
      expect(
        ctx.UserUpdater.promises.confirmEmail.calledWith(
          'user-123',
          'ada@example.com'
        )
      ).to.equal(true)
      expect(
        ctx.UserUpdater.promises.updateUser.calledWith('user-123', {
          $set: { must_reconfirm: false },
        })
      ).to.equal(true)
      expect(ctx.req.session.pendingRegistration).to.equal(undefined)
      expect(ctx.req.session.justRegistered).to.equal(true)
      expect(
        ctx.AuthenticationController.promises.finishLogin.calledOnceWithExactly(
          ctx.user,
          ctx.req,
          ctx.res
        )
      ).to.equal(true)
    })

    it('accepts a code pasted with surrounding whitespace', async function (ctx) {
      ctx.req.body.code = ' 123456\n'
      await ctx.controller.confirmCode(ctx.req, ctx.res, sinon.stub())
      expect(
        ctx.AuthenticationController.promises.finishLogin.calledOnce
      ).to.equal(true)
    })

    it('rejects a wrong code', async function (ctx) {
      ctx.req.body.code = '654321'
      await ctx.controller.confirmCode(ctx.req, ctx.res, sinon.stub())
      expectNoLogin(ctx, 403)
    })

    it('rejects an expired code', async function (ctx) {
      ctx.req.session.pendingRegistration.confirmCodeExpiresTimestamp = 42
      await ctx.controller.confirmCode(ctx.req, ctx.res, sinon.stub())
      expectNoLogin(ctx, 403)
    })

    it('rejects a code without a registration', async function (ctx) {
      delete ctx.req.session.pendingRegistration
      await ctx.controller.confirmCode(ctx.req, ctx.res, sinon.stub())
      expectNoLogin(ctx, 422)
    })

    it('limits the number of guesses', async function (ctx) {
      ctx.consume.rejects({ remainingPoints: 0 })
      await ctx.controller.confirmCode(ctx.req, ctx.res, sinon.stub())
      expectNoLogin(ctx, 429)
    })
  })

  describe('resendCode', function () {
    it('replaces the code', async function (ctx) {
      ctx.req.session.pendingRegistration = { email: 'ada@example.com' }
      await ctx.controller.resendCode(ctx.req, ctx.res, sinon.stub())
      expect(ctx.req.session.pendingRegistration.confirmCode).to.equal('123456')
    })

    it('is rate limited', async function (ctx) {
      ctx.req.session.pendingRegistration = { email: 'ada@example.com' }
      ctx.consume.rejects({ remainingPoints: 0 })
      await ctx.controller.resendCode(ctx.req, ctx.res, sinon.stub())
      expect(ctx.res.statusCode).to.equal(429)
      expect(
        ctx.UserEmailsConfirmationHandler.promises.sendConfirmationCode.called
      ).to.equal(false)
    })
  })
})
