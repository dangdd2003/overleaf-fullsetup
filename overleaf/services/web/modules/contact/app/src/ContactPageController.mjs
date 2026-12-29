import Path from 'node:path'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { expressify } from '@overleaf/promise-utils'
import EmailHelper from '../../../../app/src/Features/Helpers/EmailHelper.mjs'
import EmailSender from '../../../../app/src/Features/Email/EmailSender.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import { parseReq, z } from '../../../../app/src/infrastructure/Validation.mjs'

const PLACEHOLDER_EMAIL = 'placeholder@example.com'

// Locale key -> label used in the email to the admin
const TOPICS = {
  using_latex: 'Using LaTeX',
  using_the_overleaf_editor: 'Using the editor',
  logging_in_or_managing_your_account: 'Logging in or managing your account',
  contacting_the_maintainer: 'Contacting the maintainer',
  other: 'Other',
}

const sendMessageSchema = z.object({
  body: z.object({
    email: z.string().max(255),
    subject: z.string().trim().min(1).max(255),
    subSubject: z.enum(Object.keys(TOPICS)),
    projectUrl: z.string().max(2000).optional(),
    message: z.string().trim().min(1).max(10000),
    // Hidden field: only bots fill it in
    important_message: z.string().optional(),
  }),
})

function getContactEmail() {
  return Settings.adminEmail && Settings.adminEmail !== PLACEHOLDER_EMAIL
    ? Settings.adminEmail
    : EmailHelper.parseEmail(process.env.OVERLEAF_SUPPORT_EMAIL)
}

function renderPage(req, res) {
  const statusPageUrl = Settings.statusPageUrl?.trim()

  res.render(Path.resolve(import.meta.dirname, '../views/contact'), {
    title: 'contact_us',
    topics: Object.keys(TOPICS),
    contactEmail: EmailHelper.parseEmail(process.env.OVERLEAF_SUPPORT_EMAIL),
    statusPageUrl:
      /^https?:\/\//i.test(statusPageUrl) && URL.canParse(statusPageUrl)
        ? statusPageUrl
        : undefined,
    supportTitle: Settings.nav?.login_support_title?.trim(),
    supportText: Settings.nav?.login_support_text?.trim(),
    userEmail: SessionManager.getSessionUser(req.session)?.email ?? '',
  })
}

async function sendMessage(req, res) {
  const { body } = parseReq(req, sendMessageSchema)

  if (body.important_message) {
    return res.json({})
  }

  const replyTo = EmailHelper.parseEmail(body.email)
  if (!replyTo) {
    return res.status(400).json({
      message: { text: req.i18n.translate('invalid_email_format') },
    })
  }

  const fail = () =>
    res.status(503).json({
      message: { text: req.i18n.translate('generic_something_went_wrong') },
    })

  // Without SMTP settings EmailSender only logs the email, so the message
  // would be lost while the sender is told that it was received
  const to = getContactEmail()
  if (!to || !Settings.email?.parameters) {
    logger.error({}, 'contact form needs an admin email and SMTP settings')
    return fail()
  }

  const userId = SessionManager.getLoggedInUserId(req.session)
  const subject = body.subject.replace(/\s+/g, ' ')
  const text = [
    `From: ${replyTo}`,
    `User ID: ${userId ?? 'not logged in'}`,
    `Topic: ${TOPICS[body.subSubject]}`,
    `Project URL: ${body.projectUrl || '-'}`,
    '',
    body.message,
  ].join('\n')

  try {
    await EmailSender.promises.sendEmail(
      { to, replyTo, subject: `[Contact] ${subject}`, text },
      'contactForm'
    )
  } catch (err) {
    logger.error({ err }, 'failed to send contact form message')
    return fail()
  }
  res.json({})
}

export default {
  renderPage,
  sendMessage: expressify(sendMessage),
}
