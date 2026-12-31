import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  cache: new Map(),
  ace: {},
  searchItems: null,
  searchDocuments: null,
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
  db: { users: { findOne: async () => ({ ace: fake.ace }) } },
  ObjectId: class {},
}))
vi.mock('../../../app/src/ZoteroClient.mjs', () => ({
  getAccount: async userId => ({ userId, accountId: '1' }),
  isLibraryId: () => true,
  searchItems: (...args) => fake.searchItems(...args),
}))
vi.mock('../../../app/src/MendeleyClient.mjs', () => ({
  getAccount: async userId => ({ userId, accountId: 'm' }),
  searchDocuments: (...args) => fake.searchDocuments(...args),
}))

const { dropSearchCache, noteZoteroVersion, searchProvider } = await import(
  '../../../app/src/ReferencesSearch.mjs'
)

const { ProviderError } = await import('../../../app/src/ProviderError.mjs')

const item = (key, data = {}) => ({
  key,
  data: { itemType: 'book', title: key, ...data },
})

describe('searchProvider', () => {
  beforeEach(() => {
    fake.cache.clear()
    fake.ace = {}
    fake.searchItems = vi.fn(async () => ({ data: [], version: 1 }))
    fake.searchDocuments = vi.fn(async () => [
      {
        id: 'd1',
        type: 'journal',
        title: 'Deep learning',
        authors: [{ first_name: 'Yann', last_name: 'LeCun' }],
        year: 2015,
      },
      {
        id: 'd2',
        type: 'journal',
        title: 'Other',
        authors: [{ first_name: 'Yann', last_name: 'LeCun' }],
        year: 2015,
      },
    ])
  })

  it('returns Mendeley documents as entries with unique keys', async () => {
    const { hits } = await searchProvider('u', 'mendeley', 'deep')
    expect(hits.map(({ key }) => key)).toEqual(['LeCun2015', 'LeCun2015a'])
    // Only what the list shows
    expect(hits[0]).toEqual({
      source: 'mendeley',
      id: 'd1',
      key: 'LeCun2015',
      fields: {
        title: 'Deep learning',
        author: 'LeCun, Yann',
        journal: '',
        year: '2015',
        doi: '',
      },
    })
    expect(fake.searchItems).not.toHaveBeenCalled()
  })

  it('answers the same search from the cache', async () => {
    const first = await searchProvider('u', 'mendeley', 'deep')
    expect(await searchProvider('u', 'mendeley', 'Deep ')).toEqual(first)
    expect(fake.searchDocuments).toHaveBeenCalledTimes(1)
  })

  it('does not search an account switched off in the settings', async () => {
    fake.ace = { mendeley: { enabled: false } }
    expect(await searchProvider('u', 'mendeley', 'deep')).toEqual({ hits: [] })
    expect(fake.searchDocuments).not.toHaveBeenCalled()
  })

  it('searches the ticked Zotero libraries', async () => {
    fake.ace = { zotero: { groups: [{ id: '42' }] } }
    fake.searchItems = vi.fn(async (account, { libraryId }) => ({
      data: [item('ITEM', { citationKey: `z${libraryId}` })],
      version: 1,
    }))
    const { hits } = await searchProvider('u', 'zotero', 'deep')
    expect(hits.map(({ key }) => key)).toEqual(['z1', 'z42'])
    expect(hits.map(({ id }) => id)).toEqual(['user/1/ITEM', 'group/42/ITEM'])
    expect(fake.searchDocuments).not.toHaveBeenCalled()
  })

  it('searches the personal library when none is ticked', async () => {
    fake.ace = { zotero: { disablePersonalLibrary: true, groups: [] } }
    fake.searchItems = vi.fn(async () => ({
      data: [item('ITEM')],
      version: 1,
      complete: true,
    }))
    const { hits } = await searchProvider('u', 'zotero', 'deep')
    expect(hits.map(({ id }) => id)).toEqual(['user/1/ITEM'])

    // Not when a group is
    fake.ace.zotero.groups = [{ id: '42' }]
    const group = await searchProvider('u', 'zotero', 'deep')
    expect(group.hits.map(({ id }) => id)).toEqual(['group/42/ITEM'])
  })

  it('drops Zotero results when a search finds a newer library version', async () => {
    let version = 5
    fake.searchItems = vi.fn(async () => ({ data: [], version }))
    const before = await searchProvider('u', 'zotero', 'deep')
    await searchProvider('u', 'mendeley', 'deep')
    await searchProvider('u', 'zotero', 'deep')
    expect(fake.searchItems).toHaveBeenCalledTimes(1)

    version = 6
    const after = await searchProvider('u', 'zotero', 'other')
    expect(after.cacheVersion).not.toBe(before.cacheVersion)
    await searchProvider('u', 'zotero', 'deep')
    expect(fake.searchItems).toHaveBeenCalledTimes(3)
    // Mendeley's results only expire
    await searchProvider('u', 'mendeley', 'deep')
    expect(fake.searchDocuments).toHaveBeenCalledTimes(1)
  })

  it('keeps results that Zotero says have not changed', async () => {
    fake.searchItems = vi.fn(async (account, library, query, { version }) =>
      version === undefined
        ? { data: [item('ITEM')], version: 5, complete: true }
        : { notModified: true, version: 5 }
    )
    const before = await searchProvider('u', 'zotero', 'deep')
    expect(before.complete).toBe(true)
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000)
    const after = await searchProvider('u', 'zotero', 'deep')
    expect(after).toEqual(before)
    expect(fake.searchItems.mock.calls[1][3].version).toBe(5)
    // Fresh again
    await searchProvider('u', 'zotero', 'deep')
    expect(fake.searchItems).toHaveBeenCalledTimes(2)
    now.mockRestore()
  })

  it('searches again once a sync has seen a newer version', async () => {
    fake.searchItems = vi.fn(async () => ({ data: [], version: 5 }))
    await searchProvider('u', 'zotero', 'deep')
    await noteZoteroVersion(
      { userId: 'u', accountId: '1' },
      { libraryType: 'user', libraryId: '1' },
      6
    )
    await searchProvider('u', 'zotero', 'deep')
    expect(fake.searchItems).toHaveBeenCalledTimes(2)
  })

  it('never uses results from before a drop again, even once its marker has expired', async () => {
    const marker = 'references:search:generation:mendeley:u'
    for (let i = 0; i < 3; i++) {
      await dropSearchCache('u', 'mendeley')
      await searchProvider('u', 'mendeley', 'deep')
      fake.cache.delete(marker)
    }
    expect(fake.searchDocuments).toHaveBeenCalledTimes(3)
  })

  it('shares one request between searches for the same thing', async () => {
    await Promise.all([
      searchProvider('u', 'mendeley', 'deep'),
      searchProvider('u', 'mendeley', 'Deep'),
    ])
    expect(fake.searchDocuments).toHaveBeenCalledTimes(1)
  })

  it('shows the libraries that answer when a group cannot be read', async () => {
    fake.ace = { zotero: { groups: [{ id: '42' }] } }
    fake.searchItems = vi.fn(async (account, { libraryId }) => {
      if (libraryId === '42') throw new Error('refused')
      return { data: [item('ITEM')], version: 1, complete: true }
    })
    const { hits, complete } = await searchProvider('u', 'zotero', 'deep')
    expect(hits).toHaveLength(1)
    expect(complete).toBe(false)
  })

  it('gives up after 8 seconds', async () => {
    const controller = new AbortController()
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(controller.signal)
    fake.searchDocuments = (account, query, signal) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason))
        controller.abort()
      })
    const error = await searchProvider('u', 'mendeley', 'deep').catch(e => e)
    expect(error.code).toBe('timeout')
    expect(timeout).toHaveBeenCalledWith(8000)
    timeout.mockRestore()
  })

  it('drops one provider at a time', async () => {
    await searchProvider('u', 'mendeley', 'deep')
    await dropSearchCache('u', 'zotero')
    await searchProvider('u', 'mendeley', 'deep')
    expect(fake.searchDocuments).toHaveBeenCalledTimes(1)
    await dropSearchCache('u', 'mendeley')
    await searchProvider('u', 'mendeley', 'deep')
    expect(fake.searchDocuments).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['Knuth, 1986', 'knuth 1986'],
    ['Attention: is all (you) need?', 'attention is all you need'],
    ['knuth1986', 'knuth 1986'],
    ['lecun_deep_2015', 'lecun deep 2015'],
    ['vedantamHiddenBrain2015', 'vedantam hidden brain 2015'],
    ['Nguyễn đồ thị', 'nguyễn đồ thị'],
  ])('asks Zotero for the words of %s', async (query, words) => {
    await searchProvider('u', 'zotero', query)
    expect(fake.searchItems.mock.calls[0][2]).toBe(words)
  })

  it('does not ask again after Zotero refused the key, until it is linked again', async () => {
    fake.searchItems = vi.fn(async () => {
      throw new ProviderError('relink', 'refused', { status: 403 })
    })
    for (const query of ['deep', 'deep l', 'deep learning']) {
      const error = await searchProvider('u', 'zotero', query).catch(e => e)
      expect(error.code).toBe('relink')
    }
    expect(fake.searchItems).toHaveBeenCalledTimes(1)
    await dropSearchCache('u', 'zotero')
    await searchProvider('u', 'zotero', 'deep').catch(() => {})
    expect(fake.searchItems).toHaveBeenCalledTimes(2)
  })

  it('searches nothing below 2 characters', async () => {
    expect(await searchProvider('u', 'zotero', ' d ')).toEqual({ hits: [] })
    expect(fake.searchItems).not.toHaveBeenCalled()
  })
})
