import crypto from 'node:crypto'
import { User } from '../../../../app/src/models/User.mjs'
import { getCollectionInternal, startSession } from '../../../../app/src/infrastructure/mongodb.mjs'
import Features from '../../../../app/src/infrastructure/Features.mjs'
import { isAiEnabled } from './AiAssistPreference.mjs'
import creditsConfigStore, { DEFAULT_CREDITS_CONFIG, normalizeAllowance } from './AiAssistCreditsConfigStore.mjs'
import { resolveLedger, toUserIdString } from './AiAssistCreditCycle.mjs'

const USER_ID = /^[a-f\d]{24}$/i
const MS_PER_DAY = 86_400_000
const DISPATCH_GRACE_MS = 5 * 60_000
const RECOVERY_BATCH = 50

// Admin deductions must remove the full amount or nothing.
export class CreditShortfallError extends Error {
  constructor(availableMilli) {
    super(`Only ${availableMilli / 1000} top-up credits are available to deduct`)
    this.name = 'CreditShortfallError'
    this.code = 'insufficientCredits'
    this.status = 409
  }
}

export class CreditExhaustedError extends Error {
  constructor() {
    super('Your AI credits have been exhausted')
    this.name = 'CreditExhaustedError'
    this.code = 'aiCreditsExhausted'
    this.status = 402
  }
}

export { creditCycle } from './AiAssistCreditCycle.mjs'

function toMilliCredits(amount, errorMessage = 'invalid credit amount') {
  const milliCredits = Math.round(amount * 1000)
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(milliCredits) ||
    milliCredits <= 0 ||
    Math.abs(milliCredits / 1000 - amount) > 1e-9
  ) {
    throw new Error(errorMessage)
  }
  return milliCredits
}

const USAGE_FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'reasoningTokens']

// The provider-reported token counts kept on a settled ledger entry
function usageRecord(usage) {
  if (!usage || typeof usage !== 'object') return null
  const record = {}
  for (const key of USAGE_FIELDS) {
    if (Number.isSafeInteger(usage[key]) && usage[key] > 0) record[key] = usage[key]
  }
  return Object.keys(record).length ? record : null
}

function toNonNegativeMilliCredits(amount, errorMessage = 'invalid credit amount') {
  if (amount === 0) return 0
  return toMilliCredits(amount, errorMessage)
}

function fromMilli(milli) {
  return Math.round((Number(milli) || 0)) / 1000
}

// Keep the original source on the ledger, but group both generators in Usage.
// Only these fixed keys may become Mongo field paths.
const USAGE_SOURCES = new Map([
  ['chat', 'chat'],
  ['suggest-fix', 'suggest-fix'],
  ['completion', 'completion'],
  ['language', 'language'],
  ['writing', 'writing'],
  ['texgpt', 'texgpt'],
  ['equation', 'generators'],
  ['table', 'generators'],
])
const USAGE_CATEGORIES = new Set(USAGE_SOURCES.values())

function usageIncrements(category, monthlyMilli, topUpMilli, requests) {
  const key = `featureUsage.${category}`
  return {
    [`${key}.monthlyMilli`]: monthlyMilli,
    [`${key}.topUpMilli`]: topUpMilli,
    [`${key}.requests`]: requests,
  }
}

// The monthly ceiling in milli-credits. No limit (null allowance) is unbounded.
function monthlyCapMilli(allowance, bonusMilli) {
  return allowance === null ? Infinity : allowance * 1000 + bonusMilli
}

function featureUsageForCycle(cycle) {
  const usage = cycle?.featureUsage ?? {}
  const pendingMonthly = usage.pendingMonthlyMilli ?? 0
  const features = {}
  for (const key of USAGE_CATEGORIES) {
    const { monthlyMilli = 0, topUpMilli = 0, requests = 0 } = usage[key] ?? {}
    features[key] = { credits: fromMilli(monthlyMilli + topUpMilli), requests }
  }
  return {
    features,
    pending: fromMilli(pendingMonthly + (usage.pendingTopUpMilli ?? 0)),
  }
}

function activeWalletLots(walletDoc, instant) {
  if (!walletDoc) return []
  return walletDoc.lots
    .filter(lot => lot.remainingMilli > 0 && (lot.expiresAt === null || lot.expiresAt > instant))
    .sort((a, b) => {
      const aExp = a.expiresAt?.getTime() ?? Infinity
      const bExp = b.expiresAt?.getTime() ?? Infinity
      return aExp === bExp ? a.createdAt - b.createdAt : aExp - bExp
    })
}

function summarizeWallet(walletDoc, instant) {
  const lots = activeWalletLots(walletDoc, instant)
  return {
    totalMilli: lots.reduce((total, lot) => total + lot.remainingMilli, 0),
    lotsCount: lots.length,
    nextExpiry: lots[0]?.expiresAt?.toISOString() ?? null,
  }
}

function createInMemoryCollection() {
  const docs = new Map()
  const matches = (doc, query) => Object.entries(query).every(([k, v]) => {
    if (v?.$in) return v.$in.includes(doc[k])
    if (v?.$lte !== undefined) return doc[k] != null && doc[k] <= v.$lte
    return v == null ? doc[k] == null : doc[k] === v
  })
  return {
    async findOne(query = {}) {
      if (query._id !== undefined) return docs.get(query._id) ?? null
      if (query.idempotencyKey !== undefined) {
        for (const d of docs.values()) {
          if (d.idempotencyKey === query.idempotencyKey) return d
        }
        return null
      }
      return null
    },
    find(query = {}) {
      const items = [...docs.values()].filter(d => matches(d, query))
      return {
        sort() { return this },
        limit(n) { items.splice(n); return this },
        async toArray() { return items },
      }
    },
    async insertOne(doc) {
      const id = doc._id ?? crypto.randomUUID()
      if (doc.idempotencyKey) {
        for (const existing of docs.values()) {
          if (existing.idempotencyKey === doc.idempotencyKey) {
            const err = new Error('duplicate idempotencyKey')
            err.code = 11000
            throw err
          }
        }
      }
      const stored = { ...doc, _id: id }
      docs.set(id, stored)
      return { insertedId: id }
    },
    async updateOne(query, update) {
      const existing = docs.get(query._id)
      if (!existing && update.$setOnInsert) {
        docs.set(query._id, { _id: query._id, ...update.$setOnInsert })
        return { matchedCount: 0, modifiedCount: 0 }
      }
      if (!existing || !matches(existing, query)) return { matchedCount: 0, modifiedCount: 0 }
      for (const key of Object.keys(update.$unset ?? {})) delete existing[key]
      if (update.$set) Object.assign(existing, update.$set)
      if (update.$push?.lots) {
        existing.lots = [...(existing.lots ?? []), update.$push.lots]
      }
      return { matchedCount: 1, modifiedCount: 1 }
    },
    async findOneAndUpdate(query, update, opts) {
      const existing = docs.get(query._id)
      if (!existing) {
        if (opts?.upsert) {
          const next = { _id: query._id, ...(update.$setOnInsert ?? {}), ...(update.$set ?? {}) }
          if (update.$push?.lots) next.lots = [update.$push.lots]
          docs.set(query._id, next)
          return { value: { ...next } }
        }
        return { value: null }
      }
      if (query.version !== undefined && existing.version !== query.version) {
        return { value: null }
      }
      if (update.$set) Object.assign(existing, update.$set)
      if (update.$inc) {
        for (const [k, v] of Object.entries(update.$inc)) {
          existing[k] = (existing[k] ?? 0) + v
        }
      }
      if (update.$push?.lots) {
        existing.lots = [...(existing.lots ?? []), update.$push.lots]
      }
      return { value: { ...existing } }
    },
  }
}

export function createCreditService({
  collection,
  walletCollection = null,
  ledgerCollection = null,
  getSignupDate = async () => null,
  isEmailUnconfirmed = async () => false,
  getUnconfirmedUsers = async () => new Set(),
  isEnabled = isAiEnabled,
  getCreditsConfig = async () => DEFAULT_CREDITS_CONFIG,
  now = () => new Date(),
  startCreditSession = startSession,
}) {
  const fallbackWallet = createInMemoryCollection()
  const fallbackLedger = createInMemoryCollection()
  const getWallets = async () =>
    walletCollection ? walletCollection() : fallbackWallet
  const getLedger = async () =>
    ledgerCollection ? ledgerCollection() : fallbackLedger

  // `loaded` holds what getCreditsForUsers read for all its users at once
  async function context(userId, loaded = null) {
    const uid = toUserIdString(userId)
    if (!USER_ID.test(uid)) throw new Error('invalid user id')
    const config = loaded?.config ?? (await getCreditsConfig())
    const instant = now()
    const coll = await collection()

    const getSignupAnchor = async () =>
      new Date((await getSignupDate(uid)) ?? parseInt(uid.slice(0, 8), 16) * 1000)
    const cycle = await resolveLedger(coll, uid, instant, getSignupAnchor,
      loaded?.states.get(`${uid}:current`))
    // The site's monthly credits wait until the account email is confirmed
    // (anti-abuse). What an admin gave this user does not, nor does a site
    // without a monthly limit.
    const emailConfirmationRequired =
      cycle.allowance == null &&
      config.monthlyAllowance != null &&
      (loaded ? loaded.unconfirmed.has(uid) : await isEmailUnconfirmed(uid))
    return {
      ...cycle,
      uid,
      allowance: emailConfirmationRequired
        ? 0
        : cycle.allowance ?? config.monthlyAllowance,
      customAllowance: cycle.allowance,
      emailConfirmationRequired,
      instant,
      topUpExpiryDays: config.topUpExpiryDays,
    }
  }

  function balance(ctx, cycle, walletDoc = null) {
    const usedMilli = cycle?.used ?? 0
    const bonusMilli = cycle?.bonus ?? 0
    const used = fromMilli(usedMilli)
    const bonus = fromMilli(bonusMilli)
    // Without a limit there is no balance to show: monthlyRemaining and remaining are null.
    const unlimited = ctx.allowance === null
    const monthlyRemainingMilli = unlimited
      ? null
      : Math.max(0, monthlyCapMilli(ctx.allowance, bonusMilli) - usedMilli)
    const monthlyRemaining = unlimited ? null : fromMilli(monthlyRemainingMilli)
    const walletSummary = summarizeWallet(walletDoc, ctx.instant)
    const topUpRemaining = fromMilli(walletSummary.totalMilli)
    const remaining = unlimited
      ? null
      : fromMilli(monthlyRemainingMilli + walletSummary.totalMilli)
    return {
      allowance: ctx.allowance,
      customAllowance: ctx.customAllowance,
      bonus,
      used,
      monthlyRemaining,
      topUpRemaining,
      topUpNextExpiry: walletSummary.nextExpiry,
      topUpLotsCount: walletSummary.lotsCount,
      remaining,
      asOf: ctx.instant.toISOString(),
      cycleStart: ctx.start.toISOString(),
      cycleEnd: ctx.end.toISOString(),
      emailConfirmationRequired: ctx.emailConfirmationRequired,
    }
  }

  async function ensureCycleDoc(coll, ctx, session) {
    // _id is intrinsically unique; duplicate upsert under a race is harmless.
    try {
      await coll.updateOne(
        { _id: ctx.id },
        {
          $setOnInsert: {
            userId: ctx.uid,
            cycleStart: ctx.start,
            cycleEnd: ctx.end,
            used: 0,
            bonus: 0,
            resetId: null,
          },
        },
        { upsert: true, session }
      )
    } catch (err) {
      if (session || err.code !== 11000) throw err
    }
  }

  async function ensureWalletDoc(wallets, uid, instant, session) {
    try {
      await wallets.updateOne(
        { _id: uid },
        {
          $setOnInsert: {
            userId: uid,
            lots: [],
            version: 1,
            updatedAt: instant,
          },
        },
        { upsert: true, session }
      )
    } catch (err) {
      if (session || err.code !== 11000) throw err
    }
  }

  async function getCredits(userId) {
    const ctx = await context(userId)
    const [doc, walletDoc] = await Promise.all([
      (await collection()).findOne({ _id: ctx.id }),
      (await getWallets()).findOne({ _id: ctx.uid }),
    ])
    return { ...balance(ctx, doc, walletDoc), featureUsage: featureUsageForCycle(doc) }
  }

  /** The same as getCredits for each user, in the same order. */
  async function getCreditsForUsers(userIds) {
    const uids = userIds.map(toUserIdString)
    const coll = await collection()
    const findAll = async (from, ids) =>
      new Map((await from.find({ _id: { $in: ids } }).toArray()).map(doc => [doc._id, doc]))
    const [config, unconfirmed, states] = await Promise.all([
      getCreditsConfig(),
      getUnconfirmedUsers(uids),
      findAll(coll, uids.map(uid => `${uid}:current`)),
    ])
    const contexts = await Promise.all(
      uids.map(uid => context(uid, { config, unconfirmed, states }))
    )
    const [cycles, wallets] = await Promise.all([
      findAll(coll, contexts.map(ctx => ctx.id)),
      findAll(await getWallets(), uids),
    ])
    return contexts.map(ctx => {
      const cycle = cycles.get(ctx.id)
      return { ...balance(ctx, cycle, wallets.get(ctx.uid)), featureUsage: featureUsageForCycle(cycle) }
    })
  }

  // The driver retries the whole transaction on a write conflict. Never retry
  // one half of a mixed debit, or compensate a write with an unknown outcome.
  async function takeCredits(ctx, milliCredits, session, {
    scope = null, category, immediateDebit,
  } = {}) {
    const coll = await collection()
    const wallets = await getWallets()
    const options = { session }
    let cycleDoc = await coll.findOne({ _id: ctx.id }, options)
    if (!cycleDoc) throw Object.assign(new Error('credit cycle not found'), { code: 'creditCycleMissing' })
    let walletDoc = await wallets.findOne({ _id: ctx.uid }, options)
    // The hold's ceiling excludes later allowance changes, grants and resets.
    const limit = scope
      ? (cycleDoc.resetId === scope.resetId ? scope.monthlyLimit : 0)
      : monthlyCapMilli(ctx.allowance, cycleDoc.bonus)
    const eligibleLots = scope && new Map(scope.walletAmounts)
    const monthly = Math.min(milliCredits, Math.max(0, limit - cycleDoc.used),
      scope?.monthlyAvailable ?? Infinity)
    let needed = milliCredits - monthly
    const fromWalletLots = []
    const active = activeWalletLots(walletDoc, ctx.instant)
    // Reservations must be fully affordable; settlement may collect a partial overage.
    const nextLots = []
    for (const lot of active) {
      const take = Math.min(lot.remainingMilli, needed, eligibleLots ? eligibleLots.get(lot.lotId) ?? 0 : Infinity)
      if (take > 0) {
        fromWalletLots.push({
          lotId: lot.lotId, source: lot.source,
          createdAt: lot.createdAt, expiresAt: lot.expiresAt,
          initialMilli: lot.initialMilli, milli: take,
        })
        needed -= take
      }
      if (take < lot.remainingMilli) nextLots.push({ ...lot, remainingMilli: lot.remainingMilli - take })
    }
    if (needed && !scope) return null
    if (monthly || category) {
      const increments = { used: monthly }
      if (category) {
        const topUp = milliCredits - monthly
        // Cached searches are final debits, not new model calls.
        Object.assign(increments, immediateDebit
          ? usageIncrements(category, monthly, topUp, 0)
          : { 'featureUsage.pendingMonthlyMilli': monthly, 'featureUsage.pendingTopUpMilli': topUp })
      }
      const result = await coll.findOneAndUpdate(
        { _id: ctx.id, ...(monthly ? { used: { $lte: limit - monthly } } : {}) },
        { $inc: increments }, { returnDocument: 'after', session }
      )
      cycleDoc = result?.value ?? (result?._id ? result : null)
      if (!cycleDoc) throw new Error('credit cycle update conflict')
    }
    if (fromWalletLots.length) {
      const result = await wallets.findOneAndUpdate(
        { _id: ctx.uid, version: walletDoc.version },
        { $set: { lots: nextLots, updatedAt: ctx.instant }, $inc: { version: 1 } },
        { returnDocument: 'after', session }
      )
      walletDoc = result?.value ?? (result?._id ? result : null)
      if (!walletDoc) throw new Error('credit wallet update conflict')
    }
    return { cycleDoc, walletDoc, fromMonthlyMilli: monthly, fromWalletLots, shortfallMilli: needed,
      scope: scope ?? { monthlyLimit: limit, monthlyAvailable: Math.max(0, limit - cycleDoc.used),
        resetId: cycleDoc.resetId, walletAmounts: nextLots.map(lot => [lot.lotId, lot.remainingMilli]) },
    }
  }

  async function refundUnusedLots(uid, debits, unused, instant, session) {
    const wallets = await getWallets()
    const wallet = await wallets.findOne({ _id: uid }, { session })
    if (!wallet) throw new Error('credit wallet not found')
    const lots = new Map(activeWalletLots(wallet, instant).map(lot => [lot.lotId, lot]))
    let restored = 0
    // Undo the last FIFO debits first: actual usage consumes earliest expiry.
    for (const debit of [...debits].reverse()) {
      const giveBack = Math.min(unused, debit.milli)
      if (!giveBack) break
      unused -= giveBack
      if (debit.expiresAt && debit.expiresAt <= instant) continue
      const { milli, ...original } = debit
      const lot = lots.get(debit.lotId) ?? { ...original, remainingMilli: 0 }
      lots.set(debit.lotId, { ...lot, remainingMilli: lot.remainingMilli + giveBack })
      restored += giveBack
    }
    if (restored) {
      const result = await wallets.findOneAndUpdate(
        { _id: uid, version: wallet.version },
        { $set: { lots: [...lots.values()], updatedAt: instant }, $inc: { version: 1 } },
        { returnDocument: 'after', session }
      )
      if (!(result?.value ?? result?._id)) throw new Error('credit wallet restore conflict')
    }
    return { unused, restored }
  }

  async function recordHold(userId, amount, meta, immediateDebit) {
    if (!(await isEnabled(userId))) {
      const err = new Error('AI features are disabled for this account')
      err.code = 'aiDisabled'
      err.status = 403
      throw err
    }
    const reservedMilli = toMilliCredits(amount)
    const ctx = await context(userId)
    const ledger = await getLedger()
    const id = crypto.randomUUID()
    const hold = () => inCreditTransaction(null, async session => {
      const category = USAGE_SOURCES.get(meta.source)
      const taken = await takeCredits(ctx, reservedMilli, session, { category, immediateDebit })
      if (!taken) throw new CreditExhaustedError()
      const { fromMonthlyMilli, fromWalletLots, cycleDoc, walletDoc } = taken
      const reservation = {
        id, cycleStart: ctx.start.toISOString(), ledgerId: ctx.id,
        resetId: cycleDoc.resetId, reservedMilli, fromMonthlyMilli, fromWalletLots,
      }
      await ledger.insertOne({
        _id: id, userId: ctx.uid,
        ...(immediateDebit ? { type: 'usage_settlement', actualMilli: reservedMilli, cycleLedgerId: ctx.id, settledAt: ctx.instant } : {
          type: 'usage_reservation', reservation, overageScope: taken.scope, phase: 'held',
          recoverAt: new Date(ctx.instant.getTime() + DISPATCH_GRACE_MS),
        }),
        amountMilli: -reservedMilli, bucket: fromWalletLots.length ? (fromMonthlyMilli ? 'mixed' : 'topup') : 'monthly',
        feature: meta.feature ?? 'ai', model: meta.model ?? null, createdAt: ctx.instant,
        source: category ? meta.source : null,
        ...(immediateDebit ? { monthlyMilli: fromMonthlyMilli, topUpMilli: reservedMilli - fromMonthlyMilli } : {}),
      }, { session })
      return { ...balance(ctx, cycleDoc, walletDoc), ledgerId: ctx.id, reservation }
    })
    try {
      return await hold()
    } catch (err) {
      if (err.code !== 'creditCycleMissing') throw err
      // Only the first hold of a cycle: nothing was written yet
      await ensureCycleDoc(await collection(), ctx)
      return hold()
    }
  }

  function reserveCredits(userId, amount = 1, meta = {}) {
    return recordHold(userId, amount, meta, false)
  }

  function debitCredits(userId, amount = 1, meta = {}) {
    return recordHold(userId, amount, meta, true)
  }

  async function refundCredits(userId, cycleStart, amount, ledgerId, resetId) {
    const uid = toUserIdString(userId)
    const milliCredits = toMilliCredits(amount, 'invalid credit refund')
    if (!USER_ID.test(uid)) throw new Error('invalid credit refund')
    const date = new Date(cycleStart)
    if (Number.isNaN(date.getTime()) || date.toISOString() !== cycleStart) {
      throw new Error('invalid credit cycle')
    }
    if (ledgerId !== `${uid}:${cycleStart}`)
      throw new Error('invalid credit reservation')
    await (
      await collection()
    ).updateOne(
      // A refund held before an admin reset must not reduce the new cycle.
      { _id: ledgerId, used: { $gte: milliCredits }, resetId: resetId ?? null },
      { $inc: { used: -milliCredits } }
    )
  }

  // Fence dispatch against a reaper releasing an unstarted hold. Never send
  // after an ambiguous write result or if recovery has already won.
  async function markReservationDispatched(userId, reservation) {
    const ledger = await getLedger()
    const dispatchedAt = now()
    const result = await ledger.updateOne(
      { _id: reservation.id, userId: toUserIdString(userId), type: 'usage_reservation', phase: 'held' },
      { $set: { phase: 'dispatched', dispatchedAt, recoverAt: new Date(dispatchedAt.getTime() + MS_PER_DAY) } },
      { writeConcern: { w: 'majority' } }
    )
    if (!result.matchedCount) throw new Error('credit reservation no longer dispatchable')
  }

  async function settleReservation(userId, reservation, actualAmount, meta = {}) {
    const uid = toUserIdString(userId)
    if (!USER_ID.test(uid) || typeof reservation?.id !== 'string') throw new Error('invalid credit reservation')
    const actualMilli = toNonNegativeMilliCredits(actualAmount, 'invalid credit settlement')
    const ledger = await getLedger()
    // Persist the first known outcome independently of the accounting commit.
    // A replay must use this amount, not a caller's allowance or new estimate.
    await ledger.updateOne(
      { _id: reservation.id, userId: uid, type: 'usage_reservation', outcome: null },
      { $set: { phase: 'ready', outcome: { actualMilli, usage: usageRecord(meta.usage) }, recoverAt: now() } },
      { writeConcern: { w: 'majority' } }
    )
    return finishSettlement(uid, reservation.id)
  }

  async function finishSettlement(uid, id, recover = false) {
    const ledger = await getLedger()
    const coll = await collection()
    const instant = now()
    return inCreditTransaction(null, async session => {
      const entry = await ledger.findOne({ _id: id }, { session })
      if (!entry || entry.userId !== uid) throw new Error('unknown credit reservation')
      if (entry.type === 'usage_settlement') return
      if (entry.type !== 'usage_reservation') throw new Error('invalid credit reservation')
      if (recover && (!entry.recoverAt || entry.recoverAt > instant)) return
      if (!entry.outcome && (!recover || !['held', 'dispatched'].includes(entry.phase))) {
        throw new Error('missing credit settlement outcome')
      }
      // Unknown post-dispatch usage is waived, not represented as measured zero.
      const reason = entry.outcome ? null : entry.phase === 'held' ? 'never_dispatched' : 'usage_unknown'
      const actualMilli = entry.outcome?.actualMilli ?? 0
      const held = entry.reservation
      const diff = held.reservedMilli - actualMilli
      let refunded = 0
      let extra = 0
      let monthlyMilli = Math.min(held.fromMonthlyMilli, actualMilli)
      const category = USAGE_SOURCES.get(entry.source)
      // Only model-backed searches invoke a model; ordinary search is a tool charge.
      const isModelCall = entry.dispatchedAt && (entry.feature !== 'web_search' || entry.model)
      const settledUsage = topUpMilli => category && {
        'featureUsage.pendingMonthlyMilli': -held.fromMonthlyMilli,
        'featureUsage.pendingTopUpMilli': -(held.reservedMilli - held.fromMonthlyMilli),
        ...usageIncrements(category, monthlyMilli, topUpMilli, isModelCall ? 1 : 0),
      }
      let usageSettled = !category
      if (diff > 0) {
        let unused = diff
        if (held.fromWalletLots.length) {
          const result = await refundUnusedLots(uid, held.fromWalletLots, unused, instant, session)
          unused = result.unused
          refunded = result.restored
        }
        if (unused > 0) {
          const write = await coll.updateOne(
            { _id: held.ledgerId, resetId: held.resetId, used: { $gte: unused } },
            { $inc: { used: -unused, ...settledUsage(actualMilli - monthlyMilli) } }, { session }
          )
          if (write.matchedCount) {
            refunded += unused
          } else {
            const cycle = await coll.findOne({ _id: held.ledgerId }, { session })
            if (!cycle) throw new Error('reserved credit cycle not found')
            // An administrator may already have reset the entire prior debit.
            if (cycle.resetId === held.resetId) throw new Error('monthly credit restore conflict')
          }
          usageSettled = true
        }
      } else if (diff < 0 && entry.overageScope && await isEnabled(uid)) {
        const taken = await takeCredits({ id: held.ledgerId, uid, instant }, -diff, session, { scope: entry.overageScope })
        extra = -diff - taken.shortfallMilli
        monthlyMilli += taken.fromMonthlyMilli
      }
      const absorbedMilli = Math.max(0, -diff - extra)
      // Unused expired lots cannot be restored, but aren't AI spend.
      const topUpMilli = actualMilli - absorbedMilli - monthlyMilli
      if (!usageSettled) {
        // Update the original cycle in the same transaction as the ledger fence.
        // A refill clears the counters; late settlements must not repopulate them.
        await coll.updateOne(
          { _id: held.ledgerId, resetId: held.resetId },
          { $inc: settledUsage(topUpMilli) },
          { session }
        )
      }
      const result = await ledger.updateOne(
        { _id: entry._id, type: 'usage_reservation' },
        { $set: {
          type: 'usage_settlement', actualMilli: reason === 'usage_unknown' ? null : actualMilli,
          amountMilli: -held.reservedMilli + refunded - extra, cycleLedgerId: held.ledgerId,
          refundedMilli: refunded, absorbedMilli, monthlyMilli, topUpMilli, settledAt: instant,
          ...(entry.outcome?.usage ? { usage: entry.outcome.usage } : {}),
          ...(reason ? { recoveryReason: reason } : {}),
        }, $unset: { reservation: '', outcome: '', recoverAt: '', overageScope: '', phase: '' } }, { session }
      )
      if (!result.matchedCount) throw new Error('credit settlement conflict')
    })
  }

  async function recoverReservations(onError) {
    const ledger = await getLedger()
    const entries = await ledger.find({ type: 'usage_reservation', recoverAt: { $lte: now() } },
      { projection: { userId: 1, recoverAt: 1 } }).sort({ recoverAt: 1 }).limit(RECOVERY_BATCH).toArray()
    for (const entry of entries) {
      try {
        await finishSettlement(toUserIdString(entry.userId), entry._id, true)
      } catch (err) {
        // One damaged hold must not starve the batch. Don't postpone an
        // outcome that was recorded after the sweep selected its candidates.
        await ledger.updateOne({ _id: entry._id, type: 'usage_reservation', recoverAt: entry.recoverAt },
          { $set: { recoverAt: new Date(now().getTime() + DISPATCH_GRACE_MS) } })
        onError(err, entry._id)
      }
    }
  }

  function assertMatchingCreditEntry(entry, expected) {
    for (const [key, value] of Object.entries(expected)) {
      if (entry[key] !== value) {
        throw new Error('credit idempotency key conflicts with an existing operation')
      }
    }
  }

  // A caller-owned session must already be in a transaction. Never swallow a
  // duplicate-key error inside it: Mongo has already aborted that transaction.
  async function inCreditTransaction(session, operation) {
    if (session) {
      if (!session.inTransaction()) throw new Error('credit session requires an active transaction')
      return operation(session)
    }
    // The isolated in-memory collections are only used by service unit tests.
    if (!walletCollection && !ledgerCollection) return operation(undefined)
    const owned = await startCreditSession()
    try {
      let result
      await owned.withTransaction(async () => { result = await operation(owned) },
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } })
      return result
    } finally {
      await owned.endSession()
    }
  }

  async function grantTopUpCredits(
    userId,
    amount,
    {
      source = 'admin_grant', expiryDays,
      idempotencyKey = null, actorId = null, note = '', session = null,
    } = {}
  ) {
    const milliCredits = toMilliCredits(amount, 'invalid credit grant')
    const ctx = await context(userId)
    const wallets = await getWallets()
    const ledger = await getLedger()
    const coll = await collection()
    const instant = ctx.instant
    const effectiveExpiryDays = expiryDays === undefined ? ctx.topUpExpiryDays : expiryDays
    const expiresAt = typeof effectiveExpiryDays === 'number' && effectiveExpiryDays > 0
      ? new Date(instant.getTime() + effectiveExpiryDays * MS_PER_DAY) : null
    const lotId = `lot_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
    const lot = { lotId, source, initialMilli: milliCredits,
      remainingMilli: milliCredits, createdAt: instant, expiresAt }
    const currentBalance = async tx => balance(ctx,
      await coll.findOne({ _id: ctx.id }, { session: tx }),
      await wallets.findOne({ _id: ctx.uid }, { session: tx }))
    const expected = { userId: ctx.uid, type: 'admin_grant',
      bucket: 'topup', amountMilli: milliCredits }
    try {
      return await inCreditTransaction(session, async tx => {
        const existing = idempotencyKey && await ledger.findOne({ idempotencyKey }, { session: tx })
        if (existing) {
          assertMatchingCreditEntry(existing, expected)
          return currentBalance(tx)
        }
        await ledger.insertOne({
          userId: ctx.uid, type: 'admin_grant',
          bucket: 'topup', amountMilli: milliCredits, lotId, actorId, note,
          ...(idempotencyKey ? { idempotencyKey } : {}), createdAt: instant,
        }, { session: tx })
        await ensureWalletDoc(wallets, ctx.uid, instant, tx)
        const res = await wallets.findOneAndUpdate(
          { _id: ctx.uid },
          { $push: { lots: lot }, $inc: { version: 1 }, $set: { updatedAt: instant } },
          { returnDocument: 'after', session: tx }
        )
        if (!(res?.value ?? (res?._id ? res : null))) throw new Error('credit wallet update failed')
        return currentBalance(tx)
      })
    } catch (err) {
      if (!session && idempotencyKey && err?.code === 11000) {
        const existing = await ledger.findOne({ idempotencyKey })
        if (existing) {
          assertMatchingCreditEntry(existing, expected)
          return getCredits(ctx.uid)
        }
      }
      throw err
    }
  }

  async function grantCredits(
    userId,
    amount,
    {
      bucket = 'cycle',
      expiryDays,
      actorId = null,
      note = '',
    } = {}
  ) {
    if (bucket === 'topup') {
      return grantTopUpCredits(userId, amount, {
        expiryDays,
        actorId,
        note,
      })
    }
    const milliCredits = toMilliCredits(amount, 'invalid credit grant')
    return changeCycleCredits(userId, { $inc: { bonus: milliCredits } }, {
      type: 'admin_grant', amountMilli: milliCredits, actorId, note,
    })
  }

  async function changeCycleCredits(userId, update, entry) {
    const ctx = await context(userId)
    const coll = await collection()
    await ensureCycleDoc(coll, ctx)
    return inCreditTransaction(null, async session => {
      // A refill restores spendable monthly credits, not the wallet or a new
      // bonus. Measure the change in this transaction (usage may exceed cap).
      const before = entry.type === 'admin_reset'
        ? await coll.findOne({ _id: ctx.id }, { session })
        : null
      const result = await coll.findOneAndUpdate({ _id: ctx.id }, update, {
        returnDocument: 'after', session,
      })
      const cycle = result?.value ?? (result?._id ? result : null)
      if (!cycle) throw new Error('credit cycle not found')
      await (await getLedger()).insertOne({
        ...entry,
        amountMilli: before ? Math.min(before.used, monthlyCapMilli(ctx.allowance, before.bonus)) : entry.amountMilli,
        userId: ctx.uid, bucket: 'cycle', createdAt: ctx.instant,
      }, { session })
      return balance(ctx, cycle, await (await getWallets()).findOne({ _id: ctx.uid }, { session }))
    })
  }

  async function deductCredits(
    userId, amount,
    { bucket = 'topup', actorId = null, note = '' } = {}
  ) {
    const milliCredits = toMilliCredits(amount, 'invalid credit deduction')
    const ctx = await context(userId)
    const ledger = await getLedger()
    const wallets = await getWallets()
    const coll = await collection()
    return inCreditTransaction(null, async tx => {
      if (bucket === 'topup') {
        const walletDoc = await wallets.findOne({ _id: ctx.uid }, { session: tx })
        if (!walletDoc) throw new CreditShortfallError(0)
        const { lots, version } = walletDoc
        let remainingToCut = milliCredits
        const cuts = new Map()
        for (const lot of activeWalletLots(walletDoc, ctx.instant)) {
          if (remainingToCut <= 0) break
          const take = Math.min(lot.remainingMilli, remainingToCut)
          cuts.set(lot.lotId, take)
          remainingToCut -= take
        }
        if (remainingToCut > 0) throw new CreditShortfallError(milliCredits - remainingToCut)
        const nextLots = lots.map(lot => {
          const cut = cuts.get(lot.lotId) ?? 0
          return cut > 0 ? { ...lot, remainingMilli: lot.remainingMilli - cut } : lot
        }).filter(lot => lot.remainingMilli > 0)
        const res = await wallets.findOneAndUpdate(
          { _id: ctx.uid, version },
          { $set: { lots: nextLots, version: version + 1, updatedAt: ctx.instant } },
          { returnDocument: 'after', session: tx }
        )
        if (!(res?.value ?? (res?._id ? res : null))) throw new Error('credit wallet update conflict')
      } else {
        await ensureCycleDoc(coll, ctx, tx)
        await coll.findOneAndUpdate({ _id: ctx.id }, { $inc: { used: milliCredits } },
          { returnDocument: 'after', session: tx })
      }
      await ledger.insertOne({
        userId: ctx.uid, type: 'admin_deduct', bucket,
        amountMilli: -milliCredits, requestedMilli: milliCredits, actorId, note, createdAt: ctx.instant,
      }, { session: tx })
      return balance(ctx,
        await coll.findOne({ _id: ctx.id }, { session: tx }),
        await wallets.findOne({ _id: ctx.uid }, { session: tx }))
    })
  }

  async function resetCredits(userId, { actorId = null, note = '' } = {}) {
    return changeCycleCredits(userId, { $set: { used: 0, featureUsage: {}, resetId: crypto.randomUUID() } }, {
      type: 'admin_reset', amountMilli: 0, actorId, note,
    })
  }

  /** The monthly credits of one user in place of the site default; null goes back to it. */
  async function setMonthlyAllowance(userId, allowance) {
    const value = allowance === null ? null : normalizeAllowance(allowance)
    // Creates the state document of a user who has none yet
    const { uid } = await context(userId)
    await (await collection()).updateOne(
      { _id: `${uid}:current` },
      value === null ? { $unset: { allowance: '' } } : { $set: { allowance: value } }
    )
    return getCredits(uid)
  }

  async function getCreditHistory(userId, { limit = 50 } = {}) {
    const uid = toUserIdString(userId)
    if (!USER_ID.test(uid)) throw new Error('invalid user id')
    const capped = Math.min(Math.max(1, Number(limit) || 50), 200)
    const instant = now()
    const [walletDoc, entries] = await Promise.all([
      (await getWallets()).findOne({ _id: uid }),
      (await getLedger())
        .find({ userId: uid })
        .sort({ createdAt: -1 })
        .limit(capped)
        .toArray(),
    ])
    const lots = activeWalletLots(walletDoc, instant).map((lot) => ({
      lotId: lot.lotId,
      source: lot.source,
      initial: fromMilli(lot.initialMilli),
      remaining: fromMilli(lot.remainingMilli),
      createdAt: lot.createdAt.toISOString(),
      expiresAt: lot.expiresAt?.toISOString() ?? null,
    }))
    return {
      lots,
      entries: entries.map((e) => ({
        id: String(e._id),
        type: e.type,
        bucket: e.bucket,
        amount: fromMilli(e.amountMilli),
        feature: e.feature ?? null,
        source: e.source ?? null,
        model: e.model ?? null,
        note: e.note ?? '',
        createdAt: e.createdAt.toISOString(),
      })),
    }
  }

  return {
    getCredits,
    getCreditsForUsers,
    reserveCredits,
    markReservationDispatched,
    recoverReservations,
    settleReservation,
    debitCredits,
    refundCredits,
    grantTopUpCredits,
    grantCredits,
    deductCredits,
    resetCredits,
    setMonthlyAllowance,
    getCreditHistory,
  }
}

/** Without a confirmed primary email there are no monthly credits of the site. */
export function primaryEmailUnconfirmed(user) {
  const email = user?.email?.toLowerCase()
  const primary = email && user.emails?.find(e => e.email?.toLowerCase() === email)
  return !primary?.confirmedAt
}

const service = createCreditService({
  collection: () => getCollectionInternal('aiAssistCredits'),
  walletCollection: () => getCollectionInternal('aiAssistCreditWallets'),
  ledgerCollection: () => getCollectionInternal('aiAssistCreditLedger'),
  getSignupDate: async (uid) =>
    (await User.findById(uid, { signUpDate: 1 }).lean().exec())?.signUpDate,
  isEmailUnconfirmed: async (uid) => {
    if (!Features.hasFeature('signup-email-confirmation')) return false
    const user = await User.findById(uid, { email: 1, emails: 1 }).lean().exec()
    return primaryEmailUnconfirmed(user)
  },
  getUnconfirmedUsers: async (uids) => {
    if (!Features.hasFeature('signup-email-confirmation')) return new Set()
    const users = await User.find({ _id: { $in: uids } }, { email: 1, emails: 1 }).lean().exec()
    const confirmed = new Set(
      users.filter(user => !primaryEmailUnconfirmed(user)).map(user => String(user._id))
    )
    return new Set(uids.filter(uid => !confirmed.has(uid)))
  },
  getCreditsConfig: () => creditsConfigStore.getCreditsConfig(),
})
export const {
  getCredits,
  getCreditsForUsers,
  reserveCredits,
  markReservationDispatched,
  recoverReservations,
  settleReservation,
  debitCredits,
  refundCredits,
  grantTopUpCredits,
  grantCredits,
  deductCredits,
  resetCredits,
  setMonthlyAllowance,
  getCreditHistory,
} = service
