import { beforeEach, describe, expect, it, vi } from 'vitest'

const HOUR_MS = 60 * 60 * 1000
const USER_ID = 'a'.repeat(24)
const GONE_ID = 'b'.repeat(24)

// The sections under test; the other ones are switched off
const parts = vi.hoisted(() => ({ users: {}, projects: {}, server: {} }))
const off = vi.hoisted(() => key => ({ default: { key, parts: () => ({}) } }))

vi.mock('@overleaf/logger', () => ({ default: { warn: vi.fn() } }))
vi.mock('@overleaf/settings', () => ({ default: {} }))
vi.mock('../../../app/src/stats/OverviewStats.mjs', () => ({
  UserCountStats: off('userCounts').default,
}))
vi.mock('../../../app/src/stats/UserStats.mjs', () => ({
  default: { key: 'users', parts: () => parts.users },
}))
vi.mock('../../../app/src/stats/ProjectStats.mjs', () => ({
  default: { key: 'projects', parts: () => parts.projects },
}))
vi.mock('../../../app/src/stats/ServerStats.mjs', () => ({
  default: { key: 'server', parts: () => parts.server },
}))
vi.mock('../../../app/src/stats/TemplateStats.mjs', () => off('templates'))
vi.mock('../../../app/src/stats/CompileStatsReader.mjs', () => off('compiles'))
vi.mock('../../../app/src/stats/StorageStats.mjs', () => off('storage'))
vi.mock('../../../app/src/stats/AiStats.mjs', () => off('ai'))
vi.mock('../../../app/src/stats/IntegrationStats.mjs', () => off('integrations'))
vi.mock('../../../app/src/stats/CollaborationStats.mjs', () => off('collab'))
vi.mock('../../../app/src/stats/FeatureStats.mjs', () => off('features'))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  READ_PREFERENCE_SECONDARY: 'secondaryPreferred',
  ObjectId: class {
    constructor(id) {
      this.id = id
    }

    toString() {
      return this.id
    }
  },
  db: {
    adminStats: {
      bulkWrite: vi.fn(),
      find: vi.fn(),
      findOne: vi.fn(),
      updateOne: vi.fn(),
    },
    users: { find: vi.fn() },
  },
}))

let db
let addUserEmails
let getLiveSection
let getSection
let getTable
let noteOpening
let refreshSection
let runDueParts
let sectionKeys

/** Opens the page, and waits for the work that this starts */
async function open() {
  noteOpening()
  await runDueParts()
}

// Enough of Mongo for the updates of the stored sections
let docs
const matches = (doc, filter) =>
  Object.entries(filter).every(([key, value]) => {
    if (key === '$or') return value.some(option => matches(doc, option))
    if (value === null) return doc[key] == null
    if (value?.$lt) return doc[key] < value.$lt
    if (value?.$lte) return doc[key] <= value.$lte
    return doc[key] === value
  })

function fakeCollection() {
  db.adminStats.find.mockImplementation(({ _id }) => ({
    toArray: async () =>
      structuredClone(
        [...docs.values()].filter(doc => _id.$in.includes(doc._id))
      ),
  }))
  db.adminStats.findOne.mockImplementation(async ({ _id }) =>
    structuredClone(docs.get(_id) ?? null)
  )
  db.adminStats.updateOne.mockImplementation(async (filter, update, options) => {
    let doc = docs.get(filter._id)
    const matchedCount = doc && matches(doc, filter) ? 1 : 0
    if (!matchedCount) {
      if (!options?.upsert) return { matchedCount: 0, upsertedCount: 0 }
      if (doc) throw Object.assign(new Error('duplicate key'), { code: 11000 })
      doc = { _id: filter._id }
      docs.set(filter._id, doc)
    }
    for (const [path, value] of Object.entries(update.$set ?? {})) {
      const fields = path.split('.')
      const last = fields.pop()
      let target = doc
      for (const field of fields) target = target[field] ??= {}
      target[last] = value
    }
    for (const field of Object.keys(update.$unset ?? {})) delete doc[field]
    return { matchedCount, upsertedCount: 1 - matchedCount }
  })
  db.adminStats.bulkWrite.mockImplementation(async operations => {
    for (const { updateOne } of operations) {
      const { filter, update, upsert } = updateOne
      await db.adminStats.updateOne(filter, update, { upsert })
    }
  })
}

const hoursAgo = hours => new Date(Date.now() - hours * HOUR_MS)
const store = (parts, rest = {}) =>
  docs.set('users', { _id: 'users', parts, ...rest })

describe('AdminStats', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    vi.resetModules() // forgets when the page was opened
    ;({ db } = await import(
      '../../../../../app/src/infrastructure/mongodb.mjs'
    ))
    ;({
      addUserEmails,
      getLiveSection,
      getSection,
      getTable,
      noteOpening,
      refreshSection,
      runDueParts,
      sectionKeys,
    } = await import('../../../app/src/stats/AdminStats.mjs'))
    docs = new Map()
    fakeCollection()
    parts.users = { total: vi.fn(async () => 5) }
    parts.projects = {}
    parts.server = {}
  })

  describe('reading', () => {
    it('only makes one read and never starts any work', async () => {
      store({ total: { at: hoursAgo(100), value: 1 } })
      const users = await getSection('users')
      expect(users).toEqual({
        updatedAt: expect.any(Date),
        updating: false,
        nextRefreshAt: null,
        parts: { total: { status: 'ready', at: expect.any(Date), value: 1 } },
      })
      expect(db.adminStats.find).toHaveBeenCalledTimes(1)
      expect(db.adminStats.findOne).not.toHaveBeenCalled()
      expect(db.adminStats.updateOne).not.toHaveBeenCalled()
      expect(db.users.find).not.toHaveBeenCalled()
      expect(parts.users.total).not.toHaveBeenCalled()
    })

    it('says that numbers are on their way before the first run', async () => {
      expect(await getSection('users')).toEqual({
        updatedAt: null,
        updating: true,
        nextRefreshAt: null,
        parts: { total: { status: 'working' } },
      })
    })

    it('knows only the sections whose feature is on', async () => {
      expect(sectionKeys()).toEqual(['users'])
      expect(await getSection('projects')).toBe(null)
      expect(await getSection('nonsense')).toBe(null)
      expect(await refreshSection('nonsense')).toBe(null)
      expect(docs.size).toBe(0)
    })

    it('shares one live answer and gives up on a slow part', async () => {
      vi.useFakeTimers()
      try {
        parts.server = {
          memory: vi.fn(async () => 1),
          stuck: () => new Promise(() => {}),
        }
        const pending = Promise.all([
          getLiveSection(),
          refreshSection('server'),
        ])
        await vi.advanceTimersByTimeAsync(10000)
        const [server] = await pending
        expect(server.parts).toEqual({
          memory: { status: 'ready', at: expect.any(Date), value: 1 },
          stuck: { status: 'error' },
        })
        expect(server.nextRefreshAt).toBeInstanceOf(Date)
        expect(parts.server.memory).toHaveBeenCalledTimes(1)
        expect(db.adminStats.updateOne).not.toHaveBeenCalled()

        delete parts.server.stuck
        await vi.advanceTimersByTimeAsync(30000)
        await getLiveSection()
        expect(parts.server.memory).toHaveBeenCalledTimes(2)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('background work', () => {
    it('works out missing numbers and gives the lease back', async () => {
      await open()
      const users = await getSection('users')
      expect(users.parts.total).toEqual({ status: 'ready', at: expect.any(Date), value: 5 })
      expect(users.updating).toBe(false)
      expect(users.updatedAt).toBeInstanceOf(Date)
      expect(docs.get('lease')).toEqual({
        _id: 'lease',
        openedAt: expect.any(Date),
      })
    })

    it('works a number out again only when it is a day old', async () => {
      store({ total: { at: hoursAgo(23), value: 1 } })
      await open()
      expect(parts.users.total).not.toHaveBeenCalled()

      const old = { at: hoursAgo(25), value: 1 }
      store({ total: old })
      await open()
      expect(parts.users.total).toHaveBeenCalledTimes(1)
      expect(docs.get('users').parts.total.value).toBe(5)
    })

    it('works on one part at a time', async () => {
      let busy = 0
      let most = 0
      const load = async () => {
        most = Math.max(most, ++busy)
        await new Promise(resolve => setTimeout(resolve, 2))
        busy--
        return 1
      }
      parts.users = { a: load, b: load }
      parts.projects = { c: load }
      await Promise.all([
        refreshSection('users'),
        refreshSection('projects'),
        open(),
      ])
      await open()
      expect(most).toBe(1)
      expect(docs.get('projects').parts.c.value).toBe(1)
    })

    it('keeps the other numbers when one fails', async () => {
      parts.users.broken = vi.fn(async () => {
        throw new Error('too slow')
      })
      parts.projects = { total: async () => 7 }
      await open()
      const users = await getSection('users')
      expect(users.parts).toEqual({
        total: { status: 'ready', at: expect.any(Date), value: 5 },
        broken: { status: 'error' },
      })
      expect((await getSection('projects')).parts.total.value).toBe(7)
      // it is not tried again at once
      await open()
      expect(parts.users.broken).toHaveBeenCalledTimes(1)
    })

    it('keeps the last number when a new one fails, and tries again soon', async () => {
      const at = hoursAgo(25)
      store({ total: { at, value: 1 } })
      parts.users.total.mockRejectedValueOnce(new Error('too slow'))
      await open()
      const users = await getSection('users')
      expect(users.updatedAt).toEqual(at)
      expect(users.updating).toBe(false)
      expect(users.parts.total).toEqual({ status: 'ready', at: expect.any(Date), value: 1 })
      const { retryAt } = docs.get('users').parts.total
      expect(retryAt - Date.now()).toBeGreaterThan(14 * 60 * 1000)
      expect(retryAt - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000)

      docs.get('users').parts.total.retryAt = new Date(Date.now() - 1)
      await open()
      expect(docs.get('users').parts.total).toEqual({
        at: expect.any(Date),
        value: 5,
      })
    })

    it('goes on with the next section when one can not be saved', async () => {
      parts.projects = { total: async () => 7 }
      const update = db.adminStats.updateOne.getMockImplementation()
      db.adminStats.updateOne.mockImplementation(async (filter, ...args) => {
        if (filter._id === 'users') throw new Error('not writable')
        return await update(filter, ...args)
      })
      await open()
      expect(docs.get('projects').parts.total.value).toBe(7)
      expect(docs.get('lease')).toEqual({
        _id: 'lease',
        openedAt: expect.any(Date),
      })
    })

    it('leaves the work to the process that has the lease', async () => {
      docs.set('lease', {
        _id: 'lease',
        leaseId: 'other',
        leaseExpiresAt: new Date(Date.now() + HOUR_MS),
      })
      await open()
      expect(parts.users.total).not.toHaveBeenCalled()

      // that process is gone
      docs.get('lease').leaseExpiresAt = new Date(Date.now() - 1)
      await open()
      expect(parts.users.total).toHaveBeenCalledTimes(1)
    })

    it('stops when another process took over', async () => {
      const lease = { _id: 'lease', leaseId: 'other' }
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        parts.users.total.mockImplementation(async () => {
          // the machine was asleep for an hour
          vi.setSystemTime(Date.now() + HOUR_MS)
          lease.leaseExpiresAt = new Date(Date.now() + HOUR_MS)
          docs.set('lease', { ...lease })
          return 5
        })
        parts.users.next = vi.fn(async () => 6)
        await open()
      } finally {
        vi.useRealTimers()
      }
      expect(parts.users.next).not.toHaveBeenCalled()
      expect(docs.has('users')).toBe(false)
      expect(docs.get('lease')).toMatchObject(lease)
    })

    it('gives a part its last value when it only reads what is new', async () => {
      const old = { at: hoursAgo(25), value: 1 }
      store({ total: old, days: old })
      parts.users.days = Object.assign(vi.fn(async () => 2), {
        incremental: true,
      })
      await open()
      expect(parts.users.total.mock.calls[0][0].previous).toBe(undefined)
      expect(parts.users.days.mock.calls[0][0].previous).toEqual(old)
      expect(db.adminStats.findOne).toHaveBeenCalledTimes(1)
      // the values stay out of the reads that look for work
      const [, { projection }] = db.adminStats.find.mock.calls[0]
      expect(Object.keys(projection)).toEqual([
        'requestedAt',
        'openedAt',
        'parts.total.at',
        'parts.total.error',
        'parts.total.retryAt',
        'parts.days.at',
        'parts.days.error',
        'parts.days.retryAt',
      ])
    })

    it('fills parts of several sections from one read', async () => {
      const source = vi.fn(async () => [{ n: 3 }])
      const part = load => Object.assign(vi.fn(load), { source })
      const broken = { at: hoursAgo(1), value: 9 }
      parts.users = {
        total: async () => 5,
        a: part(async ({ rows }) => rows[0].n),
        broken: part(async () => {
          throw new Error('its own query failed')
        }),
      }
      parts.projects = { b: part(async ({ rows }) => rows[0].n + 1) }
      store({ broken })
      await open()
      expect(source).toHaveBeenCalledTimes(1)
      const users = docs.get('users').parts
      expect(users.a.value).toBe(3)
      expect(docs.get('projects').parts.b).toEqual({ at: users.a.at, value: 4 })
      expect(users.broken).toEqual({ ...broken, retryAt: expect.any(Date) })
      expect(db.adminStats.bulkWrite).toHaveBeenCalledTimes(2)
    })

    it('keeps or marks every number of a shared read that fails', async () => {
      const source = vi.fn(async () => {
        throw new Error('operation exceeded time limit')
      })
      const old = { at: hoursAgo(25), value: 1 }
      parts.users = { a: Object.assign(vi.fn(), { source }) }
      parts.projects = { b: Object.assign(vi.fn(), { source }) }
      store({ a: old })
      await open()
      expect(source).toHaveBeenCalledTimes(1)
      const users = await getSection('users')
      expect(users.parts.a).toMatchObject({ status: 'ready', value: 1 })
      const projects = await getSection('projects')
      expect(projects.parts.b).toEqual({ status: 'error' })
      expect([users.updating, projects.updating]).toEqual([false, false])
    })
  })

  describe('checks', () => {
    const check = () => runDueParts(true)
    const part = age => ({ at: hoursAgo(age), value: 1 })
    const opened = hours =>
      docs.set('lease', { _id: 'lease', openedAt: hoursAgo(hours) })

    beforeEach(() => {
      parts.users = { a: vi.fn(async () => 5), b: vi.fn(async () => 5) }
      parts.projects = { c: vi.fn(async () => 5) }
      store({ a: part(25), b: part(27) })
      docs.set('projects', { _id: 'projects', parts: { c: part(26) } })
    })

    const worked = () =>
      [parts.users.b, parts.projects.c, parts.users.a].map(
        load => load.mock.calls.length
      )

    it('do nothing before the first opening, nor a week after the last', async () => {
      await check()
      opened(7 * 24 + 1)
      await check()
      docs.delete('users') // not even for a missing number
      await check()
      expect(worked()).toEqual([0, 0, 0])
      expect(db.adminStats.find).toHaveBeenCalledTimes(3)
      expect(db.adminStats.updateOne).not.toHaveBeenCalled()
    })

    it('work out one part each, the one that waits longest first', async () => {
      opened(6 * 24)
      await check()
      expect(worked()).toEqual([1, 0, 0])
      // nobody waits for it, so the page does not say that it is updating
      expect((await getSection('users')).updating).toBe(false)
      expect((await getSection('users')).nextRefreshAt).toBe(null)
      await check()
      expect(worked()).toEqual([1, 1, 0])
      await check()
      expect(worked()).toEqual([1, 1, 1])
    })

    it('cost one read and no write when nothing is due', async () => {
      opened(1)
      store({ a: part(1), b: part(1) })
      docs.set('projects', { _id: 'projects', parts: { c: part(1) } })
      await check()
      expect(db.adminStats.find).toHaveBeenCalledTimes(1)
      expect(db.adminStats.findOne).not.toHaveBeenCalled()
      expect(db.adminStats.updateOne).not.toHaveBeenCalled()
      expect(db.adminStats.bulkWrite).not.toHaveBeenCalled()
    })

    it('finish what an admin waits for, also of another process', async () => {
      opened(0.5)
      expect((await getSection('users')).updating).toBe(true)
      await check()
      expect(worked()).toEqual([1, 1, 1])
      expect((await getSection('users')).updating).toBe(false)
    })
  })

  describe('opening the page', () => {
    it('starts all that is due without waiting for it', async () => {
      store({ total: { at: hoursAgo(25), value: 1 } })
      parts.projects = { total: async () => 7 }
      expect(noteOpening()).toBe(undefined)
      // read right away, before the opening is stored
      const users = await getSection('users')
      expect(users.updating).toBe(true)
      expect(users.parts.total.value).toBe(1)
      await runDueParts()
      expect(await getSection('users')).toMatchObject({
        updating: false,
        parts: { total: { value: 5 } },
      })
      expect(docs.get('projects').parts.total.value).toBe(7)
    })

    it('is stored at most once an hour when there is nothing to do', async () => {
      store({ total: { at: new Date(), value: 1 } })
      const writes = () => db.adminStats.updateOne.mock.calls.length
      await open()
      await open()
      expect(writes()).toBe(1)
      docs.get('lease').openedAt = hoursAgo(2)
      await open()
      expect(writes()).toBe(2)
      expect(docs.get('lease').openedAt.getTime()).toBeGreaterThan(
        Date.now() - 1000
      )
    })

    it('is known to the process that works at the moment', async () => {
      docs.set('lease', {
        _id: 'lease',
        leaseId: 'other',
        leaseExpiresAt: new Date(Date.now() + HOUR_MS),
      })
      await open()
      expect(parts.users.total).not.toHaveBeenCalled()
      expect(docs.get('lease').openedAt).toBeInstanceOf(Date)
    })
  })

  describe('the refresh button', () => {
    it('works out fresh numbers again, only of its section', async () => {
      const fresh = { total: { at: hoursAgo(1), value: 1 } }
      store(fresh)
      parts.projects = { total: vi.fn(async () => 7) }
      docs.set('projects', { _id: 'projects', parts: fresh })
      const users = await refreshSection('users')
      expect(users.updating).toBe(true)
      expect(users.parts.total.value).toBe(1)
      await runDueParts()
      expect((await getSection('users')).parts.total.value).toBe(5)
      expect((await getSection('users')).updating).toBe(false)
      expect(parts.projects.total).not.toHaveBeenCalled()
    })

    it('shares one run between many clicks, and then makes them wait', async () => {
      await Promise.all(Array.from({ length: 5 }, () => refreshSection('users')))
      await runDueParts()
      const users = await refreshSection('users')
      await runDueParts()
      expect(parts.users.total).toHaveBeenCalledTimes(1)
      expect(users.updating).toBe(false)
      expect(users.nextRefreshAt.getTime()).toBeGreaterThan(Date.now())

      docs.get('users').parts.total.at = hoursAgo(0.1)
      expect((await refreshSection('users')).updating).toBe(true)
      await runDueParts()
      expect(parts.users.total).toHaveBeenCalledTimes(2)
    })

    it('shares a run of another process', async () => {
      const requestedAt = hoursAgo(0.2)
      store({ total: { at: hoursAgo(1), value: 1 } }, { requestedAt })
      expect((await refreshSection('users')).updating).toBe(true)
      expect(docs.get('users').requestedAt).toEqual(requestedAt)
      expect(parts.users.total).not.toHaveBeenCalled()
    })

    it('works out the whole section, though nobody opened the page', async () => {
      store({ total: { at: hoursAgo(1), value: 1 } })
      parts.users.other = vi.fn(async () => 6)
      docs.get('users').parts.other = { at: hoursAgo(2), value: 1 }
      await refreshSection('users')
      await runDueParts()
      expect(parts.users.total).toHaveBeenCalledTimes(1)
      expect(parts.users.other).toHaveBeenCalledTimes(1)
    })
  })

  describe('lists', () => {
    const user = (n, count) => ({ userId: String(n).padStart(24, '0'), count })

    beforeEach(() => {
      store({
        top: {
          at: new Date(),
          value: Array.from({ length: 25 }, (_, i) => user(i, 100 - i)),
        },
      })
      parts.users = { top: async () => [] }
      db.users.find.mockImplementation(({ _id }) => ({
        toArray: async () =>
          _id.$in.map(id => ({
            _id: id,
            email: `u${Number(String(id))}@x.org`,
          })),
      }))
    })

    it('come with their first page, and look up the emails of that page', async () => {
      const { value } = (await getSection('users')).parts.top
      expect(value.total).toBe(25)
      expect(value.rows).toHaveLength(10)
      expect(value.rows[0].email).toBe('u0@x.org')
      expect(db.users.find.mock.calls[0][0]._id.$in).toHaveLength(10)
    })

    it('are searched by email, sorted and paged', async () => {
      const source = { section: 'users', part: 'top' }
      const found = await getTable(source, { search: 'U2' })
      expect(found.rows.map(row => row.email)).toEqual([
        'u2@x.org',
        'u20@x.org',
        'u21@x.org',
        'u22@x.org',
        'u23@x.org',
        'u24@x.org',
      ])
      const page = await getTable(source, {
        sortBy: 'count',
        sortOrder: 'asc',
        page: '3',
        limit: '10',
      })
      expect(page).toMatchObject({ total: 25, page: 3 })
      expect(page.rows.map(row => row.count)).toEqual([96, 97, 98, 99, 100])
      expect(db.adminStats.findOne).toHaveBeenLastCalledWith(
        { _id: 'users' },
        { projection: { 'parts.top': 1 } }
      )
    })

    it('exist only where a section has one', async () => {
      const none = async source =>
        expect(await getTable({ section: 'users', ...source }, {})).toBe(null)
      await none({ part: 'nonsense' })
      await none({ part: '__proto__' })
      await none({ part: 'top', list: 'length' })
      await none({ section: 'projects', part: 'top' })
    })
  })

  it('adds the email of each user, and null for a deleted account', async () => {
    db.users.find.mockReturnValue({
      toArray: async () => [{ _id: USER_ID, email: 'ada@example.com' }],
    })
    const rows = [{ userId: USER_ID }, { userId: GONE_ID }, { userId: 'guest' }]
    await addUserEmails({ users: { parts: { top: { value: rows } } } })
    expect(rows.map(row => row.email)).toEqual(['ada@example.com', null, null])
    const [filter, options] = db.users.find.mock.calls[0]
    expect(filter._id.$in.map(String)).toEqual([USER_ID, GONE_ID])
    expect(options).toMatchObject({ projection: { email: 1 } })
  })
})
