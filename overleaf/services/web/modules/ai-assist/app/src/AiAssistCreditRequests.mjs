import crypto from 'node:crypto'
import { User } from '../../../../app/src/models/User.mjs'
import {
  getCollectionInternal,
  startSession as defaultStartSession,
} from '../../../../app/src/infrastructure/mongodb.mjs'
import { creditListPage } from './AiAssistCreditPagination.mjs'
import { toUserIdString } from './AiAssistCreditCycle.mjs'
import {
  getCreditsForUsers as defaultGetCreditsForUsers,
  grantTopUpCredits as defaultGrantTopUpCredits,
} from './AiAssistCredits.mjs'

const USER_ID = /^[a-f\d]{24}$/i
const REQUEST_ID = /^[a-f\d-]{36}$/
const STATUSES = ['pending', 'approved', 'declined']
const MAX_GRANT = 1_000_000
const MAX_SEARCHED_USERS = 1000
export const MAX_REASON_CHARS = 500

function requestError(message, code, status) {
  return Object.assign(new Error(message), { code, status })
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// What the user sees of their own request
function serialize(doc) {
  return {
    id: doc._id,
    reason: doc.reason,
    status: doc.status,
    credits: doc.credits ?? null,
    createdAt: doc.createdAt.toISOString(),
    decidedAt: doc.decidedAt?.toISOString() ?? null,
  }
}

/**
 * A user's requests for more AI credits. A pending one holds `openKey`, whose
 * unique index allows one per user. Approving it grants the credits into the
 * same wallet as an admin grant, in one transaction with the new status.
 */
export function createCreditRequestService({
  collection = () => getCollectionInternal('aiAssistCreditRequests'),
  userModel = User,
  creditService = {
    getCreditsForUsers: defaultGetCreditsForUsers,
    grantTopUpCredits: defaultGrantTopUpCredits,
  },
  startSession = defaultStartSession,
  now = () => new Date(),
} = {}) {
  async function createRequest(userId, rawReason) {
    const uid = toUserIdString(userId)
    if (!USER_ID.test(uid)) throw requestError('Invalid user ID', 'invalidUserId', 400)
    const reason = typeof rawReason === 'string' ? rawReason.trim() : ''
    if (!reason || reason.length > MAX_REASON_CHARS) {
      throw requestError(
        `Enter a reason of at most ${MAX_REASON_CHARS} characters`,
        'invalidReason',
        400
      )
    }
    const doc = {
      _id: crypto.randomUUID(),
      userId: uid,
      openKey: uid,
      reason,
      status: 'pending',
      createdAt: now(),
    }
    const coll = await collection()
    const pending =
      (await coll.findOne({ openKey: uid })) ??
      (await coll.insertOne(doc).then(
        () => null,
        err => {
          if (err.code !== 11000) throw err
          return true
        }
      ))
    if (pending) {
      throw requestError(
        'You already have a pending request',
        'creditRequestPending',
        409
      )
    }
    return serialize(doc)
  }

  /** The user's newest request, or null. */
  async function latestRequest(userId) {
    const [doc] = await (await collection())
      .find({ userId: toUserIdString(userId) })
      .sort({ createdAt: -1 })
      .limit(1)
      .toArray()
    return doc ? serialize(doc) : null
  }

  async function searchFilter(q) {
    if (!q) return {}
    if (USER_ID.test(q)) return { userId: toUserIdString(q) }
    const users = await userModel
      .find({ email: { $regex: escapeRegex(q), $options: 'i' } }, { _id: 1 })
      .limit(MAX_SEARCHED_USERS)
      .lean()
      .exec()
    return { userId: { $in: users.map(user => toUserIdString(user._id)) } }
  }

  async function listRequests({ status, q, page, limit } = {}) {
    const coll = await collection()
    const filter = {
      ...(await searchFilter(q)),
      ...(STATUSES.includes(status) ? { status } : {}),
    }
    const [total, pendingCount] = await Promise.all([
      coll.countDocuments(filter),
      coll.countDocuments({ status: 'pending' }),
    ])
    const pagination = creditListPage({ page, limit }, total)
    const docs = await coll
      .find(filter)
      .sort({ createdAt: -1, _id: 1 })
      .skip((pagination.page - 1) * pagination.limit)
      .limit(pagination.limit)
      .toArray()
    const userIds = [...new Set(docs.map(doc => doc.userId))]
    const [users, balances] = await Promise.all([
      userModel
        .find({ _id: { $in: userIds } }, { email: 1, first_name: 1, last_name: 1 })
        .lean()
        .exec(),
      creditService.getCreditsForUsers(userIds),
    ])
    const userById = new Map(users.map(user => [toUserIdString(user._id), user]))
    const balanceById = new Map(userIds.map((id, i) => [id, balances[i]]))
    return {
      requests: docs.map(doc => {
        const user = userById.get(doc.userId)
        const { allowance, bonus, used, topUpRemaining, remaining } =
          balanceById.get(doc.userId)
        return {
          ...serialize(doc),
          userId: doc.userId,
          email: user?.email ?? '',
          name: [user?.first_name, user?.last_name].filter(Boolean).join(' '),
          usage: { allowance, bonus, used, topUpRemaining, remaining },
        }
      }),
      pendingCount,
      ...pagination,
    }
  }

  // The status filter is the lock: only one decision can find it pending
  async function close(requestId, fields, session) {
    if (!REQUEST_ID.test(String(requestId))) {
      throw requestError('Request not found', 'creditRequestNotFound', 404)
    }
    const coll = await collection()
    const result = await coll.findOneAndUpdate(
      { _id: requestId, status: 'pending' },
      { $set: { ...fields, decidedAt: now() }, $unset: { openKey: '' } },
      { returnDocument: 'after', ...(session ? { session } : {}) }
    )
    const doc = result?.value ?? (result?._id ? result : null)
    if (doc) return doc
    if (await coll.findOne({ _id: requestId }, session ? { session } : {})) {
      throw requestError(
        'This request was already answered',
        'creditRequestClosed',
        409
      )
    }
    throw requestError('Request not found', 'creditRequestNotFound', 404)
  }

  async function approveRequest(requestId, rawCredits, { actorId = null } = {}) {
    const credits = Number(rawCredits)
    if (!Number.isSafeInteger(credits) || credits < 1 || credits > MAX_GRANT) {
      throw requestError('Invalid credit grant amount', 'invalidAmount', 400)
    }
    const session = await startSession()
    try {
      let doc
      await session.withTransaction(
        async () => {
          doc = await close(
            requestId,
            { status: 'approved', credits, decidedBy: actorId },
            session
          )
          await creditService.grantTopUpCredits(doc.userId, credits, {
            source: 'credit_request',
            idempotencyKey: `request:${requestId}`,
            actorId,
            session,
          })
        },
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
      )
      return { ...serialize(doc), userId: doc.userId }
    } finally {
      await session.endSession()
    }
  }

  async function declineRequest(requestId, { actorId = null } = {}) {
    const doc = await close(requestId, { status: 'declined', decidedBy: actorId })
    return { ...serialize(doc), userId: doc.userId }
  }

  return { createRequest, latestRequest, listRequests, approveRequest, declineRequest }
}

export default createCreditRequestService()
