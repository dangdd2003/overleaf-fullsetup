import { expressify } from '@overleaf/promise-utils'
import logger from '@overleaf/logger'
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

// The credits have moved: an error here would make the admin repeat it.
async function auditDone(req, userId, operation, info) {
  try {
    await audit(req, userId, operation, info)
  } catch (err) {
    logger.error(
      { err, userId, adminId: actorOf(req), operation, info },
      'Failed to write the audit log entry of a completed credit change'
    )
  }
}

function isObjectId(value) {
  return typeof value === 'string' && OBJECT_ID.test(value)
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
      auditDone(req, userId, 'admin-ai-credits-adjust', info)
        .then(() => res.status(status).json(body))
    },
  }
  AiAssistGlobalProviderController.adjustCredits(req, captured).catch(next)
}

export default {
  getAiCredits: expressify(getAiCredits),
  getAiHistory: expressify(getAiHistory),
  adjustAiCredits,
}
