import { beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'

const zotero = vi.hoisted(() => ({
  getItemVersions: null,
  getDeletedItems: null,
  getItems: null,
  getAccount: null,
}))

vi.mock('../../../app/src/ZoteroClient.mjs', () => ({
  getItemVersions: (...args) => zotero.getItemVersions(...args),
  getDeletedItems: (...args) => zotero.getDeletedItems(...args),
  getItems: (...args) => zotero.getItems(...args),
  getAccount: (...args) => zotero.getAccount(...args),
}))
const mendeley = vi.hoisted(() => ({ getDocuments: null, getDocument: null }))
vi.mock('../../../app/src/MendeleyClient.mjs', () => ({
  getDocuments: (...args) => mendeley.getDocuments(...args),
  getDocument: (...args) => mendeley.getDocument(...args),
  getRemovedIds: async () => [],
}))
vi.mock('../../../app/src/ReferencesSearch.mjs', () => ({
  noteZoteroVersion: vi.fn(),
}))
vi.mock('../../../app/src/ReferencesAccess.mjs', () => ({
  PROVIDERS: ['zotero', 'mendeley'],
  getAccess: vi.fn(),
}))
vi.mock('../../../app/src/LibraryModels.mjs', () => ({ getUsedBytes: vi.fn() }))
const db = vi.hoisted(() => ({ libraryReferences: {} }))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db,
  ObjectId: class {
    constructor(id) {
      this.id = id
    }
  },
}))

const { applyPlan, planMendeley, planZotero, requestSync, setSyncedLibraries } = await import(
  '../../../app/src/ReferencesSyncManager.mjs'
)

const { getAccess } = await import('../../../app/src/ReferencesAccess.mjs')
const { getUsedBytes } = await import('../../../app/src/LibraryModels.mjs')

const state = (extra = {}) => ({
  libraryType: 'user',
  libraryId: '1',
  collections: [],
  cursor: 10,
  changed: false,
  ...extra,
})
// Stored with the provider's key, as a sync stores them now
const storedItems = (...ids) =>
  new Map(
    ids.map(id => [id, { _id: id, key: id, citeKey: id, size: 1, collections: [] }])
  )
const ids = plan => [...plan.wanted].sort()

// The library as Zotero would answer: item versions, and keys by collection
function library({ version, items, collections = {}, trash = {}, deleted = [] }) {
  zotero.getItemVersions = vi.fn(async (account, lib, options = {}) => {
    if (options.version === version) return { notModified: true, version }
    if (options.collectionId) {
      const keys = collections[options.collectionId] ?? []
      return {
        data: Object.fromEntries(keys.map(key => [key, items[key]])),
        version,
      }
    }
    const source = options.trash ? trash : items
    const data = Object.fromEntries(
      Object.entries(source).filter(([, v]) => v > (options.since ?? 0))
    )
    return { data, version }
  })
  zotero.getDeletedItems = vi.fn(async () => deleted)
  zotero.getItems = vi.fn(async (account, lib, keys) =>
    keys.map(key => ({
      key,
      data: {},
      biblatex: `@article{${key}, title = {T}}`,
    }))
  )
}

describe('requestSync', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.librarySyncStates = { find: vi.fn(() => ({ toArray: async () => [] })) }
  })

  it('leaves the access check to its caller', async () => {
    expect(await requestSync('u1')).toEqual({ queued: false })
    expect(db.librarySyncStates.find).toHaveBeenCalledTimes(1)
    expect(getAccess).not.toHaveBeenCalled()
  })

  it('counts what the user added while the changes were listed', async () => {
    let added = 0
    db.librarySyncStates = {
      find: vi.fn(() => ({
        toArray: async () => [state({ _id: 's1', cursor: null })],
      })),
      findOne: vi.fn(async () => ({})),
      updateOne: vi.fn(),
    }
    db.librarySyncJobs = {
      insertOne: vi.fn(),
      updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
    }
    db.libraryReferences.find = vi.fn(() => ({
      project: () => ({ toArray: async () => [] }),
    }))
    db.libraryReferences.bulkWrite = vi.fn()
    Settings.references = { syncIntervalMinutes: 60 }
    getAccess.mockResolvedValue({
      librarySync: true,
      librarySizeBytes: 1000,
      providers: { zotero: true },
    })
    getUsedBytes.mockImplementation(async () => added)
    zotero.getAccount = vi.fn(async () => ({ accountId: '1' }))
    library({ version: 10, items: { A: 1 } })
    const list = zotero.getItemVersions
    zotero.getItemVersions = vi.fn(async (...args) => {
      added = 1000
      return await list(...args)
    })

    await requestSync('u1')
    await vi.waitFor(() =>
      expect(db.librarySyncStates.updateOne).toHaveBeenCalledWith(
        expect.anything(),
        { $set: expect.objectContaining({ error: 'library_full' }) }
      )
    )
    expect(db.libraryReferences.bulkWrite).not.toHaveBeenCalled()
    getUsedBytes.mockReset()
  })

  it('is not reached from the settings when the access is gone', async () => {
    zotero.getAccount = vi.fn(async () => ({ accountId: '1' }))
    getAccess.mockResolvedValue({ librarySync: false })
    expect(await setSyncedLibraries('u1', 'zotero', [])).toEqual({
      queued: false,
    })
    // Only the read of the saved libraries
    expect(db.librarySyncStates.find).toHaveBeenCalledTimes(1)
  })
})

describe('planZotero', () => {
  beforeEach(() => vi.clearAllMocks())

  it('downloads everything the first time', async () => {
    library({ version: 10, items: { A: 1, B: 9 } })
    const plan = await planZotero({}, state({ cursor: null }), storedItems())
    expect(ids(plan)).toEqual(['A', 'B'])
    expect(plan.cursor).toBe(10)
    // Nothing is downloaded until it is stored
    expect(zotero.getItems).not.toHaveBeenCalled()
    expect((await plan.load(['A'])).map(({ id }) => id)).toEqual(['A'])
  })

  it('downloads nothing when the library did not change', async () => {
    library({ version: 10, items: { A: 1 } })
    const plan = await planZotero({}, state(), storedItems('A'))
    expect(plan).toMatchObject({ wanted: [], removed: [], cursor: 10 })
    expect(zotero.getItems).not.toHaveBeenCalled()
  })

  it('updates changed items, and removes deleted and trashed ones', async () => {
    library({
      version: 12,
      items: { A: 1, B: 12, C: 11 },
      trash: { D: 12 },
      deleted: ['E'],
    })
    const plan = await planZotero(
      {},
      state(),
      storedItems('A', 'B', 'D', 'E')
    )
    expect(ids(plan)).toEqual(['B', 'C'])
    expect(plan.removed.sort()).toEqual(['D', 'E'])
    expect(plan.cursor).toBe(12)
  })

  it('removes items moved out of the ticked collections', async () => {
    library({
      version: 11,
      items: { A: 1, B: 11 },
      collections: { C1: ['A'] },
    })
    const plan = await planZotero(
      {},
      state({ collections: [{ id: 'C1' }] }),
      storedItems('A', 'B')
    )
    expect(ids(plan)).toEqual([])
    expect(plan.removed).toEqual(['B'])
  })

  it("downloads again stored entries without Zotero's key, even when nothing changed", async () => {
    library({ version: 10, items: { A: 1, B: 1, C: 1 } })
    const stored = storedItems('A', 'B', 'C')
    // Stored by an older version: no key from Zotero, or one of its own
    stored.set('B', { ...stored.get('B'), citeKey: '' })
    stored.set('C', { ...stored.get('C'), key: 'C2020', collections: ['K'] })
    const plan = await planZotero({}, state({ collections: [{ id: 'K' }] }), stored)
    expect(plan).toMatchObject({ removed: [], cursor: 10 })
    expect(ids(plan)).toEqual(['B', 'C'])
    // They stay in their collections
    expect(plan.membership.get('C')).toEqual(['K'])
  })

  it('does not download again an entry that is being removed', async () => {
    library({ version: 12, items: { A: 1, B: 12 }, deleted: ['C'] })
    const stored = storedItems('A', 'C')
    stored.set('A', { ...stored.get('A'), citeKey: '' })
    stored.set('C', { ...stored.get('C'), citeKey: '' })
    const plan = await planZotero({}, state(), stored)
    expect(ids(plan)).toEqual(['A', 'B'])
    expect(plan.removed).toEqual(['C'])
  })

  it('applies a changed selection even when the library did not change', async () => {
    library({
      version: 10,
      items: { A: 1, B: 2, C: 3 },
      collections: { C1: ['A', 'B'], C2: ['B', 'C'] },
    })
    const plan = await planZotero(
      {},
      state({ changed: true, collections: [{ id: 'C1' }, { id: 'C2' }] }),
      storedItems('A')
    )
    expect(ids(plan)).toEqual(['B', 'C'])
    expect(plan.membership.get('B')).toEqual(['C1', 'C2'])
  })
})

describe('applyPlan', () => {
  const entry = id => ({
    id,
    entry: { type: 'article', key: id, fields: [{ name: 'title', value: 'T' }] },
  })
  // Bytes of one entry above as stored BibTeX
  let size
  let written

  beforeEach(async () => {
    written = []
    db.libraryReferences.bulkWrite = vi.fn(async ops => written.push(...ops))
    db.libraryReferences.deleteMany = vi.fn()
    const probe = { usedBytes: 0, limitBytes: Infinity }
    await applyPlan(plan(['A']), new Set(), probe)
    size = probe.usedBytes
    written = []
  })

  const plan = (wanted, extra = {}) => ({
    state: { ...state(), userId: 'u', provider: 'zotero' },
    stored: new Map(),
    wanted,
    load: vi.fn(async ids => ids.map(entry)),
    removed: [],
    membership: null,
    ...extra,
  })

  it('stores entries until the next one would go over the limit', async () => {
    const space = { usedBytes: 0, limitBytes: size * 2 + 1 }
    const complete = await applyPlan(plan(['A', 'B', 'C']), new Set(), space)
    expect(complete).toBe(false)
    expect(written).toHaveLength(2)
    expect(space.usedBytes).toBe(size * 2)
  })

  it('stops fetching once the Library is full', async () => {
    const wanted = Array.from({ length: 120 }, (_, i) => `K${i}`)
    const synced = plan(wanted)
    const space = { usedBytes: 0, limitBytes: size }
    expect(await applyPlan(synced, new Set(), space)).toBe(false)
    expect(synced.load).toHaveBeenCalledTimes(1)
  })

  it('counts what the user added by hand while it was running', async () => {
    const wanted = Array.from({ length: 120 }, (_, i) => `K${i}`)
    const synced = plan(wanted)
    const limitBytes = size * 200
    getUsedBytes.mockResolvedValueOnce(limitBytes)
    expect(
      await applyPlan(synced, new Set(), { usedBytes: 0, limitBytes })
    ).toBe(false)
    expect(getUsedBytes).toHaveBeenCalledWith('u')
    expect(written).toHaveLength(50)
  })

  it('frees the space of removed entries first', async () => {
    const stored = new Map([['OLD', { _id: 1, key: 'OLD', size }]])
    const space = { usedBytes: size, limitBytes: size }
    const complete = await applyPlan(
      plan(['A'], { stored, removed: ['OLD'] }),
      new Set(['OLD']),
      space
    )
    expect(complete).toBe(true)
    expect(db.libraryReferences.deleteMany).toHaveBeenCalled()
    expect(written).toHaveLength(1)
  })

  it("keeps the provider's key when another entry has it", async () => {
    await applyPlan(plan(['A']), new Set(['A']), {
      usedBytes: 0,
      limitBytes: Infinity,
    })
    expect(written[0].updateOne.update.$set.key).toBe('A')
  })

  it("replaces a key of its own by the provider's", async () => {
    const stored = new Map([
      ['A', { _id: 1, key: 'Vaswani2017', citeKey: '', size, collections: [] }],
    ])
    const load = vi.fn(async () => [
      {
        id: 'A',
        entry: {
          type: 'article',
          key: 'vaswani_attention_2017',
          fields: [{ name: 'title', value: 'T' }],
        },
      },
    ])
    await applyPlan(plan(['A'], { stored, load }), new Set(['Vaswani2017']), {
      usedBytes: 0,
      limitBytes: Infinity,
    })
    expect(written[0].updateOne.update.$set).toMatchObject({
      key: 'vaswani_attention_2017',
      'sources.zotero.citeKey': 'vaswani_attention_2017',
    })
  })

  it('keeps a generated key while the provider has none', async () => {
    const stored = new Map([
      ['A', { _id: 1, key: 'Doe2020_Theory', citeKey: '', size, collections: [] }],
    ])
    const load = vi.fn(async () => [
      { id: 'A', entry: { type: 'article', key: '', fields: [{ name: 'title', value: 'T' }] } },
    ])
    await applyPlan(plan(['A'], { stored, load }), new Set(['Doe2020_Theory']), {
      usedBytes: 0,
      limitBytes: Infinity,
    })
    expect(written[0].updateOne.update.$set.key).toBe('Doe2020_Theory')
  })

  it('keeps updating stored entries that do not grow, even over the limit', async () => {
    const stored = new Map([
      ['A', { _id: 1, key: 'A', citeKey: 'A', size }],
    ])
    const space = { usedBytes: size * 3, limitBytes: size }
    expect(await applyPlan(plan(['A'], { stored }), new Set(['A']), space)).toBe(
      true
    )
    expect(written).toHaveLength(1)
  })
})

describe('planMendeley', () => {
  it("downloads again stored documents whose key is not Mendeley's", async () => {
    mendeley.getDocuments = vi.fn(async () => [])
    mendeley.getDocument = vi.fn(async (account, id) => ({ id, title: id }))
    const stored = new Map([
      ['A', { key: 'Doe2020a', citeKey: 'Doe2020', collections: [] }],
      // Mendeley had no key to give, so downloading it again changes nothing
      ['B', { key: 'Roe1999', citeKey: '', collections: [] }],
      ['C', { key: 'Same', citeKey: 'Same', collections: [] }],
    ])
    const plan = await planMendeley(
      {},
      { ...state(), cursor: '2026-01-01T00:00:00Z' },
      stored
    )
    expect(plan.wanted).toEqual(['A'])
    expect(mendeley.getDocument).toHaveBeenCalledTimes(1)
  })
})
