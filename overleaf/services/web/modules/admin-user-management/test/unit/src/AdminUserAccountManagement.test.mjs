vi.mock('../../../../../app/src/Features/Tags/TagsHandler.mjs', () => ({ default: { promises: { createTag: async () => ({ _id: 'tag-1' }), addProjectToTag: async () => {}, addProjectsToTag: async () => {} } } }))
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserSessionsManager from '../../../../../app/src/Features/User/UserSessionsManager.mjs'
import UserAuditLogHandler from '../../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import { getUserById } from '../../../app/src/AdminUserQuery.mjs'
import { NotFoundError } from '../../../app/src/AdminUserGuards.mjs'

vi.mock('../../../app/src/AdminUserFeatures.mjs', () => ({
  effectiveFeatures: vi.fn(async () => ({ githubSync: false })),
  getAdminOverride: async user =>
    user.featuresOverrides?.find(o => o.note === 'admin-panel')?.features ?? {},
}))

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
      projects: { find: vi.fn() },
    },
  }
})

vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: vi.fn(), setInSessionUser: vi.fn() },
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
    promises: { transferOwnership: vi.fn() },
  },
}))

vi.mock('../../../app/src/AdminUserRestorer.mjs', () => ({
  restoreUserAndProjects: vi.fn(),
  purgeDeletedUser: vi.fn(),
}))

vi.mock('../../../app/src/AdminUserQuery.mjs', () => ({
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

import UserDeleter from '../../../../../app/src/Features/User/UserDeleter.mjs'
import OwnershipTransferHandler from '../../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs'
import Settings from '@overleaf/settings'
import AdminUserManagementController from '../../../app/src/AdminUserManagementController.mjs'
import { effectiveFeatures } from '../../../app/src/AdminUserFeatures.mjs'

vi.mock('../../../../../app/src/Features/User/UserSessionsRedis.mjs', () => ({
  default: { client: () => ({}), sessionSetKey: () => 'key' },
}))

vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: { promises: { findAllUsersProjects: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/Editor/EditorRealTimeController.mjs', () => ({
  default: { emitToRoom: vi.fn() },
}))

describe('AdminUserManagementController account parts', () => {
  const callerId = '507f1f77bcf86cd799439099'
  const targetId = '507f1f77bcf86cd799439011'
  const otherId = '507f1f77bcf86cd799439022'

  let req
  let res

  beforeEach(() => {
    vi.clearAllMocks()
    SessionManager.getLoggedInUserId.mockReturnValue(callerId)
    db.users.findOne.mockResolvedValue(undefined)
    db.users.updateOne.mockResolvedValue({ matchedCount: 1 })
    db.users.countDocuments.mockResolvedValue(2)
    req = { params: { userId: targetId }, body: {}, session: {}, ip: '127.0.0.1' }
    res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
  })

  afterEach(() => {
    delete Settings.enableGithubSync
    delete Settings.ldap
    delete Settings.saml
  })

  describe('getUser', () => {
    it('reports effective GitHub sync access separately from a linked account', async () => {
      Settings.enableGithubSync = true
      getUserById.mockResolvedValue({ _id: targetId, features: { github: true } })
      await AdminUserManagementController.getUser(req, res)
      expect(res.json.mock.calls[0][0].user.features).toEqual({ github: true, githubSync: false })
    })

    it('returns login methods and admin-panel overrides without the password hash', async () => {
      getUserById.mockResolvedValue({ _id: targetId, email: 'a@example.com', suspended: false })
      db.users.findOne.mockResolvedValue({
        hashedPassword: 'secret-hash',
        loginCount: 1,
        lastLoginIp: '203.0.113.7',
        featuresOverrides: [
          { note: 'other', features: { compileTimeout: 60 } },
          { note: 'admin-panel', features: { googleDrive: true } },
        ],
      })

      await AdminUserManagementController.getUser(req, res)

      const body = res.json.mock.calls[0][0]
      expect(body.user).toMatchObject({
        authMethods: [{ type: 'local' }],
        hasPassword: true,
        lastLoginIp: '203.0.113.7',
        locked: { details: false, isAdmin: false },
        adminFeatures: { googleDrive: true },
      })
      // the override read with the login state decides the features too
      expect(effectiveFeatures).toHaveBeenCalledWith(targetId, { googleDrive: true })
      expect(db.users.findOne).toHaveBeenCalledTimes(1)
      expect(body.user).not.toHaveProperty('hashedPassword')
      expect(JSON.stringify(body)).not.toContain('secret-hash')
      expect(body.isSelf).toBe(false)
    })

    it('returns empty admin features when no admin-panel override exists', async () => {
      getUserById.mockResolvedValue({ _id: targetId, email: 'a@example.com' })
      db.users.findOne.mockResolvedValue({ loginCount: 0, featuresOverrides: [] })

      await AdminUserManagementController.getUser(req, res)

      const body = res.json.mock.calls[0][0]
      expect(body.user.adminFeatures).toEqual({})
      expect(body.user.hasPassword).toBe(false)
      expect(body.user.authMethods).toEqual([{ type: 'pending' }])
      expect(body.user).not.toHaveProperty('lastLoginIp')
    })
  })

  describe('updateUserProfile', () => {
    it('refuses a name change on an account whose details are locked by SSO', async () => {
      Settings.ldap = { updateUserDetailsOnLogin: true }
      db.users.findOne.mockResolvedValue({ loginCount: 1, first_name: 'Ann', last_name: 'Lee' })
      req.body = { first_name: 'Anne', last_name: 'Lee' }

      await AdminUserManagementController.updateUserProfile(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'sso_locked' })
      expect(db.users.updateOne).not.toHaveBeenCalled()
    })

    it('refreshes the session name when the admin edits their own account', async () => {
      req.params.userId = callerId
      req.body = { first_name: ' Ann ', last_name: 'Lee' }
      getUserById.mockResolvedValue({ _id: callerId, first_name: 'Ann', last_name: 'Lee' })

      await AdminUserManagementController.updateUserProfile(req, res)

      expect(SessionManager.setInSessionUser).toHaveBeenCalledWith(req.session, {
        first_name: 'Ann',
        last_name: 'Lee',
      })
    })

    it('leaves the session alone when the admin edits another account', async () => {
      req.body = { first_name: 'Ann', last_name: 'Lee' }
      getUserById.mockResolvedValue({ _id: targetId, first_name: 'Ann', last_name: 'Lee' })

      await AdminUserManagementController.updateUserProfile(req, res)

      expect(SessionManager.setInSessionUser).not.toHaveBeenCalled()
    })

    it('allows saving unchanged names on a locked account', async () => {
      Settings.ldap = { updateUserDetailsOnLogin: true }
      db.users.findOne.mockResolvedValue({ loginCount: 1, first_name: 'Ann', last_name: 'Lee' })
      getUserById.mockResolvedValue({ _id: targetId, first_name: 'Ann', last_name: 'Lee' })
      req.body = { first_name: 'Ann', last_name: 'Lee' }

      await AdminUserManagementController.updateUserProfile(req, res)

      expect(db.users.updateOne).toHaveBeenCalled()
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        user: { _id: targetId, first_name: 'Ann', last_name: 'Lee' },
      })
    })
  })

  describe('updateAdminStatus', () => {
    it('refuses to change the admin flag of an account locked by SSO', async () => {
      Settings.saml = { attAdmin: true, valAdmin: true }
      db.users.findOne.mockResolvedValue({ samlIdentifiers: [{ providerId: 'x' }] })
      req.body = { isAdmin: true }

      await AdminUserManagementController.updateAdminStatus(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'sso_locked' })
      expect(db.users.updateOne).not.toHaveBeenCalled()
    })
  })

  describe('generatePasswordResetLink', () => {
    it('refuses to generate a reset link for the own account', async () => {
      req.params.userId = callerId

      await AdminUserManagementController.generatePasswordResetLink(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'cannot_reset_own_password' })
      expect(getUserById).not.toHaveBeenCalled()
    })
  })

  describe('deleteUser', () => {
    it('answers 404 when the user vanishes during the deletion', async () => {
      getUserById.mockResolvedValue({ _id: targetId, isAdmin: false, suspended: false })
      UserDeleter.promises.deleteUser.mockRejectedValueOnce(new NotFoundError('user_not_found'))
      req.body = {}

      await AdminUserManagementController.deleteUser(req, res)

      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.json).toHaveBeenCalledWith({ error: 'user_not_found' })
    })

    it('transfers the projects to the given user and reports the count', async () => {
      getUserById.mockImplementation(async id =>
        id === targetId
          ? { _id: targetId, isAdmin: false, suspended: false }
          : { _id: otherId, suspended: false, holdingAccount: false }
      )
      db.users.findOne.mockResolvedValue({ email: 'a@example.com' })
      db.projects.find.mockReturnValue({ toArray: async () => [{ _id: 'p1' }, { _id: 'p2' }] })
      req.body = { sendEmail: true, toUserId: otherId }

      await AdminUserManagementController.deleteUser(req, res)

      expect(OwnershipTransferHandler.promises.transferOwnership).toHaveBeenCalledTimes(2)
      expect(OwnershipTransferHandler.promises.transferOwnership).toHaveBeenCalledWith('p1', otherId, {
        allowTransferToNonCollaborators: true,
        skipEmails: true,
        ipAddress: '127.0.0.1',
        sessionUserId: callerId,
      })
      expect(UserDeleter.promises.deleteUser).toHaveBeenCalledWith(
        expect.objectContaining({ id: targetId }),
        expect.objectContaining({ skipEmail: false })
      )
      expect(res.json).toHaveBeenCalledWith({ success: true, transferredCount: 2 })
    })

    it('rejects an invalid transfer target before deleting anything', async () => {
      getUserById.mockResolvedValue({ _id: targetId, isAdmin: false, suspended: false })
      req.body = { toUserId: targetId }

      await AdminUserManagementController.deleteUser(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_target_user' })
      expect(UserDeleter.promises.deleteUser).not.toHaveBeenCalled()
    })
  })

  describe('batchDeleteUsers', () => {
    it('rejects a transfer target that is also being deleted', async () => {
      req.body = { userIds: [targetId, otherId], toUserId: otherId }

      await AdminUserManagementController.batchDeleteUsers(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_target_user' })
      expect(UserDeleter.promises.deleteUser).not.toHaveBeenCalled()
    })
  })

  describe('getUserSessions', () => {
    it('passes the IP address and session start time through', async () => {
      const sessions = [{ ip_address: '10.0.0.1', session_created: '2026-01-02T03:04:05.000Z' }]
      UserSessionsManager.promises.getAllUserSessions.mockResolvedValue(sessions)

      await AdminUserManagementController.getUserSessions(req, res)

      expect(res.json).toHaveBeenCalledWith({ sessions, count: 1 })
    })
  })
})
