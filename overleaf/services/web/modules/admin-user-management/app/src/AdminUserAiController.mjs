import { expressify } from '@overleaf/promise-utils'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import { getCredits, getCreditHistory } from '../../../ai-assist/app/src/AiAssistCredits.mjs'
import AiAssistGlobalProviderController from '../../../ai-assist/app/src/AiAssistGlobalProviderController.mjs'

const OBJECT_ID = /^[a-f\d]{24}$/i

function actorOf(req) {
  return SessionManager.getLoggedInUserId(req.session)
}

async function audit(req, userId, operation, info = {}) {
  await UserAuditLogHandler.promises.addEntry(
    userId,
    operation,
    actorOf(req),
    req.ip,
    info
  )
}

function isObjectId(value) {
  return typeof value === 'string' && OBJECT_ID.test(value)
}

/** A site admin may not change their own AI credits. */
function isSelf(req, userId) {
  return actorOf(req) === userId
}

async function getAiCredits(req, res) {
  const { userId } = req.params
  if (!isObjectId(userId)) return res.sendStatus(404)
  res.json({ balance: await getCredits(userId) })
}

async function getAiHistory(req, res) {
  const { userId } = req.params
  if (!isObjectId(userId)) return res.sendStatus(404)
  const limit = Number.parseInt(String(req.query?.limit ?? '50'), 10)
  res.json(await getCreditHistory(userId, { limit }))
}

// Delegates to the ai-assist controller; only the audit entry is added here.
function adjustAiCredits(req, res, next) {
  const { userId } = req.params
  if (!isObjectId(userId)) return res.sendStatus(404)
  if (isSelf(req, userId)) {
    return res.status(400).json({ error: 'cannot_change_own_account' })
  }
  let status = 200
  const captured = {
    status(code) {
      status = code
      return this
    },
    json(body) {
      if (status >= 400) return res.status(status).json(body)
      const { action, amount, bucket } = req.body ?? {}
      const info = {
        action,
        ...(amount !== undefined ? { amount } : {}),
        ...(bucket !== undefined ? { bucket } : {}),
      }
      audit(req, userId, 'admin-ai-credits-adjust', info)
        .then(() => res.status(status).json(body), next)
    },
  }
  AiAssistGlobalProviderController.adjustCredits(req, captured).catch(next)
}

export default {
  getAiCredits: expressify(getAiCredits),
  getAiHistory: expressify(getAiHistory),
  adjustAiCredits,
}
