vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({ default: { promises: { findAllUsersProjects: async () => ({}) } } }))
vi.mock('../../../../../app/src/Features/Editor/EditorRealTimeController.mjs', () => ({ default: { emitToRoom: () => {} } }))
vi.mock('../../../../../app/src/Features/Tags/TagsHandler.mjs', () => ({ default: { promises: { createTag: async () => ({ _id: 'tag-1' }), addProjectToTag: async () => {} } } }))
vi.mock('../../../app/src/AdminUserFeatures.mjs', async importOriginal => ({ ...(await importOriginal()), effectiveAccessFeatures: async () => ({}) }))
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserSessionsManager from '../../../../../app/src/Features/User/UserSessionsManager.mjs'
import UserAuditLogHandler from '../../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import { countUsersByStatus, getActiveUsers, getUserById } from '../../../app/src/AdminUserQuery.mjs'

vi.mock('@overleaf/settings', () => ({
  default: { siteUrl: 'https://overleaf.example.com' },
}))

vi.mock('@overleaf/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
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
    getCollectionInternal: vi.fn(async () => ({ insertOne: vi.fn(), deleteOne: vi.fn(), distinct: async () => [] })),
    db: {
      users: {
        updateOne: vi.fn(),
        findOne: vi.fn(),
        countDocuments: vi.fn(),
      },
      deletedUsers: {
        findOne: vi.fn(),
        updateOne: vi.fn(async () => ({ modifiedCount: 0 })),
      },
    },
  }
})

vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: vi.fn() },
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
  default: { promises: { deleteUser: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: { promises: { addEntry: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/Security/OneTimeTokenHandler.mjs', () => ({
  default: { promises: { getNewToken: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({
  default: { promises: { getUser: vi.fn(), getUserByAnyEmail: vi.fn() } },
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
  default: { parseEmail: vi.fn(email => email) },
}))

vi.mock('../../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs', () => ({
  default: {
    promises: { transferOwnership: vi.fn(), transferAllProjectsToUser: vi.fn() },
  },
}))

vi.mock('../../../app/src/AdminUserRestorer.mjs', () => ({
  restoreUserAndProjects: vi.fn(),
  purgeDeletedUser: vi.fn(),
}))

vi.mock('../../../app/src/AdminUserQuery.mjs', () => ({
  countUsersByStatus: vi.fn(),
  getActiveUsers: vi.fn(),
  getDeletedUsers: vi.fn(),
  getUserById: vi.fn(),
  escapeRegExp: vi.fn(str => str),
}))

vi.mock('../../../../../app/src/models/Project.mjs', () => ({
  Project: { find: vi.fn(), countDocuments: vi.fn(), exists: vi.fn() },
}))

vi.mock('../../../../../app/src/models/User.mjs', () => ({
  User: { find: vi.fn(), updateOne: vi.fn() },
}))

vi.mock('../../../../../app/src/models/UserAuditLogEntry.mjs', () => ({
  UserAuditLogEntry: { find: vi.fn(), countDocuments: vi.fn() },
}))

vi.mock('../../../../../app/src/Features/User/UserCreator.mjs', () => ({
  default: { promises: { createNewUser: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/Authentication/AuthenticationManager.mjs', () => ({
  default: { hashPassword: vi.fn(), validatePassword: vi.fn() },
}))

import AdminUserManagementController from '../../../app/src/AdminUserManagementController.mjs'

describe('AdminUserManagementController', () => {
  const callerId = '507f1f77bcf86cd799439099'
  const targetUserId = '507f1f77bcf86cd799439011'

  let req
  let res
  let next

  beforeEach(() => {
    vi.clearAllMocks()
    SessionManager.getLoggedInUserId.mockReturnValue(callerId)
    req = {
      params: { userId: targetUserId },
      body: {},
      session: {},
      ip: '127.0.0.1',
    }
    res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      render: vi.fn().mockReturnThis(),
    }
    next = vi.fn()
  })

  it('does not preload active accounts for a deleted-list URL', async () => {
    req.query = { status: 'deleted' }
    await AdminUserManagementController.renderUserListPage(req, res, next)
    expect(getActiveUsers).not.toHaveBeenCalled()
    expect(res.render).toHaveBeenCalled()
  })

  it('preloads the page size selected in the directory footer on reload', async () => {
    req.query = { page: '2', pageSize: '50' }
    await AdminUserManagementController.renderUserListPage(req, res, next)
    expect(getActiveUsers).toHaveBeenCalledWith(expect.objectContaining({ page: '2', limit: '50' }))
  })

  describe('generatePasswordResetLink', () => {
    it.each([
      { hashedPassword: 'hash', loginCount: 0 },
      { hashedPassword: 'hash', loginCount: 1, suspended: true },
      { loginCount: 1 },
    ])('rejects an ineligible account: %o', async user => {
      db.users.findOne.mockResolvedValueOnce({ _id: targetUserId, email: 'user@example.com', ...user })
      await AdminUserManagementController.generatePasswordResetLink(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'not_eligible_for_reset' })
      expect(UserAuditLogHandler.promises.addEntry).not.toHaveBeenCalled()
    })

    it('rejects the caller', async () => {
      req.params.userId = callerId
      await AdminUserManagementController.generatePasswordResetLink(req, res)
      expect(res.json).toHaveBeenCalledWith({ error: 'cannot_reset_own_password' })
      expect(db.users.findOne).not.toHaveBeenCalled()
    })

    it('generates a reset link for an eligible local account', async () => {
      db.users.findOne.mockResolvedValueOnce({ _id: targetUserId, email: 'user@example.com', hashedPassword: 'hash', loginCount: 1 })
      await AdminUserManagementController.generatePasswordResetLink(req, res)
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ resetUrl: expect.stringContaining('/user/password/set?') }))
    })
  })

  describe('renderUserDetailPage', () => {
    it('forwards unexpected errors to next(err)', async () => {
      const boom = new Error('db failure')
      getUserById.mockRejectedValue(boom)

      await AdminUserManagementController.renderUserDetailPage(req, res, next)

      expect(next).toHaveBeenCalledWith(boom)
      expect(res.render).not.toHaveBeenCalled()
    })
  })

  describe('deleted users on the account page', () => {
    const archivedRecord = {
      _id: 'rec-1',
      deleterData: {
        deletedAt: new Date('2026-03-01T10:00:00Z'),
        deleterId: 'admin-1',
        deleterIpAddress: '198.51.100.7',
      },
      user: {
        _id: targetUserId,
        email: 'ada@example.com',
        emails: [{ email: 'ada@example.com' }, { email: 'ada@home.example' }],
        first_name: 'Ada',
        hashedPassword: 'secret-hash',
        loginCount: 2,
      },
    }

    it('renders the account page when only the deleted record has the id', async () => {
      getUserById.mockResolvedValue(null)
      db.deletedUsers.findOne.mockResolvedValueOnce(archivedRecord)

      await AdminUserManagementController.renderUserDetailPage(req, res, next)

      expect(res.status).not.toHaveBeenCalled()
      expect(res.render).toHaveBeenCalledWith(
        expect.stringContaining('user_detail'),
        expect.objectContaining({ targetUserId })
      )
    })

    it('renders a 404 when neither the users nor the deleted users have the id', async () => {
      getUserById.mockResolvedValue(null)

      await AdminUserManagementController.renderUserDetailPage(req, res, next)

      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.render).toHaveBeenCalledWith('general/404')
    })

    it('returns the archived account with its deleter and no password hash', async () => {
      getUserById.mockResolvedValue(null)
      db.deletedUsers.findOne.mockResolvedValueOnce(archivedRecord)
      db.users.findOne.mockResolvedValueOnce({
        _id: 'admin-1',
        email: 'admin@example.com',
      })

      await AdminUserManagementController.getUser(req, res)

      const body = res.json.mock.calls[0][0]
      expect(body.user.hashedPassword).toBeUndefined()
      expect(body.user).toMatchObject({
        deleted: true,
        hasPassword: true,
        deletedAt: archivedRecord.deleterData.deletedAt,
        deleter: {
          id: 'admin-1',
          email: 'admin@example.com',
          ipAddress: '198.51.100.7',
        },
        first_name: 'Ada',
        emails: archivedRecord.user.emails,
      })
      expect(body.isSelf).toBe(false)
    })

    it('returns 404 from getUser when neither the users nor the deleted users have the id', async () => {
      getUserById.mockResolvedValue(null)

      await AdminUserManagementController.getUser(req, res)

      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.json).toHaveBeenCalledWith({ error: 'user_not_found' })
    })

    it('lists the external ids of an active account', async () => {
      getUserById.mockResolvedValue({ _id: targetUserId, email: 'ada@example.com' })
      db.users.findOne.mockResolvedValueOnce({
        samlIdentifiers: [{ externalUserId: 'saml-1' }],
        thirdPartyIdentifiers: [{ providerId: 'github', externalUserId: 'gh-1' }],
      })

      await AdminUserManagementController.getUser(req, res)

      const body = res.json.mock.calls[0][0]
      expect(body.user.identifiers).toEqual([
        { type: 'saml', externalUserId: 'saml-1' },
        { type: 'oidc', providerId: 'github', name: 'github', externalUserId: 'gh-1' },
      ])
    })
  })

  describe('getOverview', () => {
    it('responds with site-wide user counts', async () => {
      const users = { all: 10, active: 4, deleted: 1 }
      countUsersByStatus.mockResolvedValue(users)
      const next = vi.fn()
      await AdminUserManagementController.getOverview(req, res, next)
      expect(res.json).toHaveBeenCalledWith({ users })
      expect(next).not.toHaveBeenCalled()
    })

    it('passes errors to next', async () => {
      const err = new Error('db down')
      countUsersByStatus.mockRejectedValue(err)
      const next = vi.fn()
      await AdminUserManagementController.getOverview(req, res, next)
      expect(next).toHaveBeenCalledWith(err)
      expect(res.json).not.toHaveBeenCalled()
    })
  })

  describe('updateUserProfile', () => {
    it('returns 404 user_not_found without writing an audit entry when matchedCount is 0', async () => {
      req.body = { first_name: 'Alice', last_name: 'Smith' }
      db.users.updateOne.mockResolvedValue({ matchedCount: 0 })

      await AdminUserManagementController.updateUserProfile(req, res)

      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.json).toHaveBeenCalledWith({ error: 'user_not_found' })
      expect(UserAuditLogHandler.promises.addEntry).not.toHaveBeenCalled()
    })
  })

  describe('updateAdminStatus', () => {
    it('returns 404 user_not_found without revoking sessions or writing an audit entry when matchedCount is 0', async () => {
      req.body = { isAdmin: false }
      db.users.findOne.mockResolvedValue({ isAdmin: false, suspended: false })
      db.users.countDocuments.mockResolvedValue(2)
      db.users.updateOne.mockResolvedValue({ matchedCount: 0 })

      await AdminUserManagementController.updateAdminStatus(req, res)

      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.json).toHaveBeenCalledWith({ error: 'user_not_found' })
      expect(
        UserSessionsManager.promises.removeSessionsFromRedis
      ).not.toHaveBeenCalled()
      expect(UserAuditLogHandler.promises.addEntry).not.toHaveBeenCalled()
    })
  })
})
