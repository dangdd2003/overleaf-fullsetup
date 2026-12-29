import { describe, it, expect, vi } from 'vitest'
import Settings from '@overleaf/settings'
import { AiAssistGlobalProviderController } from '../../../app/src/AiAssistGlobalProviderController.mjs'
import { ConnectorSecretUnavailableError } from '../../../app/src/connectors/ConnectorCrypto.mjs'

const USER_ID = '0123456789abcdef01234567'
const ADMIN_ID = '607f1f77bcf86cd799439099'
const creditsConfig = { monthlyAllowance: 100, topUpExpiryDays: 365 }
const configStore = {
  getCreditsConfig: async () => creditsConfig,
  saveCreditsConfig: async () => { throw new Error('unexpected credit save') },
}

function response() {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code
      return this
    },
    json(value) {
      this.body = value
      return this
    },
  }
}

describe('global provider admin API', () => {
  it('requires an explicit provider field before disabling configuration', async () => {
    const providerStore = { saveConfig: vi.fn() }
    const controller = new AiAssistGlobalProviderController({ providerStore })
    const res = response()
    await controller.saveConfig({ body: {} }, res)
    expect(res.statusCode).toBe(400)
    expect(providerStore.saveConfig).not.toHaveBeenCalled()
  })
  it('tells the admin which saved keys have to be entered again', async () => {
    const lost = new ConnectorSecretUnavailableError()
    const providerStore = {
      saveConfig: vi.fn().mockRejectedValue(lost),
      saveWebSearch: vi.fn().mockRejectedValue(lost),
      getAdminWebSearch: vi.fn().mockResolvedValue({ sourceMode: 'custom', providers: {} }),
      hasUnreadableWebSearch: vi.fn().mockResolvedValue(true),
    }
    const controller = new AiAssistGlobalProviderController({ providerStore })
    const i18n = { translate: key => `t:${key}` }
    for (const [method, body] of [
      ['saveConfig', { provider: {} }],
      ['saveWebTools', { webSearch: {} }],
    ]) {
      const res = response()
      await controller[method]({ body, i18n }, res)
      expect(res.statusCode).toBe(400)
      expect(res.body).toEqual({ error: 't:ai_assist_saved_secret_unreadable' })
    }
    const res = response()
    await controller.getWebTools({}, res)
    expect(res.body.secretsUnreadable).toBe(true)
  })

  it('names the search providers the server settings turn on, without their keys', async () => {
    const providerStore = {
      saveWebSearch: vi.fn(async webSearch => webSearch),
      hasUnreadableWebSearch: vi.fn().mockResolvedValue(false),
    }
    const controller = new AiAssistGlobalProviderController({ providerStore })
    const saved = Settings.aiAssist
    const webSearch = { sourceMode: 'server', providers: {} }
    try {
      for (const [serverWebSearch, serverProviders] of [
        [null, []],
        [{ enabled: true, providers: { tavily: { enabled: true, apiKeys: ['secret'] }, exa: { enabled: false }, searxng: { enabled: true, baseUrls: ['http://a', 'http://b'] } } }, [{ type: 'tavily', credentials: 1 }, { type: 'searxng', credentials: 2 }]],
      ]) {
        Settings.aiAssist = { webToolsEnabled: true, serverWebSearch }
        const res = response()
        await controller.saveWebTools({ body: { webSearch } }, res)
        expect(res.body).toEqual({ webSearch, webToolsEnabled: true, serverProviders, secretsUnreadable: false })
      }
    } finally {
      Settings.aiAssist = saved
    }
  })

  it('accepts explicit null for deletion', async () => {
    const providers = { provider: null, fastProvider: null }
    const providerStore = { saveConfig: vi.fn().mockResolvedValue(providers) }
    const controller = new AiAssistGlobalProviderController({ providerStore, configStore })
    const res = response()
    await controller.saveConfig({ body: { provider: null } }, res)
    expect(providerStore.saveConfig).toHaveBeenCalledWith({ provider: null, fastProvider: undefined })
    expect(res.body).toEqual({ ...providers, creditsConfig })
  })

  it('passes only the provider fields to the store and returns what the store saved', async () => {
    const providers = { provider: { model: 'main' }, fastProvider: null }
    const providerStore = {
      saveConfig: vi.fn().mockResolvedValue(providers),
      getAdminConfig: vi.fn().mockResolvedValue(providers),
    }
    const controller = new AiAssistGlobalProviderController({ providerStore, configStore })
    const res = response()
    await controller.saveConfig({ body: { ...providers, other: 1 } }, res)
    expect(providerStore.saveConfig).toHaveBeenCalledWith(providers)
    expect(res.body).toEqual({ ...providers, creditsConfig })
    const read = response()
    await controller.getConfig({}, read)
    expect(read.body).toEqual({ ...providers, creditsConfig })
  })

  it('saves credit config and combines it with the provider settings', async () => {
    const providers = { provider: null, fastProvider: null }
    const savedCredits = { monthlyAllowance: 50, topUpExpiryDays: 30 }
    const providerStore = {
      saveConfig: vi.fn().mockResolvedValue(providers),
      getAdminConfig: vi.fn().mockResolvedValue(providers),
    }
    const creditStore = {
      saveCreditsConfig: vi.fn().mockResolvedValue(savedCredits),
      getCreditsConfig: vi.fn().mockResolvedValue(savedCredits),
    }
    const controller = new AiAssistGlobalProviderController({ providerStore, configStore: creditStore })
    const mixed = response()
    await controller.saveConfig({ body: { ...providers, creditsConfig: savedCredits } }, mixed)
    expect(mixed.statusCode).toBe(400)
    expect(providerStore.saveConfig).not.toHaveBeenCalled()
    expect(creditStore.saveCreditsConfig).not.toHaveBeenCalled()
    const res = response()
    await controller.saveConfig({ body: providers }, res)
    expect(providerStore.saveConfig).toHaveBeenCalledWith({ provider: null, fastProvider: null })
    expect(creditStore.saveCreditsConfig).not.toHaveBeenCalled()
    expect(res.body).toEqual({ ...providers, creditsConfig: savedCredits })
    await controller.saveConfig({ body: { creditsConfig: savedCredits } }, res)
    expect(providerStore.saveConfig).toHaveBeenCalledTimes(1)
    expect(creditStore.saveCreditsConfig).toHaveBeenCalledWith(savedCredits)
    expect(res.body).toEqual({ ...providers, creditsConfig: savedCredits })
    const read = response()
    await controller.getConfig({}, read)
    expect(read.body).toEqual(res.body)
  })

  it('lists all users without counting the collection', async () => {
    const cursor = {
      sort: vi.fn().mockReturnThis(), skip: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(), lean: vi.fn().mockReturnThis(),
      exec: async () => [],
    }
    const userModel = {
      countDocuments: vi.fn(),
      estimatedDocumentCount: vi.fn(() => ({ exec: async () => 45 })),
      find: vi.fn(() => cursor),
    }
    const creditService = { getCreditsForUsers: vi.fn().mockResolvedValue([]) }
    const controller = new AiAssistGlobalProviderController({ creditService, userModel })
    const res = response()
    await controller.listCredits({ query: { page: '2' } }, res)
    expect(res.body).toEqual({ users: [], page: 2, limit: 20, total: 45 })
    expect(userModel.countDocuments).not.toHaveBeenCalled()
  })

  it('redirects legacyPage to /admin/ai', async () => {
    const controller = new AiAssistGlobalProviderController({ providerStore: {} })
    const res = { redirect: vi.fn() }
    await controller.legacyPage({}, res)
    expect(res.redirect).toHaveBeenCalledWith(302, '/admin/ai')
  })

  it('lists users with their credit balances', async () => {
    const creditService = {
      getCreditsForUsers: vi.fn().mockResolvedValue([{ allowance: 50, bonus: 0, used: 0, remaining: 50 }]),
    }
    const cursor = {
      sort: vi.fn().mockReturnThis(), skip: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(), lean: vi.fn().mockReturnThis(),
      exec: async () => [{ _id: USER_ID, email: 'a@example.com' }],
    }
    const userModel = {
      countDocuments: vi.fn(() => ({ exec: async () => 21 })),
      find: vi.fn(() => cursor),
    }
    const controller = new AiAssistGlobalProviderController({ creditService, userModel })
    const res = response()
    await controller.listCredits({ query: { q: 'example.com', page: '99' } }, res)
    expect(userModel.countDocuments).toHaveBeenCalledWith(userModel.find.mock.calls[0][0])
    expect(cursor.skip).toHaveBeenCalledWith(20)
    expect(cursor.limit).toHaveBeenCalledWith(20)
    expect(res.body).toMatchObject({ page: 2, limit: 20, total: 21 })
    expect(res.body.users[0]).toMatchObject({ userId: USER_ID, email: 'a@example.com', remaining: 50 })
    expect(creditService.getCreditsForUsers).toHaveBeenCalledWith([USER_ID])
  })

  it('adjusts user credits via admin API', async () => {
    const creditService = {
      grantCredits: vi.fn().mockResolvedValue({ allowance: 50, bonus: 10, used: 0, remaining: 60 }),
      deductCredits: vi.fn().mockResolvedValue({ allowance: 50, bonus: 0, used: 0, remaining: 50 }),
      resetCredits: vi.fn().mockResolvedValue({ allowance: 50, bonus: 10, used: 0, remaining: 60 }),
      setMonthlyAllowance: vi.fn().mockResolvedValue({ allowance: 80, bonus: 0, used: 0, remaining: 80 }),
    }
    const controller = new AiAssistGlobalProviderController({ creditService })
    const params = { userId: USER_ID }

    const adjRes = response()
    await controller.adjustCredits({ params, body: { action: 'grant', amount: 10 } }, adjRes)
    expect(creditService.grantCredits).toHaveBeenCalledWith(USER_ID, 10, { bucket: 'cycle', actorId: null, expiryDays: undefined, note: '' })
    expect(adjRes.body.balance.bonus).toBe(10)

    await controller.adjustCredits({ params, body: { action: 'grant', amount: 10, bucket: 'topup', expiryDays: null } }, response())
    expect(creditService.grantCredits).toHaveBeenLastCalledWith(USER_ID, 10, expect.objectContaining({ bucket: 'topup', expiryDays: null }))
    const invalidRes = response()
    await controller.adjustCredits({ params, body: { action: 'grant', amount: 10, bucket: 'topup', expiryDays: -1 } }, invalidRes)
    expect(invalidRes.statusCode).toBe(400)
    expect(creditService.grantCredits).toHaveBeenCalledTimes(2)

    await controller.adjustCredits({ params, body: { action: 'deduct', amount: 5 } }, response())
    expect(creditService.deductCredits).toHaveBeenCalledWith(USER_ID, 5, { bucket: 'topup', actorId: null, note: '' })
    await controller.adjustCredits({ params, body: { action: 'reset' } }, response())
    expect(creditService.resetCredits).toHaveBeenCalledWith(USER_ID, { actorId: null, note: '' })

    const allowanceRes = response()
    await controller.adjustCredits({ params, body: { action: 'allowance', amount: 80 } }, allowanceRes)
    expect(creditService.setMonthlyAllowance).toHaveBeenLastCalledWith(USER_ID, 80)
    expect(allowanceRes.body.balance.remaining).toBe(80)
    await controller.adjustCredits({ params, body: { action: 'allowance', amount: null } }, response())
    expect(creditService.setMonthlyAllowance).toHaveBeenLastCalledWith(USER_ID, null)
  })

  it('passes the credit request query on to the request service', async () => {
    const requestService = { listRequests: vi.fn().mockResolvedValue({ requests: [], total: 0 }) }
    const controller = new AiAssistGlobalProviderController({ requestService })
    const res = response()
    await controller.listCreditRequests({ query: { status: 'pending', q: ' a@example.com ', page: '2', limit: '10' } }, res)
    expect(requestService.listRequests).toHaveBeenCalledWith({ status: 'pending', q: 'a@example.com', page: '2', limit: '10' })
    expect(res.body).toEqual({ requests: [], total: 0 })
  })

  it('approves a credit request with the actor and writes the audit entry', async () => {
    const requestService = {
      approveRequest: vi.fn().mockResolvedValue({ userId: USER_ID, id: 'r1', status: 'approved', credits: 20 }),
    }
    const auditLog = { addEntryInBackground: vi.fn() }
    const controller = new AiAssistGlobalProviderController({ requestService, auditLog })
    const req = { params: { requestId: 'r1' }, body: { credits: 20 }, session: { user: { _id: ADMIN_ID } }, ip: '127.0.0.1' }
    const res = response()
    await controller.approveCreditRequest(req, res)
    expect(requestService.approveRequest).toHaveBeenCalledWith('r1', 20, { actorId: ADMIN_ID })
    expect(res.body).toEqual({ request: { id: 'r1', status: 'approved', credits: 20 } })
    expect(auditLog.addEntryInBackground).toHaveBeenCalledWith(USER_ID, 'admin-ai-credits-request', ADMIN_ID, '127.0.0.1', {
      action: 'approve', amount: 20,
    })
  })

  it('does not audit an approval that the request service refuses', async () => {
    const error = Object.assign(new Error('closed'), { status: 409, code: 'creditRequestClosed' })
    const requestService = { approveRequest: vi.fn().mockRejectedValue(error) }
    const auditLog = { addEntryInBackground: vi.fn() }
    const controller = new AiAssistGlobalProviderController({ requestService, auditLog })
    const res = response()
    await controller.approveCreditRequest({ params: { requestId: 'r1' }, body: { credits: 20 }, session: {}, ip: '127.0.0.1' }, res)
    expect(res.statusCode).toBe(409)
    expect(res.body).toEqual({ error: 'closed', code: 'creditRequestClosed' })
    expect(auditLog.addEntryInBackground).not.toHaveBeenCalled()
  })

  it('declines a credit request and writes the audit entry', async () => {
    const requestService = {
      declineRequest: vi.fn().mockResolvedValue({ userId: USER_ID, id: 'r1', status: 'declined' }),
    }
    const auditLog = { addEntryInBackground: vi.fn() }
    const controller = new AiAssistGlobalProviderController({ requestService, auditLog })
    const res = response()
    await controller.declineCreditRequest({ params: { requestId: 'r1' }, body: {}, session: {}, ip: '127.0.0.1' }, res)
    expect(requestService.declineRequest).toHaveBeenCalledWith('r1', { actorId: null })
    expect(res.body).toEqual({ request: { id: 'r1', status: 'declined' } })
    expect(auditLog.addEntryInBackground).toHaveBeenCalledWith(USER_ID, 'admin-ai-credits-request', null, '127.0.0.1', {
      action: 'decline',
    })
  })
})
