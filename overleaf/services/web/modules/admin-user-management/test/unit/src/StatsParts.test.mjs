import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'
import {
  db,
  getCollectionInternal,
} from '../../../../../app/src/infrastructure/mongodb.mjs'
import AiStats from '../../../app/src/stats/AiStats.mjs'
import FeatureStats from '../../../app/src/stats/FeatureStats.mjs'
import CollaborationStats from '../../../app/src/stats/CollaborationStats.mjs'
import ProjectStats from '../../../app/src/stats/ProjectStats.mjs'
import UserStats from '../../../app/src/stats/UserStats.mjs'
import {
  readProjects,
  readUsers,
} from '../../../app/src/stats/StatsPasses.mjs'
import { firstPages, toPage } from '../../../app/src/stats/StatsTables.mjs'

vi.mock('@overleaf/settings', () => ({ default: {} }))
vi.mock('../../../app/src/AdminUserFeatures.mjs', () => ({
  ADMIN_OVERRIDE_NOTE: 'admin-panel',
  FEATURE_KEYS: ['ai', 'mcp'],
}))
vi.mock(
  '../../../../../app/src/Features/User/UserSessionsRedis.mjs',
  () => ({ default: { client: vi.fn() } })
)
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => {
  const collection = () => ({ aggregate: vi.fn() })
  return {
    ObjectId: { createFromTime: seconds => `id@${seconds}` },
    READ_PREFERENCE_SECONDARY: 'secondaryPreferred',
    getCollectionInternal: vi.fn(),
    db: {
      deletedProjects: collection(),
      deletedUsers: collection(),
      projectAuditLogEntries: collection(),
      projects: collection(),
      userAuditLogEntries: collection(),
      users: collection(),
    },
  }
})

const answer = (collection, rows) =>
  collection.aggregate.mockReturnValue({ toArray: async () => rows })
const matchOf = (collection, call = 0) =>
  collection.aggregate.mock.calls[call][0][0].$match

describe('statistics parts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ now: new Date('2026-03-15T12:00:00Z') })
    for (const collection of Object.values(db)) answer(collection, [])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // the last run was at noon, so its day was not over
  const at = new Date('2026-03-14T12:00:00Z')
  const openDay = new Date('2026-03-14T00:00:00Z')

  it('reads users and projects once, and lets Mongo group them', async () => {
    for (const [read, collection] of [
      [readUsers, db.users],
      [readProjects, db.projects],
    ]) {
      await read()
      expect(collection.aggregate).toHaveBeenCalledTimes(1)
      const [pipeline, options] = collection.aggregate.mock.calls[0]
      expect(Object.keys(pipeline.at(-1))).toEqual(['$group'])
      expect(JSON.stringify(pipeline)).not.toMatch(/\$(facet|sort|unwind)/)
      expect(options.maxTimeMS).toBe(10000)
    }
    const { source } = UserStats.parts().accounts
    expect(source).toBe(readUsers)
    expect(FeatureStats.parts().overrides.source).toBe(readUsers)
    expect(ProjectStats.parts().files.source).toBe(readProjects)
  })

  it('adds up the groups of users', () => {
    const user = (choices, numbers) =>
      new Proxy(
        { _id: choices, ...numbers },
        { get: (row, key) => row[key] ?? 0 }
      )
    const rows = [
      user({ language: '', theme: 'light-' }, { count: 2, admins: 1, saml: 2 }),
      user({ language: null, theme: 'light' }, { count: 3, admins: 1, ai_off: 1 }),
      user({ language: 'other', theme: '' }, { count: 1 }),
    ]
    const { accounts, preferences } = UserStats.parts()
    expect(accounts({ rows })).toMatchObject({
      admins: 2,
      betaProgram: 0,
      signInMethods: [{ key: 'saml', count: 2, auth: 'saml' }],
    })
    const { languages, themes } = preferences({ rows })
    expect(languages.map(row => [row.key, row.count])).toEqual([
      ['other', 4], // no languages are configured, not even English
      ['off', 2],
    ])
    expect(themes).toEqual([
      { key: 'light', count: 5 },
      { key: 'dark', count: 1 },
    ])
    expect(FeatureStats.parts().overrides({ rows })).toEqual([
      { key: 'ai', on: 0, off: 1 },
    ])
  })

  it('shows zeros without any project', () => {
    const { overview, files } = ProjectStats.parts()
    expect(overview({ rows: [] })).toEqual({
      total: 0,
      people: [],
      compilers: [],
      images: [],
      languages: [],
    })
    expect(files({ rows: [] })).toEqual({
      total: 0,
      average: 0,
      most: 0,
      origins: [],
    })
  })

  it('never reads the texts of documents', () => {
    expect(CollaborationStats.parts()).not.toHaveProperty('trackedChanges')
  })

  it('reads the new admin actions and keeps the days that are over', async () => {
    answer(db.userAuditLogEntries, [{ _id: '2026-03-14', count: 5 }])
    const { total, days } = await FeatureStats.parts().adminActions({
      previous: {
        at,
        value: {
          total: 9,
          days: [
            { day: '2026-03-14', count: 2 },
            { day: '2026-03-13', count: 7 },
            { day: '2026-01-01', count: 99 }, // too old by now
          ],
        },
      },
    })
    expect(matchOf(db.userAuditLogEntries).timestamp).toEqual({ $gte: openDay })
    expect(total).toBe(12)
    expect(days).toHaveLength(30)
    expect(days.slice(0, 3).map(row => row.count)).toEqual([0, 5, 7])
  })

  it('does the same for invites', async () => {
    answer(db.projectAuditLogEntries, [
      { _id: { operation: 'send-invite', day: '2026-03-15' }, count: 1 },
    ])
    const days = await CollaborationStats.parts().sharing({
      previous: { at, value: [{ day: '2026-03-12', invitesSent: 3, left: 1 }] },
    })
    expect(matchOf(db.projectAuditLogEntries).timestamp).toEqual({
      $gte: openDay,
    })
    expect(days[0]).toMatchObject({ invitesSent: 1, left: 0 })
    expect(days[3]).toMatchObject({ invitesSent: 3, left: 1 })
  })

  it('counts what can be restored anew for all days', async () => {
    const value = [{ day: '2026-03-10', created: 4, deleted: 6 }]
    const start = new Date('2026-02-14T00:00:00Z')
    for (const [stats, collection] of [
      [ProjectStats, db.deletedProjects],
      [UserStats, db.deletedUsers],
    ]) {
      const days = await stats.parts().perDay({ previous: { at, value } })
      expect(days[5]).toMatchObject({
        day: '2026-03-10',
        created: 4,
        deleted: 0,
      })
      const match = matchOf(collection, 1)
      expect(match['deleterData.deletedAt']).toEqual({ $gte: start })
      expect(match._id).toEqual({ $gte: `id@${start.getTime() / 1000}` })
    }
    expect(matchOf(db.users).signUpDate).toEqual({ $gte: openDay })
  })
})

describe('statistics AI credits', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ now: new Date('2026-03-15T12:00:00Z') })
    Settings.aiAssist = { enabled: true }
  })

  afterEach(() => {
    vi.useRealTimers()
    delete Settings.aiAssist
  })

  it('sums the monthly and top-up credits of the ledger and reads the balances', async () => {
    const ledger = { aggregate: vi.fn(() => ({ toArray: async () => [{
      totals: [{ _id: null, calls: 2, credits: 3000, input: 5, output: 7, cached: 1, failed: 0, cacheWritten: 0, reasoning: 0, averageMs: 40 }],
      days: [],
      models: [],
      tools: [],
      users: [],
      people: [{ n: 1 }],
      searches: [{ _id: 'web_search_cache', count: 3 }],
      changes: [
        { _id: 'admin_grant', milli: 2000 },
        { _id: 'admin_deduct', milli: -9000 },
      ],
    }] })) }
    const wallets = { aggregate: vi.fn(() => ({ toArray: async () => [{ available: 4000, expiring: 1000 }] })) }
    const cycles = { countDocuments: vi.fn(async () => 6) }
    getCollectionInternal.mockImplementation(async name => ({
      aiAssistCreditLedger: ledger,
      aiAssistCreditWallets: wallets,
      aiAssistCredits: cycles,
    })[name])

    const parts = AiStats.parts()
    const usage = await parts.usage()
    expect(ledger.aggregate.mock.calls[0][0][0].$match.userId).toEqual({ $gt: '' })
    expect(usage.totals.credits).toBe(3)
    expect(usage.people).toBe(1)
    expect(usage.searches).toBe(0)
    expect(usage.cachedSearches).toBe(3)
    expect(usage.granted).toBe(2)
    expect(usage.deducted).toBe(9)

    const balances = await parts.balances()
    expect(balances).toEqual({ available: 4, expiring: 1, usersThisCycle: 6 })
    expect(cycles.countDocuments).toHaveBeenCalledWith(
      { cycleEnd: { $gt: new Date('2026-03-15T12:00:00Z') }, used: { $gt: 0 } },
      expect.any(Object)
    )
  })
})

describe('statistics lists', () => {
  const languages = [
    { key: 'fr', count: 2 },
    { key: 'de', count: null },
    { key: 'en', count: 10 },
  ]
  const keys = query => toPage(languages, query).rows.map(row => row.key)

  it('sorts with missing values last', () => {
    const by = (sortBy, sortOrder) => keys({ sortBy, sortOrder })
    expect(by('count', 'asc')).toEqual(['fr', 'en', 'de'])
    expect(by('count', 'desc')).toEqual(['en', 'fr', 'de'])
    expect(by('key', 'asc')).toEqual(['de', 'en', 'fr'])
    expect(by('constructor')).toEqual(['fr', 'de', 'en'])
  })

  it('never returns more than a page, whatever is asked for', () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ i }))
    const page = query => toPage(rows, query)
    expect(page({ limit: '9999' }).rows).toHaveLength(100)
    expect(page({ limit: '-1' }).rows).toHaveLength(1)
    expect(page({ page: '9999' }).page).toBe(30)
    expect(page({ search: ['x'], page: 'x' }).page).toBe(1)
    expect(toPage([], {})).toEqual({ rows: [], total: 0, page: 1 })
  })

  it('leaves values that are not lists as they are', () => {
    const value = { load: [1, 2], date: new Date(), n: 1 }
    expect(firstPages(value)).toEqual(value)
    expect(firstPages(5)).toBe(5)
  })
})
