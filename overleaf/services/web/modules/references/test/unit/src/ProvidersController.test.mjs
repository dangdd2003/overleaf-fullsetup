import { beforeEach, describe, expect, it, vi } from 'vitest'

const saveCredentials = vi.hoisted(() => vi.fn(async () => {}))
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
  getAccess: async () => ({
    accountLinking: true,
    providers: { zotero: true, mendeley: true },
  }),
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
}))
vi.mock('../../../app/src/ReferencesSyncManager.mjs', () => ({
  removeProvider: unlinkMocks.removeProvider,
}))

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
