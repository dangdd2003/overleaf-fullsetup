import { describe, it, expect, vi, beforeEach } from 'vitest'
import Settings from '@overleaf/settings'
import {
  getActiveUsers,
  getDeletedUsers,
  userStatusOf,
  getUserById,
  countUsersByStatus,
  USER_ADMIN_LIST_PROJECTION,
  DELETED_USER_ADMIN_LIST_PROJECTION,
  USER_DETAIL_PROJECTION,
} from '../../../app/src/AdminUserQuery.mjs'
import { authMethodsOf } from '../../../app/src/AdminUserSso.mjs'
import { db, ObjectId } from '../../../../../app/src/infrastructure/mongodb.mjs'

vi.mock('@overleaf/settings', () => ({
  default: {
    oidc: { providerId: 'oidc-x' },
    oauthProviders: { google: { name: 'Google' } },
  },
}))

vi.mock('../../../app/src/AdminUserSso.mjs', () => ({
  authMethodsOf: vi.fn(() => [{ type: 'local' }]),
}))

vi.mock('../../../../../app/src/models/UserAuditLogEntry.mjs', () => ({
  UserAuditLogEntry: { aggregate: vi.fn() },
}))

vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => {
  class MockObjectId {
    constructor(id) {
      this.id = id || '507f1f77bcf86cd799439011'
    }
    toString() {
      return this.id
    }
    static isValid(id) {
      return typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)
    }
  }

  return {
    ObjectId: MockObjectId,
    db: {
      users: {
        find: vi.fn(),
        aggregate: vi.fn(),
        countDocuments: vi.fn(),
        findOne: vi.fn(),
        distinct: vi.fn().mockResolvedValue([]),
      },
      deletedUsers: {
        find: vi.fn(),
        aggregate: vi.fn(),
        countDocuments: vi.fn(),
        distinct: vi.fn().mockResolvedValue([]),
      },
    },
  }
})

// A find cursor as the driver chains it; the rows come out of toArray
function findCursor(rows = []) {
  const cursor = {
    sort: vi.fn(() => cursor),
    collation: vi.fn(() => cursor),
    skip: vi.fn(() => cursor),
    limit: vi.fn(() => cursor),
    toArray: vi.fn(async () => rows),
  }
  return cursor
}

// An aggregate for the pipeline it is given: a $facet answers each option with
// `count`, any other pipeline answers with `rows`
function pipelineHandler({ count = 0, rows = [] } = {}) {
  return pipeline => {
    const facet = pipeline.find(stage => stage.$facet)?.$facet
    const result = facet
      ? [Object.fromEntries(Object.keys(facet).map(key => [key, [{ n: count }]]))]
      : rows
    // Like the driver: an aggregate cursor has no .collation(); it is an option
    return { toArray: async () => result }
  }
}

describe('AdminUserQuery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.users.distinct.mockResolvedValue([])
    db.deletedUsers.distinct.mockResolvedValue([])
    db.users.aggregate.mockImplementation(pipelineHandler({ count: 0 }))
    db.deletedUsers.aggregate.mockImplementation(pipelineHandler({ rows: [] }))
    db.users.find.mockReturnValue(findCursor([]))
  })

  describe('Projections Whitelist', () => {
    it('does not include sensitive fields in USER_ADMIN_LIST_PROJECTION', () => {
      expect(USER_ADMIN_LIST_PROJECTION.hashedPassword).toBeUndefined()
      expect(USER_ADMIN_LIST_PROJECTION.twoFactorAuthentication).toBeUndefined()
      expect(USER_ADMIN_LIST_PROJECTION.refProviders).toBeUndefined()
      expect(USER_ADMIN_LIST_PROJECTION.auth_token).toBeUndefined()
      expect(USER_ADMIN_LIST_PROJECTION.email).toBe(1)
      expect(USER_ADMIN_LIST_PROJECTION.first_name).toBe(1)
      expect(USER_ADMIN_LIST_PROJECTION.last_name).toBe(1)
      expect(USER_ADMIN_LIST_PROJECTION.isAdmin).toBe(1)
    })

    it('reads the deleted user hash only for presence, never as a field to return', () => {
      // hashedPassword is fetched so authMethods can be computed, then stripped
      expect(DELETED_USER_ADMIN_LIST_PROJECTION['user.hashedPassword']).toBe(1)
      expect(DELETED_USER_ADMIN_LIST_PROJECTION.deleterData).toBe(1)
      expect(DELETED_USER_ADMIN_LIST_PROJECTION['user.email']).toBe(1)
      expect(DELETED_USER_ADMIN_LIST_PROJECTION['user.loginCount']).toBe(1)
    })

    it('does not include sensitive fields in USER_DETAIL_PROJECTION', () => {
      expect(USER_DETAIL_PROJECTION.hashedPassword).toBeUndefined()
      expect(USER_DETAIL_PROJECTION.twoFactorAuthentication).toBeUndefined()
      expect(USER_DETAIL_PROJECTION.features).toBe(1)
    })
  })

  describe('getActiveUsers', () => {
    it('escapes regex search strings to avoid ReDoS and searches across fields', async () => {
      db.users.countDocuments.mockResolvedValue(1)
      db.users.find.mockReturnValue(
        findCursor([{ _id: '1', email: 'test@example.com' }])
      )

      const result = await getActiveUsers({
        search: 'test.*+?^${}()|[]\\',
        page: 1,
        limit: 20,
      })

      const query = db.users.find.mock.calls[0][0]
      // email, first_name, last_name, emails.email, "First Last", partial id
      expect(query.$or.length).toBe(6)
      expect(query.$or[0].email.source).toBe(
        'test\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\'
      )
      expect(result.total).toBe(1)
      expect(result.totalPages).toBe(1)
      expect(result.page).toBe(1)
      expect(result.limit).toBe(20)
    })

    it('matches "First Last" and a partial id as typed', async () => {
      db.users.countDocuments.mockResolvedValue(0)

      await getActiveUsers({ search: 'ada lov' })

      const query = db.users.find.mock.calls[0][0]
      const fullName = query.$or.find(c => c.$expr?.$regexMatch?.input?.$concat)
      expect(fullName.$expr.$regexMatch.input.$concat[1]).toBe(' ')
      expect(fullName.$expr.$regexMatch.regex).toBe('ada lov')

      await getActiveUsers({ search: '507f1f' })
      const idQuery = db.users.find.mock.calls[1][0]
      expect(
        idQuery.$or.some(
          c => c.$expr?.$regexMatch?.input?.$toString === '$_id'
        )
      ).toBe(true)
    })

    it('returns the secondary emails a search matched, with confirmed state', async () => {
      db.users.countDocuments.mockResolvedValue(1)
      db.users.find.mockReturnValue(
        findCursor([
          {
            _id: 'u1',
            email: 'primary@example.com',
            emails: [
              { email: 'primary@example.com', confirmedAt: new Date() },
              { email: 'work@corp.test', confirmedAt: new Date() },
              { email: 'home@other.test' },
            ],
          },
        ])
      )

      const result = await getActiveUsers({ search: 'corp' })

      expect(result.users[0].matchedEmails).toEqual([
        { email: 'work@corp.test', confirmed: true },
      ])
    })

    it('supports searching by valid MongoDB ObjectId', async () => {
      const validId = new ObjectId().toString()
      db.users.countDocuments.mockResolvedValue(0)

      await getActiveUsers({ search: validId })

      const query = db.users.find.mock.calls[0][0]
      expect(
        query.$or.some(c => c.$expr?.$regexMatch?.input?.$toString === '$_id')
      ).toBe(true)
    })

    it('clamps pagination parameters within safe ranges', async () => {
      const cursor = findCursor([])
      db.users.find.mockReturnValue(cursor)
      db.users.countDocuments.mockResolvedValue(100)

      const result = await getActiveUsers({ page: -5, limit: 500 })

      expect(result.page).toBe(1)
      expect(result.limit).toBe(200) // capped at 200
      expect(cursor.skip).toHaveBeenCalledWith(0)
      expect(cursor.limit).toHaveBeenCalledWith(200)
    })

    it('moves a page past the last one back to the last page', async () => {
      const cursor = findCursor([])
      db.users.find.mockReturnValue(cursor)
      db.users.countDocuments.mockResolvedValue(45)

      const result = await getActiveUsers({ page: 9, limit: 20 })

      expect(result.page).toBe(3)
      expect(result.totalPages).toBe(3)
      expect(cursor.skip).toHaveBeenCalledWith(40)
    })

    it('sorts names case-insensitively with the id following the direction', async () => {
      const cursor = findCursor([])
      db.users.find.mockReturnValue(cursor)
      db.users.countDocuments.mockResolvedValue(0)

      await getActiveUsers({ sortBy: 'name', sortOrder: 'asc' })

      expect(cursor.sort).toHaveBeenCalledWith({
        last_name: 1,
        first_name: 1,
        email: 1,
        _id: 1,
      })
      expect(cursor.collation).toHaveBeenCalledWith({
        locale: 'en',
        strength: 2,
      })
    })

    it('ignores an unknown sort field and falls back to sign-up date', async () => {
      const cursor = findCursor([])
      db.users.find.mockReturnValue(cursor)
      db.users.countDocuments.mockResolvedValue(0)

      await getActiveUsers({ sortBy: 'isAdmin; drop' })

      expect(cursor.sort).toHaveBeenCalledWith({ signUpDate: -1, _id: -1 })
    })

    it('applies status and role filters and returns per-group counts', async () => {
      db.users.countDocuments.mockResolvedValue(3)
      db.users.aggregate.mockImplementation(pipelineHandler({ count: 3 }))
      db.deletedUsers.countDocuments.mockResolvedValue(2)

      const result = await getActiveUsers({
        status: 'suspended',
        role: 'admin',
        limit: 10,
      })

      const [query] = db.users.find.mock.calls[0]
      expect(query).toEqual({ $and: [{ suspended: true }, { isAdmin: true }] })
      expect(result.pageSizes).toEqual([10, 20, 50, 100, 200])
      expect(result.counts.status).toEqual({
        all: 3,
        active: 3,
        suspended: 3,
        never_logged_in: 3,
        inactive: 3,
        deleted: 2,
      })
      expect(result.counts.role).toEqual({ all: 3, admin: 3, user: 3 })
    })

    it('counts every group in one aggregate per group, not one query per option', async () => {
      db.users.countDocuments.mockResolvedValue(0)

      await getActiveUsers({ status: 'suspended', auth: 'local' })

      // total is the only countDocuments on users; the groups use $facet
      expect(db.users.countDocuments).toHaveBeenCalledTimes(1)
      const facetCalls = db.users.aggregate.mock.calls.filter(([p]) =>
        p.some(stage => stage.$facet)
      )
      expect(facetCalls.length).toBe(3)
    })

    it('ignores unknown status and role values', async () => {
      db.users.countDocuments.mockResolvedValue(0)
      db.deletedUsers.countDocuments.mockResolvedValue(0)

      await getActiveUsers({ status: 'bogus', role: 'root' })

      const [query] = db.users.find.mock.calls[0]
      expect(query).toEqual({})
    })
  })

  describe('countUsersByStatus', () => {
    it('returns site-wide counts for every status plus deleted', async () => {
      db.users.countDocuments.mockResolvedValue(7)
      db.deletedUsers.countDocuments.mockResolvedValue(1)

      const counts = await countUsersByStatus()

      expect(counts).toEqual({
        all: 7,
        active: 7,
        suspended: 7,
        never_logged_in: 7,
        inactive: 7,
        deleted: 1,
      })
    })
  })

  describe('getDeletedUsers', () => {
    it('counts deleted role and auth options excluding their own filter', async () => {
      db.deletedUsers.countDocuments.mockResolvedValue(0)
      db.deletedUsers.distinct.mockResolvedValue(['deleted-only'])
      const result = await getDeletedUsers({ search: 'alice', role: 'admin', auth: 'oidc:deleted-only' })
      const facets = db.deletedUsers.aggregate.mock.calls.filter(([pipeline]) => pipeline.some(stage => stage.$facet))
      expect(facets).toHaveLength(2)
      expect(JSON.stringify(facets[0][0][0])).toContain('user.thirdPartyIdentifiers.providerId')
      expect(JSON.stringify(facets[0][0][0])).not.toContain('user.isAdmin')
      expect(JSON.stringify(facets[1][0][0])).toContain('user.isAdmin')
      expect(JSON.stringify(facets[1][0][0])).not.toContain('user.thirdPartyIdentifiers.providerId')
      expect(result.counts.auth).toHaveProperty('oidc:deleted-only')
      expect(result.providers.map(provider => provider.id)).toContain('deleted-only')
    })

    it('sorts by deletion time by default, with the id following the direction', async () => {
      db.deletedUsers.countDocuments.mockResolvedValue(1)
      db.deletedUsers.aggregate.mockImplementation(
        pipelineHandler({
          rows: [{ _id: 'del-1', deleterData: { deletedAt: new Date() } }],
        })
      )

      const result = await getDeletedUsers({ search: 'alice', page: 1, limit: 10 })

      const pipeline = db.deletedUsers.aggregate.mock.calls[0][0]
      expect(pipeline.find(s => s.$sort).$sort).toEqual({
        'deleterData.deletedAt': -1,
        _id: -1,
      })
      expect(result.deletedUsers.length).toBe(1)
      expect(result.total).toBe(1)
    })

    it('sorts by user name when asked and counts with the search filter', async () => {
      db.deletedUsers.countDocuments.mockResolvedValue(0)

      await getDeletedUsers({ search: 'bo', sortBy: 'name', sortOrder: 'asc' })

      const pipeline = db.deletedUsers.aggregate.mock.calls[0][0]
      expect(pipeline.find(s => s.$sort).$sort).toEqual({
        'user.last_name': 1,
        'user.first_name': 1,
        'user.email': 1,
        _id: 1,
      })
      const [countMatch] = db.deletedUsers.countDocuments.mock.calls[0]
      expect(countMatch.$or).toBeDefined()
      expect(db.deletedUsers.aggregate.mock.calls[0][1]).toEqual({
        collation: { locale: 'en', strength: 2 },
      })
    })

    it('shows login methods for deleted users and never returns the hash', async () => {
      db.deletedUsers.countDocuments.mockResolvedValue(1)
      db.deletedUsers.aggregate.mockImplementation(
        pipelineHandler({
          rows: [
            {
              _id: 'del-1',
              deleterData: { deletedAt: new Date() },
              user: {
                _id: 'u1',
                email: 'a@example.com',
                hashedPassword: 'secret-hash',
                loginCount: 4,
                lastLoggedIn: new Date('2026-01-01'),
              },
            },
          ],
        })
      )

      const result = await getDeletedUsers()
      const row = result.deletedUsers[0].user

      expect(authMethodsOf).toHaveBeenCalledWith(
        expect.objectContaining({ hashedPassword: 'secret-hash' })
      )
      expect(row.authMethods).toEqual([{ type: 'local' }])
      expect(row.hashedPassword).toBeUndefined()
      expect(row.lastActive).toEqual(new Date('2026-01-01'))
    })
  })

  describe('login-method filter', () => {
    const passwordSet = { hashedPassword: { $type: 'string', $ne: '' } }
    const hasSaml = { 'samlIdentifiers.0': { $exists: true } }
    const hasThirdParty = { 'thirdPartyIdentifiers.0': { $exists: true } }

    beforeEach(() => {
      db.users.countDocuments.mockResolvedValue(0)
      db.deletedUsers.countDocuments.mockResolvedValue(0)
      db.users.find.mockReturnValue(findCursor([]))
    })

    it.each([
      ['local', passwordSet],
      ['saml', hasSaml],
      ['ldap', { $nor: [passwordSet, hasSaml, hasThirdParty], loginCount: { $gt: 0 } }],
      ['pending', { $nor: [passwordSet, hasSaml, hasThirdParty, { loginCount: { $gt: 0 } }] }],
      ['oidc:google', { 'thirdPartyIdentifiers.providerId': 'google' }],
    ])('translates auth=%s into the user query', async (auth, expected) => {
      await getActiveUsers({ auth })
      expect(db.users.find.mock.calls[0][0]).toEqual(expected)
    })

    it('falls back to no auth filter for unknown or empty provider values', async () => {
      await getActiveUsers({ auth: 'bogus' })
      await getActiveUsers({ auth: 'oidc:' })
      expect(db.users.find.mock.calls[0][0]).toEqual({})
      expect(db.users.find.mock.calls[1][0]).toEqual({})
    })

    it('applies the auth filter to deleted users under the user subdocument', async () => {
      await getDeletedUsers({ role: 'admin', auth: 'oidc:google' })
      const pipeline = db.deletedUsers.aggregate.mock.calls[0][0]
      expect(pipeline[0].$match).toEqual({
        $and: [
          { 'user.isAdmin': true },
          { 'user.thirdPartyIdentifiers.providerId': 'google' },
        ],
      })
    })

    it('lists providers from users, deleted users and the configured OIDC provider', async () => {
      db.users.distinct.mockResolvedValue(['google'])
      db.deletedUsers.distinct.mockResolvedValue(['github'])

      const result = await getActiveUsers()

      expect(result.providers).toEqual([
        { id: 'github', name: 'github', configured: false },
        { id: 'google', name: 'Google', configured: false },
        { id: 'oidc-x', name: 'oidc-x', configured: true },
      ])
      expect(Object.keys(result.counts.auth)).toEqual([
        'all',
        'local',
        'saml',
        'ldap',
        'pending',
        'oidc:github',
        'oidc:google',
        'oidc:oidc-x',
      ])
    })

    it('counts each auth option with the other filters but not auth', async () => {
      await getActiveUsers({ status: 'suspended', auth: 'local' })

      const authGroup = db.users.aggregate.mock.calls
        .map(([pipeline]) => pipeline)
        .find(p => p[0].$match?.suspended === true && p[1].$facet)
      expect(authGroup).toBeDefined()
      // option 1 is "local": the facet counts password accounts
      expect(authGroup[1].$facet.option1).toEqual([
        { $match: passwordSet },
        { $count: 'n' },
      ])
    })

    it('counts deleted users under the same search, role and login filters', async () => {
      await getActiveUsers({ search: 'ann', role: 'admin', auth: 'saml' })

      const [countMatch] = db.deletedUsers.countDocuments.mock.calls[0]
      expect(countMatch.$and).toEqual(
        expect.arrayContaining([
          { 'user.isAdmin': true },
          { 'user.samlIdentifiers.0': { $exists: true } },
        ])
      )
    })

    it('strips secrets from rows and adds authMethods', async () => {
      db.users.find.mockReturnValue(
        findCursor([
          {
            _id: 'u1',
            email: 'a@example.com',
            hashedPassword: 'secret-hash',
            samlIdentifiers: [{ providerId: 'idp' }],
            thirdPartyIdentifiers: [{ providerId: 'google', externalUserId: 'x' }],
            loginCount: 2,
            lastLoggedIn: new Date('2026-01-01'),
          },
        ])
      )
      db.users.countDocuments.mockResolvedValue(1)

      const result = await getActiveUsers()
      const row = result.users[0]

      expect(authMethodsOf).toHaveBeenCalledWith(
        expect.objectContaining({ hashedPassword: 'secret-hash' })
      )
      expect(row.authMethods).toEqual([{ type: 'local' }])
      expect(row.hashedPassword).toBeUndefined()
      expect(row.samlIdentifiers).toBeUndefined()
      expect(row.thirdPartyIdentifiers).toBeUndefined()
      expect(row.lastActive).toEqual(new Date('2026-01-01'))
    })
  })

  describe('userStatusOf', () => {
    const now = new Date('2026-06-01T00:00:00Z').getTime()
    const recent = new Date('2026-03-01T00:00:00Z')
    const old = new Date('2024-01-01T00:00:00Z')

    it('suspended wins over every other state', () => {
      expect(userStatusOf({ suspended: true, loginCount: 5, lastActive: recent }, now)).toBe('suspended')
    })

    it('pending when the account never logged in', () => {
      expect(userStatusOf({ loginCount: 0 }, now)).toBe('pending')
      expect(userStatusOf({}, now)).toBe('pending')
    })

    it('inactive when the last sign-in is over a year old, active otherwise', () => {
      expect(userStatusOf({ loginCount: 2, lastLoggedIn: old }, now)).toBe('inactive')
      expect(userStatusOf({ loginCount: 2, lastActive: recent, lastLoggedIn: old }, now)).toBe('active')
      expect(userStatusOf({ loginCount: 2 }, now)).toBe('inactive')
    })
  })

  describe('enabled login methods', () => {
    it('reports whether LDAP and SAML are switched on in the settings', async () => {
      db.users.countDocuments.mockResolvedValue(0)
      const result = await getActiveUsers()
      expect(result.enabledLogins).toEqual({ ldap: false, saml: false })
    })
  })

  describe('getUserById', () => {
    it('returns null if userId is not a valid ObjectId', async () => {
      const result = await getUserById('invalid-id')
      expect(result).toBeNull()
      expect(db.users.findOne).not.toHaveBeenCalled()
    })

    it('finds user with USER_DETAIL_PROJECTION when id is valid', async () => {
      const validId = new ObjectId().toString()
      db.users.findOne.mockResolvedValue({ _id: validId, email: 'user@example.com' })

      const result = await getUserById(validId)
      expect(result).toEqual({ _id: validId, email: 'user@example.com', lastActive: null })
      expect(db.users.findOne).toHaveBeenCalledWith(
        { _id: new ObjectId(validId) },
        { projection: USER_DETAIL_PROJECTION }
      )
    })

    it('normalizes lastLoggedIn to lastActive when lastActive is not present', async () => {
      const validId = new ObjectId().toString()
      const loginDate = new Date('2026-08-29T10:00:00Z')
      db.users.findOne.mockResolvedValue({ _id: validId, email: 'user@example.com', lastLoggedIn: loginDate })

      const result = await getUserById(validId)
      expect(result.lastActive).toEqual(loginDate)
    })
  })
})
