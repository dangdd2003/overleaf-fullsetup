vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({ default: { promises: { findAllUsersProjects: async () => ({}) } } }))
vi.mock('../../../../../app/src/Features/Editor/EditorRealTimeController.mjs', () => ({ default: { emitToRoom: () => {} } }))
vi.mock('../../../../../app/src/Features/Tags/TagsHandler.mjs', () => ({ default: { promises: { createTag: async () => ({ _id: 'tag-1' }), addProjectToTag: async () => {} } } }))
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Project } from '../../../../../app/src/models/Project.mjs'
import { User } from '../../../../../app/src/models/User.mjs'
import { ObjectId, db } from '../../../../../app/src/infrastructure/mongodb.mjs'

vi.mock('@overleaf/settings', () => ({
  default: {
    siteUrl: 'https://overleaf.example.com',
  },
}))

vi.mock('@overleaf/logger', () => ({
  default: {
    debug: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  },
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
      deletedProjects: { find: vi.fn(), countDocuments: vi.fn() },
      users: {
        find: vi.fn(),
        countDocuments: vi.fn(),
        findOne: vi.fn(),
        updateOne: vi.fn(),
      },
    },
  }
})

vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: {
    getLoggedInUserId: vi.fn(),
  },
}))

vi.mock('../../../../../app/src/Features/User/UserSessionsManager.mjs', () => ({
  default: {
    promises: {
      getAllUserSessions: vi.fn(),
      removeSessionsFromRedis: vi.fn(),
    },
  },
}))

vi.mock('../../../../../app/src/Features/User/UserDeleter.mjs', () => ({
  default: {
    promises: {
      deleteUser: vi.fn(),
    },
  },
}))

vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: {
    promises: {
      addEntry: vi.fn(),
    },
  },
}))

vi.mock('../../../../../app/src/Features/Security/OneTimeTokenHandler.mjs', () => ({
  default: {
    promises: {
      getNewToken: vi.fn(),
    },
  },
}))

vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({
  default: {
    promises: {
      getUser: vi.fn(),
      getUserByAnyEmail: vi.fn(),
    },
  },
}))

vi.mock('../../../../../app/src/Features/User/UserUpdater.mjs', () => ({
  default: {
    promises: {
      addEmailAddress: vi.fn(),
      removeEmailAddress: vi.fn(),
      setDefaultEmailAddress: vi.fn(),
    },
  },
}))

vi.mock('../../../../../app/src/Features/Helpers/EmailHelper.mjs', () => ({
  default: {
    parseEmail: vi.fn(email => email),
  },
}))

vi.mock('../../../app/src/AdminUserRestorer.mjs', () => ({
  restoreUserAndProjects: vi.fn(),
}))

vi.mock('../../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs', () => ({
  default: {
    promises: {
      transferOwnership: vi.fn(),
      transferAllProjectsToUser: vi.fn(),
    },
  },
}))

vi.mock('../../../app/src/AdminUserQuery.mjs', () => ({
  getActiveUsers: vi.fn(),
  getDeletedUsers: vi.fn(),
  getUserById: vi.fn(),
  escapeRegExp: vi.fn(str => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
}))

vi.mock('../../../../../app/src/models/Project.mjs', () => ({
  Project: {
    find: vi.fn(),
    aggregate: vi.fn(),
  },
}))

vi.mock('../../../../../app/src/models/User.mjs', () => ({
  User: {
    find: vi.fn(),
  },
}))

vi.mock('../../../../../app/src/models/UserAuditLogEntry.mjs', () => ({
  UserAuditLogEntry: {
    find: vi.fn(),
    countDocuments: vi.fn(),
  },
}))

vi.mock('../../../../../app/src/Features/User/UserCreator.mjs', () => ({
  default: {
    promises: {
      createNewUser: vi.fn(),
    },
  },
}))

vi.mock('../../../../../app/src/Features/Authentication/AuthenticationManager.mjs', () => ({
  default: {
    hashPassword: vi.fn(),
  },
}))

import AdminUserManagementController from '../../../app/src/AdminUserManagementController.mjs'

describe('AdminUserProjectsQuery Controller', () => {
  const validUserId = '507f1f77bcf86cd799439011'
  let req
  let res

  // The $facet answer: a status without projects has no rows
  function mockLiveCounts(counts) {
    const facet = Object.fromEntries(
      ['all', 'active', 'archived', 'trashed'].map(key => [
        key,
        counts[key] ? [{ n: counts[key] }] : [],
      ])
    )
    Project.aggregate.mockReturnValue({ exec: async () => [facet] })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockLiveCounts({})
    db.deletedProjects.countDocuments.mockResolvedValue(0)

    req = {
      params: { userId: validUserId },
      query: {},
      session: {},
      ip: '127.0.0.1',
    }

    res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    }
  })

  describe('getUserProjects', () => {
    // A find() chain that resolves to the given projects, with the calls kept
    function mockLiveFind(projects, total) {
      const mockLimit = vi.fn(() => ({ lean: async () => projects }))
      const mockSkip = vi.fn().mockReturnValue({ limit: mockLimit })
      const mockSort = vi.fn().mockReturnValue({ skip: mockSkip })
      Project.find.mockReturnValue({ sort: mockSort })
      mockLiveCounts({ all: total, active: total, archived: total, trashed: total })
      return { mockSort, mockSkip, mockLimit }
    }

    function mockDeletedFind(entries, total) {
      const toArray = vi.fn().mockResolvedValue(entries)
      const limit = vi.fn().mockReturnValue({ toArray })
      const skip = vi.fn().mockReturnValue({ limit })
      const sort = vi.fn().mockReturnValue({ skip })
      db.deletedProjects.find.mockReturnValue({ sort })
      db.deletedProjects.countDocuments.mockResolvedValue(total)
      return { sort, skip, limit, toArray }
    }

    it('returns 400 if userId is not a valid ObjectId', async () => {
      req.params.userId = 'invalid-id'

      await AdminUserManagementController.getUserProjects(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_user_id' })
      expect(Project.find).not.toHaveBeenCalled()
    })

    it('lists every live project of the owner by default, with its status', async () => {
      const { mockSort, mockSkip, mockLimit } = mockLiveFind(
        [
          {
            _id: { toString: () => 'proj1' },
            name: 'Quantum Draft',
            lastUpdated: new Date('2026-08-29T10:00:00Z'),
            collaberator_refs: ['user2', 'user3'],
            readOnly_refs: ['user4'],
            publicAccesLevel: 'tokenBased',
            archived: [],
            trashed: [],
            imageName: 'dangdoan2003/texlive-full:2025',
          },
        ],
        1
      )

      req.query = { page: '1', limit: '10' }

      await AdminUserManagementController.getUserProjects(req, res)

      expect(Project.find).toHaveBeenCalledWith(
        { owner_ref: expect.any(ObjectId) },
        {
          name: 1,
          lastUpdated: 1,
          collaberator_refs: 1,
          readOnly_refs: 1,
          publicAccesLevel: 1,
          archived: 1,
          trashed: 1,
          imageName: 1,
        }
      )
      expect(mockSort).toHaveBeenCalledWith({ lastUpdated: -1, _id: -1 })
      expect(mockSkip).toHaveBeenCalledWith(0)
      expect(mockLimit).toHaveBeenCalledWith(10)
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        projects: [
          {
            _id: 'proj1',
            name: 'Quantum Draft',
            lastUpdated: new Date('2026-08-29T10:00:00Z'),
            collaboratorCount: 3,
            accessLevel: 'tokenBased',
            status: 'active',
            deletedAt: null,
            imageName: 'texlive-full:2025',
          },
        ],
        total: 1,
        page: 1,
        totalPages: 1,
      }))
    })

    it('active filter excludes projects the owner archived or trashed', async () => {
      mockLiveFind([], 0)
      req.query = { status: 'active' }

      await AdminUserManagementController.getUserProjects(req, res)

      const match = Project.find.mock.calls[0][0]
      expect(match.archived).toEqual({ $ne: expect.any(ObjectId) })
      expect(match.trashed).toEqual({ $ne: expect.any(ObjectId) })
    })

    it('archived filter matches projects the owner archived but did not trash', async () => {
      mockLiveFind([], 0)
      req.query = { status: 'archived' }

      await AdminUserManagementController.getUserProjects(req, res)

      const match = Project.find.mock.calls[0][0]
      expect(match.archived).toEqual(expect.any(ObjectId))
      expect(match.trashed).toEqual({ $ne: expect.any(ObjectId) })
    })

    it('trashed filter matches projects the owner trashed', async () => {
      mockLiveFind([], 0)
      req.query = { status: 'trashed' }

      await AdminUserManagementController.getUserProjects(req, res)

      const match = Project.find.mock.calls[0][0]
      expect(match.trashed).toEqual(expect.any(ObjectId))
      expect(match).not.toHaveProperty('archived')
    })

    it('falls back to all live projects for an unknown status', async () => {
      mockLiveFind([], 0)
      req.query = { status: 'bogus' }

      await AdminUserManagementController.getUserProjects(req, res)

      expect(Project.find.mock.calls[0][0]).toEqual({
        owner_ref: expect.any(ObjectId),
      })
    })

    it('reports trashed over archived, and archived for the owner only', async () => {
      mockLiveFind(
        [
          {
            _id: { toString: () => 'both' },
            name: 'Both',
            archived: ['someone-else', validUserId],
            trashed: [validUserId],
          },
          {
            _id: { toString: () => 'archivedByOwner' },
            name: 'Archived',
            archived: [validUserId],
            trashed: [],
          },
          {
            _id: { toString: () => 'archivedByOther' },
            name: 'Other',
            archived: ['someone-else'],
            trashed: [],
          },
        ],
        3
      )

      await AdminUserManagementController.getUserProjects(req, res)

      const statuses = res.json.mock.calls[0][0].projects.map(p => [
        p._id,
        p.status,
      ])
      expect(statuses).toEqual([
        ['both', 'trashed'],
        ['archivedByOwner', 'archived'],
        ['archivedByOther', 'active'],
      ])
    })

    it('supports search by escaping regex and matching project name', async () => {
      mockLiveFind([], 0)

      req.query = { search: 'quantum.*+?^${}()|[]\\' }

      await AdminUserManagementController.getUserProjects(req, res)

      const findQuery = Project.find.mock.calls[0][0]
      expect(findQuery.$or[0].name).toBeInstanceOf(RegExp)
      expect(findQuery.$or[0].name.source).toBe('quantum\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\')
      expect(findQuery.$or[0].name.flags).toBe('i')
    })

    it('counts each disjoint status for the owner and searches IDs in both collections', async () => {
      mockLiveFind([], 0)
      mockDeletedFind([], 0)
      mockLiveCounts({ all: 6, active: 2, archived: 1, trashed: 3 })
      db.deletedProjects.countDocuments.mockResolvedValue(4)
      req.query = { status: 'archived', search: validUserId }
      await AdminUserManagementController.getUserProjects(req, res)
      expect(Project.aggregate).toHaveBeenCalledTimes(1)
      const [{ $match }, { $project }, { $facet }] = Project.aggregate.mock.calls[0][0]
      expect($match).toEqual({ owner_ref: expect.any(ObjectId), $or: [{ name: expect.any(RegExp) }, { _id: expect.any(ObjectId) }] })
      expect($project).toEqual({ archived: 1, trashed: 1 })
      expect($facet.all[0].$match).toEqual({})
      expect($facet.active[0].$match).toEqual({ archived: { $ne: expect.any(ObjectId) }, trashed: { $ne: expect.any(ObjectId) } })
      expect($facet.archived[0].$match).toEqual({ archived: expect.any(ObjectId), trashed: { $ne: expect.any(ObjectId) } })
      expect($facet.trashed[0].$match).toEqual({ trashed: expect.any(ObjectId) })
      expect(db.deletedProjects.countDocuments).toHaveBeenCalledWith(expect.objectContaining({
        'deleterData.deletedProjectOwnerId': expect.any(ObjectId),
        $or: [{ 'project.name': expect.any(RegExp) }, { 'deleterData.deletedProjectId': expect.any(ObjectId) }],
      }))
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ total: 1, counts: { all: 6, active: 2, archived: 1, trashed: 3, deleted: 4 } }))
    })

    it('sorts by name ascending by default when sorting by name', async () => {
      const { mockSort, mockSkip, mockLimit } = mockLiveFind([], 0)

      req.query = { sort: 'name', page: '2', limit: '5' }

      await AdminUserManagementController.getUserProjects(req, res)

      expect(mockSort).toHaveBeenCalledWith({ name: 1, _id: 1 })
      expect(mockSkip).toHaveBeenCalledWith(5)
      expect(mockLimit).toHaveBeenCalledWith(5)
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        projects: [],
        total: 0,
        page: 2,
        totalPages: 1,
      }))
    })

    it('honours an explicit order and falls back to last modified for deletedAt on live lists', async () => {
      const { mockSort } = mockLiveFind([], 0)

      req.query = { sort: 'deletedAt', order: 'asc' }

      await AdminUserManagementController.getUserProjects(req, res)

      expect(mockSort).toHaveBeenCalledWith({ lastUpdated: 1, _id: 1 })
    })

    it('handles fallback defaults for untitled projects and null lastUpdated', async () => {
      mockLiveFind(
        [
          {
            _id: { toString: () => 'proj2' },
            name: '',
            lastUpdated: null,
            collaberator_refs: null,
            readOnly_refs: null,
            publicAccesLevel: null,
            archived: undefined,
            trashed: undefined,
          },
        ],
        1
      )

      await AdminUserManagementController.getUserProjects(req, res)

      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        projects: [
          {
            _id: 'proj2',
            name: 'Untitled Project',
            lastUpdated: null,
            collaboratorCount: 0,
            accessLevel: 'private',
            status: 'active',
            deletedAt: null,
            imageName: null,
          },
        ],
        total: 1,
        page: 1,
        totalPages: 1,
      }))
    })

    it('lists deleted projects of the owner, sorted by deletion date', async () => {
      const { sort, toArray } = mockDeletedFind(
        [
          {
            deleterData: {
              deletedProjectId: { toString: () => 'gone1' },
              deletedAt: new Date('2026-09-01T00:00:00Z'),
            },
            project: {
              name: 'Old Thesis',
              lastUpdated: new Date('2026-08-01T00:00:00Z'),
              collaberator_refs: ['u2'],
              readOnly_refs: [],
              publicAccesLevel: 'private',
            },
          },
        ],
        1
      )

      req.query = { status: 'deleted', sort: 'deletedAt' }

      await AdminUserManagementController.getUserProjects(req, res)

      const [match] = db.deletedProjects.find.mock.calls[0]
      expect(match).toEqual({
        project: { $type: 'object' },
        'deleterData.deletedProjectOwnerId': expect.any(ObjectId),
      })
      expect(sort).toHaveBeenCalledWith({ 'deleterData.deletedAt': -1, _id: -1 })
      expect(toArray).toHaveBeenCalled()
      expect(Project.find).not.toHaveBeenCalled()
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        projects: [
          {
            _id: 'gone1',
            name: 'Old Thesis',
            lastUpdated: new Date('2026-08-01T00:00:00Z'),
            collaboratorCount: 1,
            accessLevel: 'private',
            status: 'deleted',
            deletedAt: new Date('2026-09-01T00:00:00Z'),
          },
        ],
        total: 1,
        page: 1,
        totalPages: 1,
      }))
    })

    it('searches deleted projects by project name and sorts by name', async () => {
      const { sort } = mockDeletedFind([], 0)

      req.query = { status: 'deleted', search: 'thesis', sort: 'name', order: 'asc' }

      await AdminUserManagementController.getUserProjects(req, res)

      const [match] = db.deletedProjects.find.mock.calls[0]
      expect(match.$or[0]['project.name']).toBeInstanceOf(RegExp)
      expect(sort).toHaveBeenCalledWith({ 'project.name': 1, _id: 1 })
    })

    it('returns 500 when the project query fails', async () => {
      Project.find.mockReturnValue({
        sort: vi.fn().mockReturnValue({
          skip: vi.fn().mockReturnValue({
            limit: vi.fn(() => ({
              lean: vi.fn().mockRejectedValue(new Error('DB error')),
            })),
          }),
        }),
      })

      await AdminUserManagementController.getUserProjects(req, res)

      expect(res.status).toHaveBeenCalledWith(500)
      expect(res.json).toHaveBeenCalledWith({ error: 'failed_to_get_projects' })
    })
  })

  describe('searchUsers', () => {
    it('returns empty users array if query is empty or missing', async () => {
      req.query = { query: '   ' }

      await AdminUserManagementController.searchUsers(req, res)

      expect(res.json).toHaveBeenCalledWith({ users: [] })
      expect(User.find).not.toHaveBeenCalled()
    })

    it('searches users by email, first_name, and last_name ignoring holding accounts', async () => {
      const mockUsers = [
        {
          _id: 'user2',
          email: 'alex@example.com',
          first_name: 'Alex',
          last_name: 'Smith',
          isAdmin: false,
        },
      ]

      const mockLimit = vi.fn().mockResolvedValue(mockUsers)
      User.find.mockReturnValue({ limit: mockLimit })

      req.query = { query: 'alex' }

      await AdminUserManagementController.searchUsers(req, res)

      expect(User.find).toHaveBeenCalledWith(
        {
          $or: [
            { email: expect.any(RegExp) },
            { first_name: expect.any(RegExp) },
            { last_name: expect.any(RegExp) },
          ],
          holdingAccount: { $ne: true },
        },
        {
          _id: 1,
          email: 1,
          first_name: 1,
          last_name: 1,
          isAdmin: 1,
        }
      )
      expect(mockLimit).toHaveBeenCalledWith(5)
      expect(res.json).toHaveBeenCalledWith({ users: mockUsers })
    })

    it('returns 500 when User.find fails', async () => {
      User.find.mockReturnValue({
        limit: vi.fn().mockRejectedValue(new Error('DB search error')),
      })

      req.query = { query: 'alex' }

      await AdminUserManagementController.searchUsers(req, res)

      expect(res.status).toHaveBeenCalledWith(500)
      expect(res.json).toHaveBeenCalledWith({ error: 'failed_to_search_users' })
    })
  })
})
