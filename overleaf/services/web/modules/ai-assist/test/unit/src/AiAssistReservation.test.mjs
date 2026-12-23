import { describe, it, expect } from 'vitest'
import assert from 'node:assert/strict'
import { increment } from './helpers/credit-increment.mjs'
import { createCreditService } from '../../../app/src/AiAssistCredits.mjs'

const uid = '0123456789abcdef01234567'

function cycleCollection() {
  const docs = new Map()
  return {
    async findOne({ _id }) {
      const doc = docs.get(_id)
      return doc ? { ...doc } : null
    },
    find(query) {
      return { sort() { return { async toArray() {
        return [...docs.values()]
          .filter(doc => doc.userId === query.userId && doc.cycleStart && doc.cycleStart <= query.cycleStart.$lte)
          .sort((a, b) => b.cycleStart - a.cycleStart)
          .map(doc => ({ ...doc }))
      } } } }
    },
    async updateOne(query, update) {
      let doc = docs.get(query._id)
      if (!doc && update.$setOnInsert) {
        doc = { _id: query._id, ...update.$setOnInsert }
        docs.set(query._id, doc)
        return { matchedCount: 0 }
      }
      if (!doc || (query.used?.$gte != null && doc.used < query.used.$gte)) return { matchedCount: 0 }
      if ('resetId' in query && query.resetId !== (doc.resetId ?? null)) return { matchedCount: 0 }
      increment(doc, update.$inc)
      Object.assign(doc, update.$set ?? {})
      return { matchedCount: 1 }
    },
    async findOneAndUpdate(query, update) {
      const doc = docs.get(query._id)
      if (!doc || (query.used?.$lte != null && doc.used > query.used.$lte)) return { value: null }
      increment(doc, update.$inc)
      Object.assign(doc, update.$set ?? {})
      return { value: { ...doc } }
    },
  }
}

function service({ allowance = 10, clock = () => new Date('2026-03-15T00:00:00Z'), cycles = cycleCollection() } = {}) {
  return createCreditService({
    collection: async () => cycles,
    getSignupDate: async () => new Date('2024-01-10T00:00:00Z'),
    getCreditsConfig: async () => ({ monthlyAllowance: allowance, topUpExpiryDays: 365 }),
    isEnabled: async () => true,
    now: clock,
  })
}

describe('AI credit reservation settlement', () => {
  it('settles a monthly refund only once, even with unrelated usage', async () => {
    const credits = service()
    const held = await credits.reserveCredits(uid, 4)
    await credits.reserveCredits(uid, 4)
    await credits.settleReservation(uid, held.reservation, 2)
    await credits.settleReservation(uid, held.reservation, 2)
    expect((await credits.getCredits(uid)).used).toBe(6)
  })

  it('charges an overage only once when settlement is retried', async () => {
    const credits = service()
    const held = await credits.reserveCredits(uid, 2)
    await credits.settleReservation(uid, held.reservation, 4)
    await credits.settleReservation(uid, held.reservation, 4)
    expect((await credits.getCredits(uid)).used).toBe(4)
  })

  it('collects available monthly and wallet credits for an unaffordable overage', async () => {
    const credits = service({ allowance: 3 })
    await credits.grantCredits(uid, 2, { bucket: 'topup' })
    const held = await credits.reserveCredits(uid, 1)
    await credits.settleReservation(uid, held.reservation, 7)
    await credits.settleReservation(uid, held.reservation, 7)
    expect(await credits.getCredits(uid)).toMatchObject({ used: 3, topUpRemaining: 0 })
    const history = await credits.getCreditHistory(uid)
    expect(history.entries.find(entry => entry.id === held.reservation.id).amount).toBe(-5)
  })

  it('charges only the old cycle and pre-existing lots even after renewal and a new purchase', async () => {
    let instant = new Date('2026-04-09T23:59:59Z')
    const credits = service({ allowance: 3, clock: () => instant })
    await credits.grantCredits(uid, 2, { bucket: 'topup' })
    const { reservation } = await credits.reserveCredits(uid, 2)
    instant = new Date('2026-04-10T00:00:00Z')
    await credits.grantCredits(uid, 10, { bucket: 'topup' })
    await credits.settleReservation(uid, reservation, 9)
    expect(await credits.getCredits(uid)).toMatchObject({ used: 0, monthlyRemaining: 3, topUpRemaining: 10 })
    const { entries } = await credits.getCreditHistory(uid)
    expect(entries.find(e => e.id === reservation.id).amount).toBe(-5)
  })

  it('does not bill a later cycle grant or reset for earlier work', async () => {
    const credits = service({ allowance: 2 })
    const first = await credits.reserveCredits(uid, 1)
    await credits.grantCredits(uid, 10)
    await credits.settleReservation(uid, first.reservation, 6)
    expect((await credits.getCredits(uid)).used).toBe(2)
    const second = await credits.reserveCredits(uid, 1)
    await credits.resetCredits(uid)
    await credits.settleReservation(uid, second.reservation, 6)
    expect((await credits.getCredits(uid)).used).toBe(0)
  })

  it('recovers pre-dispatch holds without racing live dispatch or guessing unknown usage', async () => {
    let instant = new Date('2026-03-15T00:00Z')
    const credits = service({ clock: () => instant })
    const a = await credits.reserveCredits(uid, 2)
    const b = await credits.reserveCredits(uid, 3)
    await credits.markReservationDispatched(uid, b.reservation)
    await credits.debitCredits(uid, 1) // final debit, never a recoverable hold
    const sweep = () => credits.recoverReservations(err => { throw err })
    instant = new Date('2026-03-15T00:06Z')
    await sweep()
    expect((await credits.getCredits(uid)).used).toBe(4)
    await assert.rejects(credits.markReservationDispatched(uid, a.reservation), /no longer dispatchable/)
    instant = new Date('2026-03-16T00:01Z')
    await sweep()
    await sweep()
    await credits.settleReservation(uid, b.reservation, 5) // cannot resurrect a waived charge
    expect((await credits.getCredits(uid)).used).toBe(1)
  })

  it('replays the saved outcome after a failed accounting write without a caller retry', async () => {
    const cycles = cycleCollection()
    const credits = service({ cycles })
    const { reservation } = await credits.reserveCredits(uid, 4)
    const updateOne = cycles.updateOne
    cycles.updateOne = () => { throw new Error('accounting offline') }
    await assert.rejects(credits.settleReservation(uid, reservation, 1.5), /accounting offline/)
    cycles.updateOne = updateOne
    await credits.recoverReservations(err => { throw err })
    await credits.settleReservation(uid, reservation, 9)
    expect((await credits.getCredits(uid)).used).toBe(1.5)
  })

  it('keeps unaffordable mixed reservations all-or-nothing', async () => {
    const credits = service({ allowance: 2 })
    await credits.grantCredits(uid, 1, { bucket: 'topup' })
    await assert.rejects(credits.reserveCredits(uid, 4), { code: 'aiCreditsExhausted' })
    expect(await credits.getCredits(uid)).toMatchObject({ used: 0, topUpRemaining: 1 })
  })

  it('restores both reservations when they exhaust the same purchased lot', async () => {
    const credits = service({ allowance: 0 })
    await credits.grantCredits(uid, 10, { bucket: 'topup' })
    const first = await credits.reserveCredits(uid, 4)
    const second = await credits.reserveCredits(uid, 6)
    await credits.settleReservation(uid, first.reservation, 0)
    await credits.settleReservation(uid, second.reservation, 0)
    expect((await credits.getCredits(uid)).topUpRemaining).toBe(10)
  })

  it('preserves the later expiry when settling a partially used reservation', async () => {
    let instant = new Date('2026-03-15T00:00:00Z')
    const credits = service({ allowance: 0, clock: () => instant })
    await credits.grantCredits(uid, 5, { bucket: 'topup', expiryDays: 1 })
    await credits.grantCredits(uid, 5, { bucket: 'topup', expiryDays: 30 })
    const held = await credits.reserveCredits(uid, 10)
    instant = new Date('2026-03-17T00:00:00Z')
    await credits.settleReservation(uid, held.reservation, 5)
    expect((await credits.getCredits(uid)).topUpRemaining).toBe(5)
  })
})

describe('usage by feature', () => {
  it('does not report administrative adjustments as feature usage', async () => {
    const credits = service()
    const before = await credits.getCredits(uid)
    await credits.deductCredits(uid, 2, { bucket: 'cycle' })
    const after = await credits.getCredits(uid)
    expect(after.remaining).toBe(before.remaining - 2)
    expect(after.featureUsage).toEqual(before.featureUsage)
  })

  it('separates pending holds, refunds, tool charges and model calls, even on replay', async () => {
    const credits = service({ allowance: 3 })
    await credits.grantTopUpCredits(uid, 10)
    const { reservation } = await credits.reserveCredits(uid, 5, { feature: 'chat', source: 'suggest-fix' })
    expect((await credits.getCredits(uid)).featureUsage).toMatchObject({
      pending: 5, features: { 'suggest-fix': { credits: 0, requests: 0 } },
    })
    await credits.markReservationDispatched(uid, reservation)
    await credits.settleReservation(uid, reservation, 3.125)
    await credits.settleReservation(uid, reservation, 5)
    await credits.debitCredits(uid, 0.1, { feature: 'web_search_cache', source: 'suggest-fix' })
    const search = await credits.reserveCredits(uid, 1, { feature: 'web_search', source: 'chat' })
    await credits.markReservationDispatched(uid, search.reservation)
    await credits.settleReservation(uid, search.reservation, 1)
    const compact = await credits.reserveCredits(uid, 1, { feature: 'compaction', source: 'chat' })
    await credits.markReservationDispatched(uid, compact.reservation)
    await credits.settleReservation(uid, compact.reservation, 0.5)
    const balance = await credits.getCredits(uid)
    expect(balance).toMatchObject({ used: 3, topUpRemaining: 8.275, featureUsage: {
      pending: 0, features: {
        'suggest-fix': { credits: 3.225, requests: 1 }, chat: { credits: 1.5, requests: 1 },
      },
    } })
    const { entries } = await credits.getCreditHistory(uid)
    expect(entries.find(e => e.id === reservation.id)).toMatchObject({
      source: 'suggest-fix', feature: 'chat', amount: -3.125,
    })
  })

  it('combines equation and table requests and counts only collectible overages', async () => {
    const credits = service({ allowance: 3 })
    await credits.grantTopUpCredits(uid, 2)
    for (const source of ['equation', 'table']) {
      const { reservation } = await credits.reserveCredits(uid, 1, { feature: 'editor', source })
      await credits.markReservationDispatched(uid, reservation)
      await credits.settleReservation(uid, reservation, source === 'equation' ? 0.75 : 9)
    }
    const { featureUsage } = await credits.getCredits(uid)
    expect(featureUsage.features.generators).toEqual({ credits: 5, requests: 2 })
    expect(Object.keys(featureUsage.features)).toHaveLength(7)
  })

  it('keeps earlier usage separate and never assigns it to an editor feature', async () => {
    const credits = service()
    await credits.debitCredits(uid, 1, { feature: 'editor' })
    for (const source of ['completion', 'language', 'writing', 'texgpt']) {
      const { reservation } = await credits.reserveCredits(uid, 1, { feature: 'editor', source })
      await credits.markReservationDispatched(uid, reservation)
      await credits.settleReservation(uid, reservation, 0.001)
    }
    const { featureUsage } = await credits.getCredits(uid)
    expect(featureUsage).not.toHaveProperty('unattributed')
    expect(Object.values(featureUsage.features).reduce((sum, row) => sum + row.credits, 0)).toBe(0.004)
    expect(featureUsage.features.writing).toEqual({ credits: 0.001, requests: 1 })
    expect(featureUsage.features.texgpt).toEqual({ credits: 0.001, requests: 1 })
    expect(featureUsage.features.language).toEqual({ credits: 0.001, requests: 1 })
    expect(featureUsage.features.completion).toEqual({ credits: 0.001, requests: 1 })
  })

  it('does not leak late settlements into a reset or renewed balance', async () => {
    let instant = new Date('2026-04-09T23:59:59Z')
    const credits = service({ clock: () => instant })
    const source = { feature: 'chat', source: 'chat' }
    const first = await credits.reserveCredits(uid, 3, source)
    await credits.resetCredits(uid)
    const next = await credits.reserveCredits(uid, 1, source)
    await credits.settleReservation(uid, first.reservation, 2)
    expect((await credits.getCredits(uid)).featureUsage).toMatchObject({
      pending: 1, features: { chat: { credits: 0, requests: 0 } },
    })
    instant = new Date('2026-04-10T00:00:00Z')
    await credits.settleReservation(uid, next.reservation, 1)
    expect((await credits.getCredits(uid)).featureUsage).toMatchObject({
      pending: 0, features: { chat: { credits: 0, requests: 0 } },
    })
  })

  it('releases abandoned holds without assigning spend or inventing a call', async () => {
    let instant = new Date('2026-03-15T00:00Z')
    const credits = service({ clock: () => instant })
    await credits.reserveCredits(uid, 2, { source: 'texgpt', feature: 'editor' })
    instant = new Date('2026-03-15T00:06Z')
    await credits.recoverReservations(err => { throw err })
    expect((await credits.getCredits(uid)).featureUsage).toMatchObject({
      pending: 0, features: { texgpt: { credits: 0, requests: 0 } },
    })
  })

  it('creates the cycle only for its first hold', async () => {
    const cycles = cycleCollection()
    const credits = service({ cycles })
    let upserts = 0
    const updateOne = cycles.updateOne
    cycles.updateOne = (query, update, options) => {
      if (options?.upsert && !query._id.endsWith(':current')) upserts++
      return updateOne(query, update, options)
    }
    await credits.reserveCredits(uid, 1)
    await credits.reserveCredits(uid, 1)
    expect(upserts).toBe(1)
    expect((await credits.getCredits(uid)).used).toBe(2)
  })

  it('reports a cycle that is gone, or holds less than the refund', async () => {
    const cycles = cycleCollection()
    const credits = service({ cycles })
    const { reservation, ledgerId } = await credits.reserveCredits(uid, 4, { source: 'chat' })
    await cycles.updateOne({ _id: ledgerId }, { $set: { used: 1000 } })
    await assert.rejects(credits.settleReservation(uid, reservation, 1), /monthly credit restore conflict/)
    const findOne = cycles.findOne
    cycles.findOne = async () => null
    await assert.rejects(credits.settleReservation(uid, reservation, 1), /reserved credit cycle not found/)
    cycles.findOne = findOne
    expect((await credits.getCredits(uid)).used).toBe(1)
  })
})
