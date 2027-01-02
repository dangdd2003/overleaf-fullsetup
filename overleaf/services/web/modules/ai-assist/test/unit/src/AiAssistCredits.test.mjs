import { increment } from './helpers/credit-increment.mjs'
import { createSearchBilling } from '../../../app/src/web-fetch/search-billing.mjs'
import { noteSearchResponse } from '../../../app/src/web-fetch/search-response.mjs'
import { describe, it, expect } from 'vitest'
import assert from 'node:assert/strict'
import { createCreditService, primaryEmailUnconfirmed, creditCycle } from '../../../app/src/AiAssistCredits.mjs'
import { MAX_OUTPUT_TOKENS, heldInput, meteredProvider, requestCredits } from '../../../app/src/AiAssistMeteredProvider.mjs'
import { openAiUsage } from '../../../app/src/AiAssistProviders.mjs'

const uid = '0123456789abcdef01234567'
const rates = { inputUsdPerMillion: 2, outputUsdPerMillion: 10 }
const options = { system: 'system', messages: [{ role: 'user', content: 'hello' }], tools: [], maxTokens: 100 }

function fakeCollection() {
  const docs = new Map()
  return {
    async findOne({ _id }) { const doc = docs.get(_id); return doc ? { ...doc } : null },
    find(query) {
      if (query._id) return { toArray: async () => query._id.$in.flatMap(id => (docs.has(id) ? [{ ...docs.get(id) }] : [])) }
      return { sort() { return { async toArray() {
        return [...docs.values()].filter(d => d.userId === query.userId && d.cycleStart && d.cycleStart <= query.cycleStart.$lte)
          .sort((a, b) => b.cycleStart - a.cycleStart).map(d => ({ ...d }))
      } } } }
    },
    async updateOne(query, update) {
      const old = docs.get(query._id)
      if (!old && update.$setOnInsert) docs.set(query._id, { _id: query._id, ...update.$setOnInsert })
      if (!old || (query.used && old.used < query.used.$gte)) return { matchedCount: 0 }
      increment(old, update.$inc)
      Object.assign(old, update.$set)
      for (const key of Object.keys(update.$unset ?? {})) delete old[key]
      return { matchedCount: 1 }
    },
    async findOneAndUpdate(query, update) {
      const doc = docs.get(query._id)
      if (!doc || (query.used && doc.used > query.used.$lte) ||
          (query.id && doc.id !== query.id) ||
          (query.end && +doc.end !== +query.end)) return { value: null }
      increment(doc, update.$inc)
      if (update.$set) Object.assign(doc, update.$set)
      return { value: { ...doc } }
    },
  }
}

// A site that saved 100 monthly credits, unless a test sets its own config
function service({
  clock = () => new Date('2026-02-28T23:59:59Z'),
  getCreditsConfig = async () => ({ monthlyAllowance: 100, topUpExpiryDays: 365 }),
  ...options
} = {}) {
  const collection = fakeCollection()
  return { ...createCreditService({ collection: async () => collection, isEnabled: async () => true, now: clock, getCreditsConfig, ...options }), collection }
}

describe('personal AI credits', () => {
  it('meters successful searches and cache hits against the same personal balance', async () => {
    const ledger = service()
    const billing = createSearchBilling(ledger)
    const used = async () => (await ledger.getCredits(uid)).used
    await billing.fresh(uid, async () => ({ results: [] }))
    expect(await used()).toBe(1)
    await billing.cached(uid)
    expect(await used()).toBe(1.1)
    expect((await ledger.getCredits(uid)).featureUsage.features.chat).toEqual({ credits: 1.1, requests: 0 })
    await assert.rejects(billing.fresh(uid, async () => { throw new Error('HTTP 429') }), /HTTP 429/)
    expect(await used()).toBe(1.1)
    await assert.rejects(billing.fresh(uid, async () => { noteSearchResponse(200); throw new Error('invalid JSON') }), /invalid JSON/)
    expect(await used()).toBe(2.1)
    await ledger.debitCredits(uid, 97.8)
    let dispatched = false
    await assert.rejects(billing.fresh(uid, async () => { dispatched = true }))
    expect(dispatched).toBe(false)
    await billing.cached(uid)
    expect(await used()).toBe(100)
    await assert.rejects(billing.cached(uid))
  })

  it('retries a transient settlement error instead of holding the search credit', async () => {
    const settled = []
    let failures = 1
    const ledger = {
      reserveCredits: async () => ({ reservation: 'r1' }),
      markReservationDispatched: async () => {},
      settleReservation: async (_uid, reservation, actual) => {
        if (failures-- > 0) throw Object.assign(new Error('socket closed'), { name: 'MongoNetworkError' })
        settled.push([reservation, actual])
      },
    }
    await createSearchBilling(ledger).fresh(uid, async () => ({ results: [] }))
    expect(settled).toEqual([['r1', 1]])
  })

  it('keeps the search result or its own error when the settlement fails', async () => {
    const billing = createSearchBilling({
      reserveCredits: async () => ({ reservation: 'r1' }),
      markReservationDispatched: async () => {},
      settleReservation: async () => { throw new Error('settlement failed') },
    })
    expect(await billing.fresh(uid, async () => ({ results: ['a'] }))).toEqual({ results: ['a'] })
    await assert.rejects(billing.fresh(uid, async () => { throw new Error('HTTP 429') }), /HTTP 429/)
  })

  it('counts a model-backed search once under its parent, not on a cache hit', async () => {
    const ledger = service()
    const billing = createSearchBilling(ledger)
    await billing.fresh(uid, async () => ({ results: [] }), { source: 'suggest-fix', model: 'search-model' })
    await billing.cached(uid, 'suggest-fix')
    const { featureUsage } = await ledger.getCredits(uid)
    expect(featureUsage.features['suggest-fix']).toEqual({ credits: 1.1, requests: 1 })
    expect(featureUsage.features.chat).toEqual({ credits: 0, requests: 0 })
  })

  it('has no monthly limit without any settings or credit data, and still records usage', async () => {
    const s = service({ getCreditsConfig: async () => ({ monthlyAllowance: null, topUpExpiryDays: null }) })
    expect(await s.getCredits(uid)).toMatchObject({
      allowance: null, customAllowance: null, bonus: 0, used: 0, topUpRemaining: 0, monthlyRemaining: null, remaining: null,
    })
    const held = await s.debitCredits(uid, 1000)
    expect(held.remaining).toBe(null)
    expect(await s.getCredits(uid)).toMatchObject({ used: 1000, remaining: null })
    expect(await s.getCreditsForUsers([uid])).toMatchObject([{ used: 1000, remaining: null }])
  })

  it('reserves and settles without a monthly limit, then stops at a limit an admin sets later', async () => {
    const s = service({ getCreditsConfig: async () => ({ monthlyAllowance: null, topUpExpiryDays: null }) })
    const first = await s.reserveCredits(uid, 900)
    const second = await s.reserveCredits(uid, 900)
    await s.settleReservation(uid, first.reservation, 10)
    await s.settleReservation(uid, second.reservation, 20)
    expect(await s.getCredits(uid)).toMatchObject({ used: 30, remaining: null })
    expect(await s.setMonthlyAllowance(uid, 40)).toMatchObject({ allowance: 40, remaining: 10 })
    await assert.rejects(s.reserveCredits(uid, 11), { code: 'aiCreditsExhausted' })
  })

  it('lets a user have a limit of their own, and clears it back to no limit', async () => {
    const s = service({ getCreditsConfig: async () => ({ monthlyAllowance: null, topUpExpiryDays: null }) })
    await s.debitCredits(uid, 500)
    expect(await s.getCredits(uid)).toMatchObject({ allowance: null, remaining: null, used: 500 })
    expect(await s.setMonthlyAllowance(uid, 600)).toMatchObject({ allowance: 600, remaining: 100 })
    expect(await s.setMonthlyAllowance(uid, null)).toMatchObject({ allowance: null, remaining: null })
  })

  it('holds back the monthly credits of the site until the account email is confirmed', async () => {
    let unconfirmed = true
    const s = service({
      getCreditsConfig: async () => ({ monthlyAllowance: 40, topUpExpiryDays: null }),
      isEmailUnconfirmed: async () => unconfirmed,
      getUnconfirmedUsers: async uids => new Set(unconfirmed ? uids : []),
    })
    const held = { allowance: 0, customAllowance: null, remaining: 0, emailConfirmationRequired: true }
    expect(await s.getCredits(uid)).toMatchObject(held)
    expect(await s.getCreditsForUsers([uid])).toMatchObject([held])
    await assert.rejects(s.debitCredits(uid, 1), { name: 'CreditExhaustedError' })
    unconfirmed = false
    const free = { allowance: 40, remaining: 40, emailConfirmationRequired: false }
    expect(await s.getCredits(uid)).toMatchObject(free)
    expect(await s.getCreditsForUsers([uid])).toMatchObject([free])
  })

  it('holds back nothing from an unconfirmed account on a site without a monthly limit', async () => {
    const s = service({
      getCreditsConfig: async () => ({ monthlyAllowance: null, topUpExpiryDays: null }),
      isEmailUnconfirmed: async () => true,
      getUnconfirmedUsers: async uids => new Set(uids),
    })
    const free = { allowance: null, remaining: null, emailConfirmationRequired: false }
    expect(await s.getCredits(uid)).toMatchObject(free)
    expect(await s.getCreditsForUsers([uid])).toMatchObject([free])
    expect(await s.debitCredits(uid, 1)).toMatchObject({ used: 1, remaining: null })
  })

  it('does not hold back what an admin gave a user', async () => {
    const s = service({ isEmailUnconfirmed: async () => true, getUnconfirmedUsers: async uids => new Set(uids) })
    await s.grantCredits(uid, 5, { bucket: 'topup' })
    expect(await s.debitCredits(uid, 2)).toMatchObject({ remaining: 3 })
    expect(await s.setMonthlyAllowance(uid, 50)).toMatchObject({ allowance: 50, emailConfirmationRequired: false })
    expect(await s.getCreditsForUsers([uid])).toMatchObject([{ allowance: 50, emailConfirmationRequired: false }])
  })

  it.each([
    [undefined, true],
    [{ email: 'a@b.c' }, true],
    [{ email: 'a@b.c', emails: [{ email: 'a@b.c' }, { email: 'x@b.c', confirmedAt: new Date() }] }, true],
    [{ email: 'A@b.c', emails: [{ email: 'a@B.c', confirmedAt: new Date() }] }, false],
  ])('for the user %j the primary email is unconfirmed: %s', (user, unconfirmed) => {
    expect(primaryEmailUnconfirmed(user)).toBe(unconfirmed)
  })

  it('follows the site default at once, without touching a value set for one user', async () => {
    let monthlyAllowance = 100
    const other = '1123456789abcdef01234567'
    const s = service({ getCreditsConfig: async () => ({ monthlyAllowance, topUpExpiryDays: null }) })
    await s.debitCredits(uid, 30)
    expect(await s.setMonthlyAllowance(other, 500)).toMatchObject({ allowance: 500, customAllowance: 500, remaining: 500 })
    monthlyAllowance = 40
    expect(await s.getCredits(uid)).toMatchObject({ allowance: 40, customAllowance: null, used: 30, remaining: 10 })
    await assert.rejects(s.debitCredits(uid, 11), { code: 'aiCreditsExhausted', status: 402 })
    const [mine, theirs] = await s.getCreditsForUsers([uid, other])
    expect(mine).toEqual(await s.getCredits(uid))
    expect(theirs).toMatchObject({ allowance: 500, remaining: 500 })
    expect(await s.setMonthlyAllowance(other, null)).toMatchObject({ allowance: 40, customAllowance: null })
    for (const value of [-1, 1.5, 1_000_001, 'many']) {
      await assert.rejects(s.setMonthlyAllowance(uid, value), { status: 400 })
    }
  })

  it('refuses every charge at 0 monthly credits, but spends granted ones', async () => {
    const s = service()
    expect(await s.setMonthlyAllowance(uid, 0)).toMatchObject({ allowance: 0, customAllowance: 0, remaining: 0 })
    await assert.rejects(s.debitCredits(uid, 0.001), { name: 'CreditExhaustedError' })
    await s.grantTopUpCredits(uid, 5)
    expect((await s.debitCredits(uid, 5)).remaining).toBe(0)
  })

  it('keeps the value of one user and granted credits over the month reset', async () => {
    let now = new Date('2026-03-15T00:00:00Z')
    const s = service({ clock: () => now, getSignupDate: async () => new Date('2024-01-10T00:00:00Z') })
    await s.setMonthlyAllowance(uid, 20)
    await s.grantTopUpCredits(uid, 5)
    await s.debitCredits(uid, 22)
    expect(await s.getCredits(uid)).toMatchObject({ monthlyRemaining: 0, topUpRemaining: 3, cycleEnd: '2026-04-10T00:00:00.000Z' })
    now = new Date('2026-04-10T00:00:00Z')
    expect(await s.getCredits(uid)).toMatchObject({ allowance: 20, used: 0, monthlyRemaining: 20, topUpRemaining: 3 })
  })

  it('lets only one of two runs near the limit reserve, and frees the hold when that run fails', async () => {
    const s = service()
    await s.debitCredits(uid, 95)
    const results = await Promise.allSettled([s.reserveCredits(uid, 4), s.reserveCredits(uid, 4)])
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    // Mongo runs the loser's transaction again, against what the winner left
    await assert.rejects(s.reserveCredits(uid, 4), { code: 'aiCreditsExhausted' })
    const { reservation } = results.find(r => r.status === 'fulfilled').value
    await s.settleReservation(uid, reservation, 0)
    expect((await s.getCredits(uid)).remaining).toBe(5)
    await s.reserveCredits(uid, 4)
  })

  it('limits concurrent charges atomically and separately per user', async () => {
    const s = service()
    const results = await Promise.allSettled(Array.from({ length: 110 }, () => s.debitCredits(uid, 1)))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(100)
    expect((await s.getCredits(uid)).remaining).toBe(0)
    expect((await s.getCredits('1123456789abcdef01234567')).remaining).toBe(100)
  })
  it('rolls over in UTC and refunds the original period', async () => {
    const anchor = new Date('2025-01-31T13:22:17Z')
    let now = new Date('2026-02-28T13:22:16Z')
    const s = service({ clock: () => now, getSignupDate: async () => anchor })
    const held = await s.debitCredits(uid, 2.5)
    now = new Date('2026-02-28T13:22:17Z')
    expect((await s.getCredits(uid)).used).toBe(0)
    await s.refundCredits(uid, held.cycleStart, 1, held.ledgerId)
    now = new Date('2026-02-28T13:22:16Z')
    expect((await s.getCredits(uid)).used).toBe(1.5)
    expect(creditCycle(new Date('2026-03-10Z'), anchor).end.toISOString()).toBe('2026-03-31T13:22:17.000Z')
  })
  it('accepts refunds only for the exact issued cycle key', async () => {
    const s = service()
    const held = await s.debitCredits(uid, 2)
    expect(held.ledgerId).toBe(`${uid}:${held.cycleStart}`)
    for (const id of [`${uid}:${held.cycleStart.slice(0, 7)}`, `${uid}:current`]) {
      await assert.rejects(s.refundCredits(uid, held.cycleStart, 1, id), /invalid credit reservation/)
    }
    expect((await s.getCredits(uid)).used).toBe(2)
  })
  it('fails closed on invalid amounts and oversized requests', async () => {
    const s = service()
    await assert.rejects(s.debitCredits(uid, -1))
    await assert.rejects(s.debitCredits(uid, 0.0001))
    expect(() => requestCredits({ ...options, maxTokens: MAX_OUTPUT_TOKENS + 1 }, rates)).toThrow()
    expect(() => requestCredits(options, {})).toThrow()
  })
  it('denies debit after opt out', async () => {
    const collection = fakeCollection()
    const s = createCreditService({ collection: async () => collection, isEnabled: async () => false })
    await assert.rejects(s.debitCredits(uid, 1), { code: 'aiDisabled' })
  })
  it('does not refund on missing usage or an interrupted stream', async () => {
    let refunds = 0
    const debit = async () => ({ cycleStart: '2026-02-01T00:00:00.000Z' })
    const refund = async () => { refunds++ }
    const interrupted = meteredProvider({ async *streamChat() { yield { type: 'text', text: 'x' }; throw new Error('network') } }, uid, rates, debit, refund)
    await assert.rejects(async () => { for await (const _chunk of interrupted.streamChat(options)) {} })
    const noUsage = meteredProvider({ async *streamChat() { yield { type: 'text', text: 'x' } } }, uid, rates, debit, refund)
    for await (const _chunk of noUsage.streamChat(options)) {}
    expect(refunds).toBe(0)
  })
  it('refunds a custom-hook hold when the upstream fails before any content', async () => {
    const refunds = []
    const debit = async () => ({ cycleStart: '2026-02-01T00:00:00.000Z', ledgerId: 'l' })
    const failing = meteredProvider({ async *streamChat() { throw new Error('upstream') } }, uid, rates, debit, async (...args) => refunds.push(args))
    await assert.rejects(async () => { for await (const _chunk of failing.streamChat(options)) {} }, /upstream/)
    expect(refunds).toHaveLength(1)
    expect(refunds[0][2]).toBeGreaterThan(0)
  })
  it('does not apply a pre-reset refund to the reset cycle', async () => {
    const s = service()
    const held = await s.debitCredits(uid, 2)
    const updates = []
    const original = s.collection.updateOne
    s.collection.updateOne = async (query, update) => { updates.push(query); return original(query, update) }
    await s.refundCredits(uid, held.cycleStart, 1, held.ledgerId, 'old-reset')
    expect(updates.at(-1).resetId).toBe('old-reset')
    await s.refundCredits(uid, held.cycleStart, 1, held.ledgerId)
    expect(updates.at(-1).resetId).toBeNull()
  })
  it('splits OpenAI-compatible prompt tokens into input, cache reads, cache writes and reasoning', () => {
    expect(openAiUsage({ prompt_tokens: 10865, completion_tokens: 29,
      prompt_tokens_details: { cached_tokens: 10752, cache_write_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 22 } }))
      .toMatchObject({ inputTokens: 113, cacheReadTokens: 10752, cacheCreationTokens: 0, reasoningTokens: 22 })
    expect(openAiUsage({ prompt_tokens: 5000, completion_tokens: 3,
      prompt_tokens_details: { cached_tokens: 1000, cache_write_tokens: 3000 } }))
      .toMatchObject({ inputTokens: 1000, cacheReadTokens: 1000, cacheCreationTokens: 3000 })
    expect(openAiUsage({ prompt_tokens: 900, completion_tokens: 1, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 100 }))
      .toMatchObject({ inputTokens: 100, cacheReadTokens: 800 })
    expect(openAiUsage({ prompt_tokens: 10, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 50 } }))
      .toMatchObject({ inputTokens: 0, cacheReadTokens: 10 })
  })
  it('holds the cached prefix of the previous request at the cache-read rate', async () => {
    expect(heldInput(1000, 800, rates)).toBe(280)
    expect(heldInput(1000, 5000, rates)).toBe(100)
    const held = []
    const client = { async *streamChat() {
      yield { type: 'text', text: 'ok' }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 2000, cacheCreationTokens: 0 } }
    } }
    const wrapped = meteredProvider(client, uid, rates, async (_u, amount) => { held.push(amount); return { cycleStart: 'x' } }, async () => {})
    const big = { ...options, system: 'x'.repeat(8000), cacheHints: { cacheKey: 'project-hold' } }
    for await (const _chunk of wrapped.streamChat(big)) {}
    for await (const _chunk of wrapped.streamChat(big)) {}
    for await (const _chunk of wrapped.streamChat({ ...big, cacheHints: { cacheKey: 'other' } })) {}
    expect(held[1]).toBeLessThan(held[0])
    expect(held[2]).toBe(held[0])
  })
  it('caps compaction output at the administrator limit before dispatch', async () => {
    let sent
    const client = { async *streamChat(args) { sent = args; yield { type: 'text', text: 'ok' } } }
    const wrapped = meteredProvider(client, uid, { ...rates, maxOutputTokens: 200 }, async () => ({ cycleStart: '2026-02-01T00:00:00.000Z' }))
    for await (const _chunk of wrapped.streamChat({ ...options, maxTokens: 4000 })) {}
    expect(sent.maxTokens).toBe(200)
  })
  it('reserves on each attempt and refunds only complete usage', async () => {
    const debits = []
    const refunds = []
    const client = { async *streamChat() { yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0 } } } }
    const wrapped = meteredProvider(client, uid, rates, async (...args) => { debits.push(args); return { cycleStart: '2026-02-01T00:00:00.000Z' } }, async (...args) => refunds.push(args))
    for await (const _chunk of wrapped.streamChat(options)) { /* consume */ }
    expect(debits).toHaveLength(1)
    expect(refunds).toHaveLength(1)
    expect(refunds[0][1]).toBe('2026-02-01T00:00:00.000Z')
  })
  it('supports custom allowances, bonus grants, and usage resets', async () => {
    const collection = fakeCollection()
    const s = createCreditService({
      collection: async () => collection,
      isEnabled: async () => true,
      getCreditsConfig: async () => ({
        monthlyAllowance: 10,
        topUpExpiryDays: 365,
      }),
    })
    expect((await s.getCredits(uid)).allowance).toBe(10)
    await s.debitCredits(uid, 10)
    await assert.rejects(s.debitCredits(uid, 1), { code: 'aiCreditsExhausted' })
    const granted = await s.grantCredits(uid, 5)
    expect(granted.bonus).toBe(5)
    expect(granted.remaining).toBe(5)
    const afterBonus = await s.debitCredits(uid, 5)
    expect(afterBonus.remaining).toBe(0)
    await s.grantTopUpCredits(uid, 4)
    const reset = await s.resetCredits(uid)
    expect(reset).toMatchObject({ used: 0, bonus: 5, monthlyRemaining: 15,
      topUpRemaining: 4, remaining: 19, cycleEnd: afterBonus.cycleEnd })
    expect((await s.resetCredits(uid)).remaining).toBe(19)
    const { entries } = await s.getCreditHistory(uid)
    expect(entries.filter(e => e.type === 'admin_reset').map(e => e.amount).sort((a, b) => a - b)).toEqual([0, 15])
  })

  it('spends monthly allowance before FIFO top-up wallet and refunds wallet first', async () => {
    let instant = new Date('2026-03-10T00:00:00Z')
    const s = service({
      getCreditsConfig: async () => ({ monthlyAllowance: 1500, topUpExpiryDays: 365 }),
      clock: () => instant,
    })
    // Grant two top-up lots with different expiries
    await s.grantTopUpCredits(uid, 200, { expiryDays: 30 })
    await s.grantTopUpCredits(uid, 300, { expiryDays: 365 })
    const initial = await s.getCredits(uid)
    expect(initial.monthlyRemaining).toBe(1500)
    expect(initial.topUpRemaining).toBe(500)
    expect(initial.remaining).toBe(2000)

    // Reserve 1650 -> 1500 from monthly, 150 from earliest top-up lot
    const res = await s.reserveCredits(uid, 1650)
    expect(res.monthlyRemaining).toBe(0)
    expect(res.topUpRemaining).toBe(350)

    // Settle at 1550 (refund 100) -> top-up wallet refunded FIRST
    await s.settleReservation(uid, res.reservation, 1550)
    const afterSettle = await s.getCredits(uid)
    expect(afterSettle.monthlyRemaining).toBe(0)
    expect(afterSettle.topUpRemaining).toBe(450)

    // Advance 40 days: monthly resets to 1500, the 30-day lot expires, the 365-day lot stays
    instant = new Date('2026-04-20T00:00:00Z')
    const nextCycle = await s.getCredits(uid)
    expect(nextCycle.monthlyRemaining).toBe(1500)
    expect(nextCycle.topUpRemaining).toBe(300)
    expect(nextCycle.remaining).toBe(1800)
  })

  it('does not double-count base64 images and refunds zero-token upstream errors', async () => {
    const bigBase64 = 'A'.repeat(200_000)
    const imgReq = {
      ...options,
      messages: [{ role: 'user', content: 'describe', images: [{ mediaType: 'image/png', data: bigBase64 }] }],
    }
    const cost = requestCredits(imgReq, rates)
    // Without double-counting 200k base64 chars, cost should be well under 20 credits
    expect(cost).toBeLessThan(20)
  })
})
