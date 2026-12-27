import assert from 'node:assert/strict'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCreditRequestService, MAX_REASON_CHARS } from '../../../app/src/AiAssistCreditRequests.mjs'
import { createCreditService } from '../../../app/src/AiAssistCredits.mjs'
import { increment } from './helpers/credit-increment.mjs'

const uid = '0123456789abcdef01234567'
const admin = 'aaaaaaaaaaaaaaaaaaaaaaaa'

function matches(doc, query) {
  return Object.entries(query).every(([key, value]) =>
    value?.$in ? value.$in.includes(doc[key]) : doc[key] === value)
}

function requestCollection(docs) {
  return {
    async findOne(query) { return structuredClone(docs.find(doc => matches(doc, query)) ?? null) },
    async insertOne(doc) {
      // The unique index on `openKey`
      if (docs.some(other => other.openKey === doc.openKey)) throw Object.assign(new Error('duplicate'), { code: 11000 })
      docs.push(structuredClone(doc))
    },
    async findOneAndUpdate(query, { $set, $unset }) {
      const doc = docs.find(item => matches(item, query))
      if (!doc) return { value: null }
      Object.assign(doc, $set)
      for (const key of Object.keys($unset)) delete doc[key]
      return { value: structuredClone(doc) }
    },
    async countDocuments(query) { return docs.filter(doc => matches(doc, query)).length },
    find(query) {
      let found = docs.filter(doc => matches(doc, query))
      const cursor = {
        sort: () => { found.sort((a, b) => b.createdAt - a.createdAt); return cursor },
        skip: n => { found = found.slice(n); return cursor },
        limit: n => { found = found.slice(0, n); return cursor },
        toArray: async () => structuredClone(found),
      }
      return cursor
    },
  }
}

function cycleCollection() {
  const docs = new Map()
  return {
    async findOne({ _id }) { return structuredClone(docs.get(_id) ?? null) },
    find: ({ _id }) => ({ toArray: async () => _id.$in.flatMap(id => (docs.has(id) ? [docs.get(id)] : [])) }),
    async updateOne({ _id }, { $setOnInsert }) { if (!docs.has(_id)) docs.set(_id, { _id, ...$setOnInsert }) },
    async findOneAndUpdate({ _id }, update) {
      increment(docs.get(_id), update.$inc)
      return { value: docs.get(_id) }
    },
  }
}

describe('requests for more AI credits', () => {
  let docs, credits, requests, now, failGrant

  beforeEach(() => {
    docs = []
    failGrant = false
    now = new Date('2026-03-15T00:00:00Z')
    const cycles = cycleCollection()
    // A site that saved 100 monthly credits and 365 days for extra credits
    credits = createCreditService({
      collection: async () => cycles,
      isEnabled: async () => true,
      now: () => now,
      getCreditsConfig: async () => ({ monthlyAllowance: 100, topUpExpiryDays: 365 }),
    })
    let lastTransaction = Promise.resolve()
    const session = {
      inTransaction: () => true,
      // Mongo lets one of two conflicting transactions run after the other
      withTransaction(run) {
        const turn = lastTransaction.then(async () => {
          const before = structuredClone(docs)
          try { await run() } catch (err) { docs.splice(0, docs.length, ...before); throw err }
        })
        lastTransaction = turn.catch(() => {})
        return turn
      },
      endSession: vi.fn(),
    }
    const users = [{ _id: uid, email: 'user@example.com', first_name: 'Ada', last_name: '' }]
    const query = result => ({ limit: () => query(result), lean: () => query(result), exec: async () => result })
    requests = createCreditRequestService({
      collection: async () => requestCollection(docs),
      userModel: {
        find: filter => query(filter.email ? users.filter(user => new RegExp(filter.email.$regex, 'i').test(user.email)) : users),
      },
      creditService: {
        ...credits,
        grantTopUpCredits: async (...args) => {
          if (failGrant) throw new Error('wallet offline')
          return credits.grantTopUpCredits(...args)
        },
      },
      startSession: async () => session,
      now: () => now,
    })
  })

  it('stores a trimmed reason as a pending request', async () => {
    const request = await requests.createRequest(uid, '  Thesis <b>deadline</b> ')
    expect(request).toMatchObject({ reason: 'Thesis <b>deadline</b>', status: 'pending', credits: null, decidedAt: null })
    expect(await requests.latestRequest(uid.toUpperCase())).toEqual(request)
    expect(await requests.latestRequest(admin)).toBeNull()
  })

  it('needs a reason of a sensible length', async () => {
    for (const reason of [undefined, '', '   ', { $gt: '' }, 'x'.repeat(MAX_REASON_CHARS + 1)]) {
      await assert.rejects(requests.createRequest(uid, reason), { code: 'invalidReason', status: 400 })
    }
    expect(docs).toHaveLength(0)
  })

  it('refuses a second pending request, also when both are sent at once', async () => {
    const results = await Promise.allSettled([requests.createRequest(uid, 'one'), requests.createRequest(uid, 'two')])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    await assert.rejects(requests.createRequest(uid, 'three'), { code: 'creditRequestPending', status: 409 })
    expect(docs).toHaveLength(1)
  })

  it('grants approved credits into the wallet with a ledger entry and the site expiry', async () => {
    const { id } = await requests.createRequest(uid, 'More please')
    expect(await requests.approveRequest(id, 250, { actorId: admin })).toMatchObject({ userId: uid, status: 'approved', credits: 250 })
    expect(await credits.getCredits(uid)).toMatchObject({
      monthlyRemaining: 100, topUpRemaining: 250, remaining: 350, topUpNextExpiry: '2027-03-15T00:00:00.000Z',
    })
    const { entries, lots } = await credits.getCreditHistory(uid)
    expect(entries).toMatchObject([{ type: 'admin_grant', bucket: 'topup', amount: 250 }])
    expect(lots).toMatchObject([{ source: 'credit_request', remaining: 250 }])
    // The answer frees the user to ask again
    now = new Date('2026-03-16T00:00:00Z')
    await requests.createRequest(uid, 'Again')
  })

  it('grants once when a request is approved twice, one after another or at once', async () => {
    const { id } = await requests.createRequest(uid, 'More please')
    const results = await Promise.allSettled([requests.approveRequest(id, 50), requests.approveRequest(id, 50)])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    await assert.rejects(requests.approveRequest(id, 70), { code: 'creditRequestClosed', status: 409 })
    await assert.rejects(requests.declineRequest(id), { code: 'creditRequestClosed' })
    expect((await credits.getCredits(uid)).topUpRemaining).toBe(50)
    expect((await credits.getCreditHistory(uid)).entries).toHaveLength(1)
  })

  it('leaves the request pending when the grant fails', async () => {
    const { id } = await requests.createRequest(uid, 'More please')
    failGrant = true
    await assert.rejects(requests.approveRequest(id, 50), /wallet offline/)
    expect((await requests.latestRequest(uid)).status).toBe('pending')
    failGrant = false
    await requests.approveRequest(id, 50)
    expect((await credits.getCredits(uid)).topUpRemaining).toBe(50)
  })

  it('grants nothing for a declined request', async () => {
    const { id } = await requests.createRequest(uid, 'More please')
    expect(await requests.declineRequest(id, { actorId: admin })).toMatchObject({ status: 'declined', credits: null })
    await assert.rejects(requests.approveRequest(id, 50), { code: 'creditRequestClosed' })
    expect((await credits.getCredits(uid)).topUpRemaining).toBe(0)
  })

  it('refuses invalid amounts and unknown requests', async () => {
    const { id } = await requests.createRequest(uid, 'More please')
    for (const amount of [undefined, 0, -5, 1.5, 'x', 1_000_001]) {
      await assert.rejects(requests.approveRequest(id, amount), { code: 'invalidAmount', status: 400 })
    }
    for (const unknown of ['nope', '00000000-0000-4000-8000-000000000000']) {
      await assert.rejects(requests.approveRequest(unknown, 5), { code: 'creditRequestNotFound', status: 404 })
    }
    expect((await requests.latestRequest(uid)).status).toBe('pending')
  })

  it('lists requests with the user and current usage, and counts the pending ones', async () => {
    await requests.createRequest(uid, 'First')
    await credits.debitCredits(uid, 30)
    const list = await requests.listRequests({ status: 'pending', q: 'USER@' })
    expect(list).toMatchObject({
      pendingCount: 1, total: 1, page: 1,
      requests: [{ userId: uid, email: 'user@example.com', name: 'Ada', reason: 'First',
        usage: { allowance: 100, bonus: 0, used: 30, topUpRemaining: 0, remaining: 70 } }],
    })
    expect(await requests.listRequests({ status: 'approved' })).toMatchObject({ requests: [], total: 0, pendingCount: 1 })
    expect((await requests.listRequests({ q: 'someone.else' })).total).toBe(0)
  })
})
