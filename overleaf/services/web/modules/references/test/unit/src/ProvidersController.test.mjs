import { beforeEach, describe, expect, it, vi } from 'vitest'

const saveCredentials = vi.hoisted(() => vi.fn(async () => {}))
const searchProvider = vi.hoisted(() => vi.fn())
const getProviderStatus = vi.hoisted(() => vi.fn())
const access = vi.hoisted(() => ({
  accountLinking: true,
  liveReferenceSearch: true,
  providers: { zotero: true, mendeley: true },
}))
const unlinkMocks = vi.hoisted(() => ({
  deleteCredentials: vi.fn(),
  removeProvider: vi.fn(),
  dropSearchCache: vi.fn(),
}))

vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: () => 'user-1' },
}))
vi.mock('../../../app/src/ReferencesAccess.mjs', () => ({
  PROVIDERS: ['zotero', 'mendeley'],
  getAccess: async () => access,
}))
vi.mock('../../../app/src/ReferencesCredentials.mjs', () => ({
  saveCredentials,
  deleteCredentials: unlinkMocks.deleteCredentials,
}))
vi.mock('../../../app/src/ZoteroOAuth.mjs', () => ({
  finishAuthorization: async () => ({ apiKey: 'key', userId: '1' }),
}))
vi.mock('../../../app/src/ReferencesSearch.mjs', () => ({
  dropSearchCache: unlinkMocks.dropSearchCache,
  searchProvider,
}))
vi.mock('../../../app/src/ProviderStatus.mjs', () => ({ getProviderStatus }))
vi.mock('../../../app/src/ReferencesSyncManager.mjs', () => ({
  removeProvider: unlinkMocks.removeProvider,
}))

const { ProviderError } = await import('../../../app/src/ProviderError.mjs')
const { default: ProvidersController, unlinkAccount } = await import(
  '../../../app/src/ProvidersController.mjs'
)

function callback(query) {
  const req = {
    params: { provider: 'zotero' },
    query,
    session: {
      referenceLinking: {
        name: 'zotero',
        at: Date.now(),
        token: 'token',
        secret: 'secret',
      },
    },
    i18n: { translate: key => key },
  }
  const res = { redirect: vi.fn() }
  return { req, res }
}

describe('ProvidersController.finishLinking', () => {
  beforeEach(() => saveCredentials.mockClear())

  it('saves the account and leaves a success notice for Account Settings', async () => {
    const { req, res } = callback({ oauth_token: 'token', oauth_verifier: 'v' })
    await ProvidersController.finishLinking(req, res, vi.fn())
    expect(saveCredentials).toHaveBeenCalledWith('user-1', 'zotero', {
      apiKey: 'key',
      userId: '1',
    })
    // Or a search would still be refused as with the old key
    expect(unlinkMocks.dropSearchCache).toHaveBeenCalledWith('user-1', 'zotero')
    expect(req.session.referenceLinkingSuccessMessage).toBe(
      'reference_manager_linked'
    )
    expect(res.redirect).toHaveBeenCalledWith('/user/settings#references')
  })

  it('leaves only an error notice when the answer is not for this session', async () => {
    const { req, res } = callback({ oauth_token: 'other', oauth_verifier: 'v' })
    await ProvidersController.finishLinking(req, res, vi.fn())
    expect(saveCredentials).not.toHaveBeenCalled()
    expect(req.session.referenceLinkingSuccessMessage).toBeUndefined()
    expect(req.session.referenceLinkingErrorMessage).toBe(
      'reference_manager_link_error'
    )
  })
})

describe('unlinkAccount', () => {
  it('removes the tokens, the Library sync and the search cache', async () => {
    await unlinkAccount('user-1', 'mendeley')
    for (const mock of Object.values(unlinkMocks)) {
      expect(mock).toHaveBeenCalledWith('user-1', 'mendeley')
    }
  })
})

describe('ProvidersController.unlink', () => {
  it('unlinks and sends the settings form back to Reference managers', async () => {
    const req = {
      params: { provider: 'mendeley' },
      session: {},
      accepts: () => 'html',
    }
    const res = { redirect: vi.fn(), sendStatus: vi.fn() }
    await ProvidersController.unlink(req, res, vi.fn())
    expect(unlinkMocks.deleteCredentials).toHaveBeenCalledWith('user-1', 'mendeley')
    expect(res.redirect).toHaveBeenCalledWith('/user/settings#references')
    expect(res.sendStatus).not.toHaveBeenCalled()
  })

  it('answers 204 to a request that does not want a page', async () => {
    const req = {
      params: { provider: 'mendeley' },
      session: {},
      accepts: () => false,
    }
    const res = { redirect: vi.fn(), sendStatus: vi.fn() }
    await ProvidersController.unlink(req, res, vi.fn())
    expect(res.sendStatus).toHaveBeenCalledWith(204)
    expect(res.redirect).not.toHaveBeenCalled()
  })
})

describe('ProvidersController.getStatus', () => {
  beforeEach(() => {
    access.accountLinking = true
    access.providers.zotero = true
    getProviderStatus.mockReset().mockResolvedValue({ linked: false })
  })

  async function getStatus(query = {}) {
    const req = { params: { provider: 'zotero' }, query, session: {} }
    const res = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
      sendStatus: vi.fn(),
    }
    const next = vi.fn()
    await ProvidersController.getStatus(req, res, next)
    return { res, next }
  }

  it('answers with the status of the own account', async () => {
    const { res } = await getStatus()
    expect(getProviderStatus).toHaveBeenCalledWith('user-1', 'zotero', {
      force: false,
    })
    expect(res.json).toHaveBeenCalledWith({ linked: false })
    await getStatus({ force: 'true' })
    expect(getProviderStatus).toHaveBeenLastCalledWith('user-1', 'zotero', {
      force: true,
    })
  })

  it.each([
    ['linking is off', () => (access.accountLinking = false)],
    ['the provider is off', () => (access.providers.zotero = false)],
  ])('asks nothing when %s', async (_reason, turnOff) => {
    turnOff()
    const { res } = await getStatus()
    expect(getProviderStatus).not.toHaveBeenCalled()
    expect(res.json).not.toHaveBeenCalledWith({ linked: false })
  })

  it('refuses other values of force', async () => {
    const { next } = await getStatus({ force: 'yes' })
    expect(next).toHaveBeenCalledWith(expect.any(Error))
    expect(getProviderStatus).not.toHaveBeenCalled()
  })
})

describe('ProvidersController errors', () => {
  it.each(['provider_error', 'timeout'])(
    'answers %s with 503, whose body a proxy keeps',
    async code => {
      searchProvider.mockRejectedValueOnce(new ProviderError(code))
      const req = { params: { provider: 'zotero' }, query: { q: 'x' }, session: {} }
      const res = { on: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() }
      await ProvidersController.search(req, res, vi.fn())
      expect(res.status).toHaveBeenCalledWith(503)
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: code })
      )
    }
  )
})
