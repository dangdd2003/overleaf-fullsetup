import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  cache: new Map(),
  linked: true,
  settings: {},
  countItems: null,
  getKey: null,
  countDocuments: null,
  getAccountName: null,
}))

vi.mock('@overleaf/settings', () => ({
  default: { references: { searchCacheSeconds: 300 } },
}))
vi.mock('../../../../../app/src/infrastructure/RedisWrapper.mjs', () => ({
  default: {
    client: () => ({
      get: async key => fake.cache.get(key) ?? null,
      set: async (key, value) => fake.cache.set(key, value),
      del: async key => fake.cache.delete(key),
      defineCommand: () => {},
      referencesNoteVersion: async (key, version) =>
        fake.cache.set(
          key,
          String(Math.max(Number(fake.cache.get(key) ?? 0), version))
        ),
    }),
  },
}))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db: { users: { findOne: async () => ({ ace: { zotero: fake.settings } }) } },
  ObjectId: class {},
}))
const { ProviderError } = await import('../../../app/src/ProviderError.mjs')
vi.mock('../../../app/src/ZoteroClient.mjs', () => ({
  getAccount: async userId => {
    if (!fake.linked) {
      throw new ProviderError('relink', '', { reason: 'not_linked' })
    }
    return { userId, accountId: '1' }
  },
  isLibraryId: () => true,
  searchItems: async () => {
    throw refused()
  },
  countItems: (...args) => fake.countItems(...args),
  getKey: (...args) => fake.getKey(...args),
}))
vi.mock('../../../app/src/MendeleyClient.mjs', () => ({
  getAccount: async userId => ({ userId, accountId: 'm' }),
  countDocuments: (...args) => fake.countDocuments(...args),
  getAccountName: (...args) => fake.getAccountName(...args),
}))

const refused = () => new ProviderError('relink', '', { status: 403 })
const { getProviderStatus } = await import(
  '../../../app/src/ProviderStatus.mjs'
)
const { searchProvider } = await import('../../../app/src/ReferencesSearch.mjs')

const OK = { linked: true, state: 'ok', username: 'ada', itemCount: 42 }

describe('getProviderStatus', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    fake.cache.clear()
    fake.linked = true
    fake.settings = {}
    fake.countItems = vi.fn(async (account, library, { version }) =>
      version === 7
        ? { notModified: true, version: 0 }
        : { total: 42, version: 7 }
    )
    fake.getKey = vi.fn(async () => ({ username: 'ada', canReadLibrary: true }))
    fake.countDocuments = vi.fn(async () => 42)
    fake.getAccountName = vi.fn(async () => 'ada')
  })

  it('tells whose library it is and how large, and asks once in 10 minutes', async () => {
    expect(await getProviderStatus('u', 'zotero')).toEqual(OK)
    expect(await getProviderStatus('u', 'zotero')).toEqual(OK)
    expect(fake.countItems).toHaveBeenCalledTimes(1)
    expect(fake.getKey).toHaveBeenCalledTimes(1)
  })

  it('then only asks whether the library has changed', async () => {
    await getProviderStatus('u', 'zotero')
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000)
    expect(await getProviderStatus('u', 'zotero')).toEqual(OK)
    expect(fake.countItems).toHaveBeenCalledTimes(2)
    expect(fake.countItems.mock.calls[1][2].version).toBe(7)
    expect(fake.getKey).toHaveBeenCalledTimes(1)
  })

  it('tells a deleted key from one that may not read the library', async () => {
    fake.countItems.mockRejectedValue(refused())
    fake.getKey.mockResolvedValueOnce({ username: 'ada', canReadLibrary: false })
    expect(await getProviderStatus('u', 'zotero')).toEqual({
      linked: true,
      state: 'no_library_access',
      username: 'ada',
      itemCount: undefined,
    })
    fake.getKey.mockRejectedValueOnce(refused())
    const status = await getProviderStatus('u', 'zotero', { force: true })
    expect(status.state).toBe('relink')
  })

  describe('when a search leaves out the personal library', () => {
    beforeEach(() => {
      fake.settings = {
        disablePersonalLibrary: true,
        groups: [{ id: '5' }, { id: '6' }],
      }
    })

    const refuseGroups = (...ids) =>
      fake.countItems.mockImplementation(async (account, { libraryId }) => {
        if (ids.includes(libraryId)) throw refused()
        return { total: 42, version: 7 }
      })

    it('is not fine when no group can be read', async () => {
      refuseGroups('5', '6')
      const status = await getProviderStatus('u', 'zotero')
      expect(status).toMatchObject({
        state: 'no_library_access',
        username: 'ada',
      })
      // and searches stay refused
      await searchProvider('u', 'zotero', 'deep').catch(() => {})
      expect((await getProviderStatus('u', 'zotero')).state).toBe(
        'no_library_access'
      )
    })

    it('is fine when one of the groups can be read', async () => {
      refuseGroups('5')
      expect(await getProviderStatus('u', 'zotero')).toEqual(OK)
    })

    it('does not look at the groups when searches are turned off', async () => {
      fake.settings.enabled = false
      refuseGroups('5', '6')
      expect(await getProviderStatus('u', 'zotero')).toEqual(OK)
    })
  })

  it('does not call an account fine that a search was refused for', async () => {
    await getProviderStatus('u', 'zotero')
    await searchProvider('u', 'zotero', 'deep').catch(() => {})
    fake.countItems.mockRejectedValue(refused())
    fake.getKey.mockRejectedValue(refused())
    expect((await getProviderStatus('u', 'zotero')).state).toBe('relink')
  })

  it('does not keep a failure that passes', async () => {
    fake.countItems.mockRejectedValueOnce(new ProviderError('rate_limited'))
    expect((await getProviderStatus('u', 'zotero')).state).toBe('rate_limited')
    fake.countItems.mockRejectedValueOnce(new ProviderError('not_found'))
    expect((await getProviderStatus('u', 'zotero')).state).toBe(
      'provider_error'
    )
    expect(await getProviderStatus('u', 'zotero')).toEqual(OK)
  })

  it('says when the account is not linked any more', async () => {
    fake.linked = false
    expect(await getProviderStatus('u', 'zotero')).toEqual({ linked: false })
  })

  it('asks Mendeley for the size once in 10 minutes, and once for the name', async () => {
    expect(await getProviderStatus('u', 'mendeley')).toEqual(OK)
    expect(await getProviderStatus('u', 'mendeley')).toEqual(OK)
    expect(fake.countDocuments).toHaveBeenCalledTimes(1)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000)
    fake.countDocuments.mockResolvedValueOnce(43)
    expect(await getProviderStatus('u', 'mendeley')).toEqual({
      ...OK,
      itemCount: 43,
    })
    expect(fake.countDocuments).toHaveBeenCalledTimes(2)
    expect(fake.getAccountName).toHaveBeenCalledTimes(1)
  })

  it('says when Mendeley refuses the account, with a single request', async () => {
    fake.countDocuments.mockRejectedValueOnce(refused())
    expect((await getProviderStatus('u', 'mendeley')).state).toBe('relink')
    expect(fake.getAccountName).not.toHaveBeenCalled()
  })
})
