import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@overleaf/promise-utils', () => ({
  expressify: fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
}))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: session => session.userId },
}))
vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: { promises: { addEntry: vi.fn(async () => {}) } },
}))
vi.mock('../../../../ai-assist/app/src/AiAssistCredits.mjs', () => ({
  getCredits: vi.fn(),
  getCreditHistory: vi.fn(),
}))
vi.mock('../../../../ai-assist/app/src/AiAssistGlobalProviderController.mjs', () => ({
  default: { adjustCredits: vi.fn() },
}))

import Controller from '../../../app/src/AdminUserAiController.mjs'
import UserAuditLogHandler from '../../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import { getCredits, getCreditHistory } from '../../../../ai-assist/app/src/AiAssistCredits.mjs'
import AiAssistGlobalProviderController from '../../../../ai-assist/app/src/AiAssistGlobalProviderController.mjs'

const ADMIN = 'a'.repeat(24)
const TARGET = 'b'.repeat(24)

function res() {
  const r = { statusCode: 200, body: undefined }
  r.status = c => ((r.statusCode = c), r)
  r.json = b => ((r.body = b), r)
  r.sendStatus = c => ((r.statusCode = c), r)
  return r
}

const req = (params = {}, extra = {}) => ({
  params,
  session: { userId: ADMIN },
  body: {},
  query: {},
  ip: '1.2.3.4',
  ...extra,
})

const flush = () => new Promise(resolve => setImmediate(resolve))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('getAiCredits', () => {
  it('returns the balance of the target user', async () => {
    getCredits.mockResolvedValue({ remaining: 5 })
    const r = res()
    await Controller.getAiCredits(req({ userId: TARGET }), r, vi.fn())
    expect(getCredits).toHaveBeenCalledWith(TARGET)
    expect(r.body).toEqual({ balance: { remaining: 5 } })
  })

  it('answers 404 for a malformed user id', async () => {
    const r = res()
    await Controller.getAiCredits(req({ userId: 'nope' }), r, vi.fn())
    expect(r.statusCode).toBe(404)
    expect(getCredits).not.toHaveBeenCalled()
  })
})

describe('getAiHistory', () => {
  it('passes the requested limit to the ledger', async () => {
    getCreditHistory.mockResolvedValue({ lots: [], entries: [] })
    const r = res()
    await Controller.getAiHistory(req({ userId: TARGET }, { query: { limit: '20' } }), r, vi.fn())
    expect(getCreditHistory).toHaveBeenCalledWith(TARGET, { limit: 20 })
    expect(r.body).toEqual({ lots: [], entries: [] })
  })

  it('answers 404 for a malformed user id', async () => {
    const r = res()
    Controller.getAiHistory(req({ userId: 'x' }), r, vi.fn())
    expect(r.statusCode).toBe(404)
    expect(getCreditHistory).not.toHaveBeenCalled()
  })
})

describe('adjustAiCredits', () => {
  it('refuses the own account before delegating', () => {
    const r = res()
    Controller.adjustAiCredits(req({ userId: ADMIN }, { body: { action: 'grant' } }), r, vi.fn())
    expect(r.statusCode).toBe(400)
    expect(r.body).toEqual({ error: 'cannot_change_own_account' })
    expect(AiAssistGlobalProviderController.adjustCredits).not.toHaveBeenCalled()
    expect(UserAuditLogHandler.promises.addEntry).not.toHaveBeenCalled()
  })

  it('answers 404 for a malformed user id', () => {
    const r = res()
    Controller.adjustAiCredits(req({ userId: 'x' }, { body: { action: 'grant' } }), r, vi.fn())
    expect(r.statusCode).toBe(404)
    expect(AiAssistGlobalProviderController.adjustCredits).not.toHaveBeenCalled()
  })

  it('delegates the adjustment and writes the audit entry', async () => {
    AiAssistGlobalProviderController.adjustCredits.mockImplementation(async (_req, out) => {
      out.json({ balance: { remaining: 10 } })
    })
    const r = res()
    const next = vi.fn()
    Controller.adjustAiCredits(
      req({ userId: TARGET }, { body: { action: 'grant', amount: 10, bucket: 'topup' } }),
      r,
      next
    )
    await flush()
    expect(AiAssistGlobalProviderController.adjustCredits).toHaveBeenCalledOnce()
    expect(r.statusCode).toBe(200)
    expect(r.body).toEqual({ balance: { remaining: 10 } })
    expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
      TARGET,
      'admin-ai-credits-adjust',
      ADMIN,
      '1.2.3.4',
      { action: 'grant', amount: 10, bucket: 'topup' }
    )
    expect(next).not.toHaveBeenCalled()
  })

  it('writes the allowance change with a null amount', async () => {
    AiAssistGlobalProviderController.adjustCredits.mockImplementation(async (_req, out) => {
      out.json({ balance: {} })
    })
    const r = res()
    Controller.adjustAiCredits(req({ userId: TARGET }, { body: { action: 'allowance', amount: null } }), r, vi.fn())
    await flush()
    expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
      TARGET,
      'admin-ai-credits-adjust',
      ADMIN,
      '1.2.3.4',
      { action: 'allowance', amount: null }
    )
  })

  it('passes an error status through without an audit entry', async () => {
    AiAssistGlobalProviderController.adjustCredits.mockImplementation(async (_req, out) => {
      out.status(400).json({ error: 'Invalid credit grant amount' })
    })
    const r = res()
    Controller.adjustAiCredits(req({ userId: TARGET }, { body: { action: 'grant', amount: -1 } }), r, vi.fn())
    await flush()
    expect(r.statusCode).toBe(400)
    expect(r.body).toEqual({ error: 'Invalid credit grant amount' })
    expect(UserAuditLogHandler.promises.addEntry).not.toHaveBeenCalled()
  })
})
