import { beforeEach, describe, expect, it, vi } from 'vitest'

const rejection = promise =>
  promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    err => err
  )

const fake = vi.hoisted(() => {
  let counter = 0
  class ObjectId {
    static isValid() {
      return true
    }

    constructor(value) {
      this.value = value === undefined ? `id${++counter}` : String(value)
    }
    toString() {
      return this.value
    }
  }
  const same = (a, b) => String(a) === String(b)

  function matches(doc, filter) {
    return Object.entries(filter).every(([field, condition]) => {
      if (field === '$and') return condition.every(f => matches(doc, f))
      if (field === '$or') return condition.some(f => matches(doc, f))
      const value = field.split('.').reduce((o, k) => o?.[k], doc)
      if (condition?.$regex) return new RegExp(condition.$regex).test(value)
      if (condition && typeof condition === 'object' && !(condition instanceof ObjectId)) {
        if ('$exists' in condition) return (value !== undefined) === condition.$exists
        if ('$in' in condition) return condition.$in.some(v => same(v, value))
        if ('$ne' in condition) return !same(condition.$ne, value)
      }
      return same(condition, value)
    })
  }

  const docs = []
  const collection = {
    find(filter = {}, { projection = {} } = {}) {
      const found = docs.filter(doc => matches(doc, filter)).map(doc => ({ ...doc }))
      for (const [field, shown] of Object.entries(projection)) {
        if (shown === 0) found.forEach(doc => delete doc[field])
      }
      const cursor = {
        sort: () => cursor,
        limit: n => ({ toArray: async () => found.slice(0, n) }),
        toArray: async () => found,
      }
      return cursor
    },
    async insertMany(list) {
      const insertedIds = {}
      list.forEach((doc, i) => {
        const _id = new ObjectId()
        docs.push({ ...doc, _id })
        insertedIds[i] = _id
      })
      return { insertedIds }
    },
    async updateOne(filter, update) {
      const doc = docs.find(d => matches(d, filter))
      if (doc) {
        Object.assign(doc, update.$set ?? {})
        for (const key of Object.keys(update.$unset ?? {})) delete doc[key]
      }
      return { modifiedCount: doc ? 1 : 0 }
    },
    async updateMany(filter, update) {
      let modifiedCount = 0
      for (const doc of docs.filter(d => matches(d, filter))) {
        Object.assign(doc, update.$set ?? {})
        for (const key of Object.keys(update.$unset ?? {})) delete doc[key]
        modifiedCount++
      }
      return { modifiedCount }
    },
    async countDocuments(filter) {
      return docs.filter(doc => matches(doc, filter)).length
    },
    async deleteMany(filter) {
      const before = docs.length
      for (let i = docs.length - 1; i >= 0; i--) {
        if (matches(docs[i], filter)) docs.splice(i, 1)
      }
      return { deletedCount: before - docs.length }
    },
  }
  return { ObjectId, docs, collection, matches }
})

const lock = vi.hoisted(() => ({ held: [] }))
vi.mock('../../../../../app/src/infrastructure/LockManager.mjs', () => ({
  default: {
    promises: {
      runWithLock: async (namespace, id, task) => {
        lock.held.push([namespace, id])
        return await task()
      },
    },
  },
}))

vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  ObjectId: fake.ObjectId,
  db: { libraryReferences: fake.collection },
}))

vi.mock('../../../app/src/LibraryModels.mjs', () => ({
  getUsedBytes: async (userId, { except } = {}) =>
    fake.docs
      .filter(
        doc =>
          String(doc.userId) === String(userId) &&
          !('trashedAt' in doc) &&
          !(except && doc.sources?.[except])
      )
      .reduce((sum, doc) => sum + (doc.size ?? 0), 0),
}))

const LibraryManager = await import('../../../app/src/LibraryManager.mjs')
const USER = 'user-1'
const LIMIT = 10 * 1024 * 1024

async function seedSynced(key) {
  await fake.collection.insertMany([
    {
      userId: new fake.ObjectId(USER),
      type: 'article',
      key,
      fields: [{ name: 'title', value: 'Synced' }],
      sources: { zotero: { libraryType: 'user', libraryId: '1', itemKey: 'A', collections: [] } },
      size: 50,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ])
  return fake.docs.find(doc => doc.key === key)._id
}

describe('My Library store', () => {
  beforeEach(() => {
    fake.docs.length = 0
  })

  it('generates unique keys for blank keys and keeps given ones', async () => {
    const [first, second, third] = await LibraryManager.addEntries(
      USER,
      [
        { type: 'book', key: '', fields: { author: 'Doe, J', year: '1994' } },
        { type: 'book', key: '', fields: { author: 'Doe, J', year: '1994' } },
        { type: 'book', key: 'Doe1994', fields: { title: 'Other' } },
      ],
      { limitBytes: LIMIT }
    )
    expect(first.key).toBe('Doe1994')
    expect(second.key).toBe('Doe1994a')
    // A duplicate is warned about in the list, not renamed
    expect(third.key).toBe('Doe1994')
  })

  it('makes a clashing generated key longer before suffixing it', async () => {
    const paper = {
      type: 'article',
      key: '',
      fields: {
        author: 'Vaswani, Ashish',
        title: 'Attention Is All You Need',
        journal: 'Advances in Neural Information Processing Systems',
        year: '2017',
      },
    }
    const added = await LibraryManager.addEntries(
      USER,
      [{ ...paper, key: 'Vaswani2017' }, paper, paper, paper],
      { limitBytes: LIMIT }
    )
    expect(added.map(entry => entry.key)).toEqual([
      'Vaswani2017',
      'Vaswani2017_Attention',
      'Vaswani2017_Attention_Advances',
      'Vaswani2017_Attention_Advancesa',
    ])
  })

  it('finds the same paper by DOI or by author, title and year', async () => {
    await LibraryManager.addEntries(
      USER,
      [
        { type: 'misc', key: 'd', fields: { doi: '10.1/ABC', title: 'One' } },
        {
          type: 'misc',
          key: 'a',
          fields: { author: 'Doe, Jane', title: 'Deep {Learning}', year: '2015' },
        },
        { type: 'misc', key: 't', fields: { doi: '10.1/gone' } },
      ],
      { limitBytes: LIMIT }
    )
    await LibraryManager.trashEntries(USER, [String(fake.docs[2]._id)])
    const found = await LibraryManager.findMatchingReferences(USER, [
      { fields: { doi: 'https://doi.org/10.1/abc' } },
      { fields: { author: 'J. Doe', title: 'Deep learning!', date: '2015-05' } },
      { fields: { author: 'Doe, Jane', title: 'Deep learning', year: '2016' } },
      { fields: { doi: '10.1/gone' } },
      { fields: {} },
    ])
    expect(found).toEqual([true, true, false, false, false])
  })

  it('saves an edit to a key that another entry has', async () => {
    const [, entry] = await LibraryManager.addEntries(
      USER,
      [
        { type: 'misc', key: 'k1', fields: { title: 'One' } },
        { type: 'misc', key: 'k2', fields: { title: 'Two' } },
      ],
      { limitBytes: LIMIT }
    )
    const edited = await LibraryManager.updateEntry(
      USER,
      entry.id,
      { type: 'misc', key: 'k1', fields: { title: 'Two' } },
      { limitBytes: LIMIT }
    )
    expect(edited.key).toBe('k1')
  })

  it('refuses to edit, trash or delete synced entries', async () => {
    const id = String(await seedSynced('zot1'))
    const entry = { type: 'article', key: 'zot1', fields: { title: 'Edited' } }
    expect(
      await rejection(
        LibraryManager.updateEntry(USER, id, entry, { limitBytes: LIMIT })
      )
    ).toMatchObject({ code: 'read_only' })
    expect(await rejection(LibraryManager.trashEntries(USER, [id]))).toMatchObject({
      code: 'read_only',
    })
    expect(await rejection(LibraryManager.deleteEntries(USER, [id]))).toMatchObject({
      code: 'read_only',
    })
  })

  it('moves to trash, lists the trash and restores without losing the key', async () => {
    const [entry] = await LibraryManager.addEntries(
      USER,
      [{ type: 'misc', key: 'k1', fields: { title: 'One' } }],
      { limitBytes: LIMIT }
    )
    await LibraryManager.trashEntries(USER, [entry.id])
    expect((await LibraryManager.listEntries(USER)).entries.length).toBe(0)
    const { entries: trashed } = await LibraryManager.listEntries(USER, { trashed: true })
    expect(trashed.map(e => e.key)).toEqual(['k1'])
    expect(await LibraryManager.countTrashed(USER)).toBe(1)

    // A new entry takes the key while the first one is in the trash
    await LibraryManager.addEntries(
      USER,
      [{ type: 'misc', key: 'k1', fields: { title: 'Two' } }],
      { limitBytes: LIMIT }
    )
    await LibraryManager.restoreEntries(USER, [entry.id], { limitBytes: LIMIT })
    const keys = (await LibraryManager.listEntries(USER)).entries.map(e => e.key)
    expect(keys).toEqual(['k1', 'k1'])
    expect(await LibraryManager.countTrashed(USER)).toBe(0)
  })

  it('holds the lock of the user, shared by all web processes, while it adds', async () => {
    lock.held.length = 0
    await LibraryManager.addEntries(
      USER,
      [{ type: 'misc', key: 'e1', fields: { note: 'x' } }],
      { limitBytes: LIMIT }
    )
    expect(lock.held).toEqual([['library-write', USER]])
  })

  it('allows an edit that does not grow the entry when over the cap', async () => {
    const [entry] = await LibraryManager.addEntries(
      USER,
      [{ type: 'misc', key: 'e1', fields: { note: 'x'.repeat(500) } }],
      { limitBytes: LIMIT }
    )
    const shorter = { type: 'misc', key: 'e1', fields: { note: 'short' } }
    const edited = await LibraryManager.updateEntry(USER, entry.id, shorter, {
      limitBytes: 100,
    })
    expect(edited.key).toBe('e1')
    const longer = { type: 'misc', key: 'e1', fields: { note: 'y'.repeat(800) } }
    const error = await LibraryManager.updateEntry(USER, entry.id, longer, {
      limitBytes: 100,
    }).catch(err => err)
    expect(error.code).toBe('library_size_limit_reached')
  })

  it('does not restore past the Library size cap', async () => {
    const [entry] = await LibraryManager.addEntries(
      USER,
      [{ type: 'misc', key: 'big', fields: { note: 'x'.repeat(500) } }],
      { limitBytes: LIMIT }
    )
    await LibraryManager.trashEntries(USER, [entry.id])
    const error = await LibraryManager.restoreEntries(USER, [entry.id], {
      limitBytes: 100,
    }).catch(err => err)
    expect(error.code).toBe('library_size_limit_reached')
  })

  it('gives the bytes used outside the trash with either list', async () => {
    const [one, two] = await LibraryManager.addEntries(
      USER,
      [
        { type: 'misc', key: 'one', fields: { title: 'One' } },
        { type: 'misc', key: 'two', fields: { title: 'Two, longer' } },
      ],
      { limitBytes: LIMIT }
    )
    await seedSynced('synced')
    // Stored without a size: counts as nothing, as in the aggregate
    delete fake.docs.find(doc => String(doc._id) === two.id).size
    await LibraryManager.trashEntries(USER, [one.id])
    const live = await LibraryManager.listEntries(USER)
    const trash = await LibraryManager.listEntries(USER, { trashed: true })
    expect(live.entries).toHaveLength(2)
    expect(live.entries.find(e => e.key === 'synced').source).toBe('zotero')
    expect(live.usedBytes).toBe(50)
    expect(trash.usedBytes).toBe(50)
  })

  it('searches every word across key, author, title, journal and year', async () => {
    await LibraryManager.addEntries(
      USER,
      [
        {
          type: 'article',
          key: 'Muller2020',
          fields: {
            author: '{M\\"uller}, Anna',
            title: 'Graphs {and} trees',
            journal: 'Nature',
            year: '2020',
          },
        },
        {
          type: 'article',
          key: 'Other2019',
          fields: { author: 'Smith, J', title: 'Trees', year: '2019' },
        },
      ],
      { limitBytes: LIMIT }
    )
    const hits = await LibraryManager.searchLibrary(USER, 'MULLER trees 2020')
    expect(hits.map(hit => hit.key)).toEqual(['Muller2020'])
    // Only what the list shows; the entry is loaded when it is picked
    expect(Object.keys(hits[0]).sort()).toEqual(['fields', 'id', 'key', 'source'])
    expect(await LibraryManager.getEntry(USER, hits[0].id)).toMatchObject({
      type: 'article',
      key: 'Muller2020',
    })
    const other = LibraryManager.getEntry('0'.repeat(24), hits[0].id)
    expect((await other.catch(err => err)).code).toBe('not_found')
    expect(await LibraryManager.searchLibrary(USER, 'trees')).toHaveLength(2)
  })

  it('lists entries for an empty search, so citing can offer them', async () => {
    const [, trashed] = await LibraryManager.addEntries(
      USER,
      [
        { type: 'misc', key: 'one', fields: { title: 'One' } },
        { type: 'misc', key: 'two', fields: { title: 'Two' } },
      ],
      { limitBytes: LIMIT }
    )
    await LibraryManager.trashEntries(USER, [trashed.id])
    const hits = await LibraryManager.searchLibrary(USER, ' ')
    expect(hits.map(hit => hit.key)).toEqual(['one'])
  })

  it('leaves trashed entries out of search', async () => {
    const [entry] = await LibraryManager.addEntries(
      USER,
      [{ type: 'misc', key: 'gone', fields: { title: 'Quantum' } }],
      { limitBytes: LIMIT }
    )
    await LibraryManager.trashEntries(USER, [entry.id])
    expect(await LibraryManager.searchLibrary(USER, 'quantum')).toEqual([])
  })
})
