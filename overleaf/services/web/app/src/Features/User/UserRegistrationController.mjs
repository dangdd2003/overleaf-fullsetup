import crypto from 'node:crypto'
import { expressify } from '@overleaf/promise-utils'
import logger from '@overleaf/logger'
import tsscmp from 'tsscmp'
import { RateLimiter } from '../../infrastructure/RateLimiter.mjs'
import { z, parseReq } from '../../infrastructure/Validation.mjs'
import AuthenticationController from '../Authentication/AuthenticationController.mjs'
import AuthenticationManager from '../Authentication/AuthenticationManager.mjs'
import AsyncFormHelper from '../Helpers/AsyncFormHelper.mjs'
import EmailHelper from '../Helpers/EmailHelper.mjs'
import UserAuditLogHandler from './UserAuditLogHandler.mjs'
import UserGetter from './UserGetter.mjs'
import UserUpdater from './UserUpdater.mjs'
import UserRegistrationHandler from './UserRegistrationHandler.mjs'
import UserEmailsConfirmationHandler from './UserEmailsConfirmationHandler.mjs'

const registerSchema = z.object({
  body: z.strictObject({
    email: z.string().optional(),
    password: z.string().optional(),
    subscribeToNewsletter: z.string().optional(),
  }),
})

const confirmCodeSchema = z.object({ body: z.object({ code: z.string().trim() }) })

const checkCodeRateLimiter = new RateLimiter('check-signup-code-per-email', {
  points: 10,
  duration: 60 * 60,
})
const resendCodeRateLimiter = new RateLimiter('resend-signup-code', {
  points: 1,
  duration: 60,
})

function _compromisedPasswordText(req) {
  return `${req.i18n
    .translate(
      'password_was_detected_on_a_public_list_of_known_compromised_passwords'
    )
    .replace('<0>', '')
    .replace('</0>', ' (https://haveibeenpwned.com/passwords)')} ${req.i18n.translate('use_a_different_password')}.`
}

async function register(req, res) {
  const { body } = parseReq(req, registerSchema, { logOnly: true })
  const email = EmailHelper.parseEmail(body.email)
  const invalidEmail = AuthenticationManager.validateEmail(email || '')
  if (invalidEmail) {
    return res.status(400).json({
      message: {
        type: 'error',
        text: req.i18n.translate('email_address_is_invalid'),
      },
    })
  }

  const password = body.password || ''
  const invalidPassword = AuthenticationManager.validatePassword(
    password,
    email
  )
  if (invalidPassword) {
    return res.status(400).json({
      message: AuthenticationManager.getMessageForInvalidPasswordError(
        invalidPassword,
        req
      ),
    })
  }

  let user
  try {
    user = await UserRegistrationHandler.promises.registerNewUser({
      email,
      password,
      analyticsId: req.session?.analyticsId || crypto.randomUUID(),
      subscribeToNewsletter: body.subscribeToNewsletter,
      // no login until the code sent below is confirmed
      mustReconfirm: true,
    })
  } catch (error) {
    if (error.message === 'EmailAlreadyRegistered') {
      return res.status(409).json({
        message: {
          type: 'error',
          text: req.i18n.translate('email_already_registered'),
        },
      })
    }
    if (error.name === 'InvalidPasswordError') {
      return res.status(400).json({
        message: AuthenticationManager.getMessageForInvalidPasswordError(
          error,
          req
        ),
      })
    }
    if (error.name === 'PasswordReusedError') {
      return res.status(400).json({
        message: {
          type: 'error',
          key: 'password-must-be-strong',
          text: _compromisedPasswordText(req),
        },
      })
    }
    throw error
  }

  // The redirect stays in the session until the code is confirmed
  req.session.pendingRegistration = {
    userId: user._id.toString(),
    email: user.email,
  }
  try {
    await _sendConfirmationCode(req.session.pendingRegistration, true)
  } catch (err) {
    // the confirmation page can send another one
    logger.warn({ err }, 'failed to send signup confirmation code')
  }
  AsyncFormHelper.redirect(req, res, '/register/confirm-email')
}

async function _sendConfirmationCode(pending, welcomeUser) {
  Object.assign(
    pending,
    await UserEmailsConfirmationHandler.promises.sendConfirmationCode(
      pending.email,
      welcomeUser
    )
  )
}

function _sendError(res, status, key) {
  res.status(status).json({ message: { key } })
}

async function _isRateLimited(limiter, email) {
  try {
    await limiter.consume(email, 1, { method: 'email' })
    return false
  } catch (err) {
    if (err?.remainingPoints === 0) return true
    throw err
  }
}

async function confirmCode(req, res) {
  const { body } = parseReq(req, confirmCodeSchema)
  const pending = req.session.pendingRegistration
  if (!pending) return _sendError(res, 422, 'error_performing_request')
  const { userId, email } = pending
  if (await _isRateLimited(checkCodeRateLimiter, email)) {
    return res.status(429).json({})
  }
  if (!(pending.confirmCodeExpiresTimestamp > Date.now())) {
    return _sendError(res, 403, 'expired_confirmation_code')
  }
  if (!tsscmp(pending.confirmCode, body.code)) {
    return _sendError(res, 403, 'invalid_confirmation_code')
  }

  await UserAuditLogHandler.promises.addEntry(
    userId,
    'confirm-email-via-code',
    userId,
    req.ip,
    { email }
  )
  await UserUpdater.promises.confirmEmail(userId, email)
  await UserUpdater.promises.updateUser(userId, {
    $set: { must_reconfirm: false },
  })
  const user = await UserGetter.promises.getUser(userId)
  delete req.session.pendingRegistration
  req.session.justRegistered = true
  AuthenticationController.setAuditInfo(req, { method: 'Registration' })
  await AuthenticationController.promises.finishLogin(user, req, res)
}

async function resendCode(req, res) {
  const pending = req.session.pendingRegistration
  if (!pending) return _sendError(res, 422, 'error_performing_request')
  if (await _isRateLimited(resendCodeRateLimiter, pending.email)) {
    return res.status(429).json({})
  }
  await _sendConfirmationCode(pending, false)
  res.json({ message: { key: 'we_sent_new_code' } })
}

export default {
  register: expressify(register),
  confirmCode: expressify(confirmCode),
  resendCode: expressify(resendCode),
}
