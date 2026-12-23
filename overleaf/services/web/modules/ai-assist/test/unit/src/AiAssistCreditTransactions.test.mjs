import { ObjectId } from 'mongodb'
import { describe, it, expect, vi } from 'vitest'
import assert from 'node:assert/strict'
import { createCreditService } from '../../../app/src/AiAssistCredits.mjs'

const uid = '0123456789abcdef01234567'

function fixture() {
  const state = { wallet: null, entries: [], cycle: null }
  let failWallet = false
  let failLedger = false
  const session = {
    inTransaction: () => true,
    async withTransaction(fn) {
      const snapshot = structuredClone(state)
      try { await fn() } catch (err) { Object.assign(state, snapshot); throw err }
    },
    endSession: vi.fn(),
  }
  const cycle = {
    async findOne({ _id }) { return _id.endsWith(':current') ? state.cycle : null },
    find() { return { sort() { return { async toArray() { return [] } } } } },
    async updateOne({ _id }, update) {
      if (_id.endsWith(':current')) state.cycle ??= { _id, ...update.$setOnInsert }
    },
  }
  const wallets = {
    async findOne() { return structuredClone(state.wallet) },
    async updateOne({ _id }, update, options) {
      expect(options.session).toBe(session)
      state.wallet ??= { _id, ...update.$setOnInsert }
    },
    async findOneAndUpdate(query, update, options) {
      expect(options.session).toBe(session)
      if (failWallet) throw new Error('wallet failure')
      if (query.version !== undefined && query.version !== state.wallet.version) return { value: null }
      if (update.$push) state.wallet.lots.push(update.$push.lots)
      if (update.$inc) state.wallet.version += update.$inc.version
      if (update.$set) Object.assign(state.wallet, update.$set)
      return { value: structuredClone(state.wallet) }
    },
  }
  const ledger = {
    async findOne(query, options) {
      if (options?.session) expect(options.session).toBe(session)
      return state.entries.find(entry => entry.idempotencyKey === query.idempotencyKey) ?? null
    },
    async insertOne(entry, options) {
      expect(options.session).toBe(session)
      if (failLedger) throw new Error('ledger failure')
      state.entries.push(entry)
    },
  }
  const service = createCreditService({
    collection: async () => cycle,
    walletCollection: async () => wallets,
    ledgerCollection: async () => ledger,
    getSignupDate: async () => new Date('2024-01-01Z'),
    now: () => new Date('2026-01-15Z'),
    startCreditSession: async () => session,
  })
  return { service, state, session, setFailWallet: v => { failWallet = v }, setFailLedger: v => { failLedger = v } }
}

describe('credit wallet transactions', () => {
  it('uses the same string keys for ObjectId and hex input across cycles, wallets and ledger entries', async () => {
    const { service, state } = fixture()
    await service.grantTopUpCredits(new ObjectId(uid), 10, { idempotencyKey: 'grant' })
    await service.grantTopUpCredits(uid.toUpperCase(), 10, { idempotencyKey: 'grant' })
    expect(state.cycle).toMatchObject({ _id: `${uid}:current`, userId: uid })
    expect(state.wallet).toMatchObject({ _id: uid, userId: uid })
    expect(state.entries).toMatchObject([{ userId: uid }])
  })

  it('commits one grant per idempotency key', async () => {
    const { service, state, session } = fixture()
    await service.grantTopUpCredits(uid, 10, { idempotencyKey: 'grant' })
    await service.grantTopUpCredits(uid, 10, { idempotencyKey: 'grant' })
    expect(state.wallet.lots).toHaveLength(1)
    expect(state.entries).toHaveLength(1)
    expect(session.endSession).toHaveBeenCalledTimes(2)
  })

  it('rolls back the ledger when a grant wallet update fails', async () => {
    const f = fixture()
    f.setFailWallet(true)
    await assert.rejects(f.service.grantTopUpCredits(uid, 10, { idempotencyKey: 'grant' }), /wallet failure/)
    expect(f.state.entries).toHaveLength(0)
    expect(f.state.wallet).toBeNull()
    f.setFailWallet(false)
    await f.service.grantTopUpCredits(uid, 10, { idempotencyKey: 'grant' })
    expect(f.state.wallet.lots).toHaveLength(1)
  })

  it('rejects an admin deduction larger than the top-up balance without changing it', async () => {
    const f = fixture()
    await f.service.grantTopUpCredits(uid, 3, { idempotencyKey: 'grant' })
    await assert.rejects(f.service.deductCredits(uid, 10), { code: 'insufficientCredits', status: 409 })
    expect(f.state.wallet.lots[0].remainingMilli).toBe(3000)
    expect(f.state.entries).toHaveLength(1)
    await assert.rejects(fixture().service.deductCredits(uid, 1), { code: 'insufficientCredits' })
  })

  it('rolls back a deduction if its ledger insert fails', async () => {
    const f = fixture()
    await f.service.grantTopUpCredits(uid, 10, { idempotencyKey: 'grant' })
    f.setFailLedger(true)
    await assert.rejects(f.service.deductCredits(uid, 4), /ledger failure/)
    expect(f.state.wallet.lots[0].remainingMilli).toBe(10000)
    expect(f.state.entries).toHaveLength(1)
  })

  it('rejects idempotency keys reused for a different amount', async () => {
    const f = fixture()
    await f.service.grantTopUpCredits(uid, 10, { idempotencyKey: 'key' })
    await assert.rejects(f.service.grantTopUpCredits(uid, 11, { idempotencyKey: 'key' }), /conflicts/)
  })

  it('joins an active caller transaction without ending it', async () => {
    const f = fixture()
    await f.service.grantTopUpCredits(uid, 10, { session: f.session })
    expect(f.session.endSession).not.toHaveBeenCalled()
    expect(f.state.wallet.lots[0].remainingMilli).toBe(10000)
    await assert.rejects(f.service.grantTopUpCredits(uid, 1, { session: { inTransaction: () => false } }), /active transaction/)
  })
})
