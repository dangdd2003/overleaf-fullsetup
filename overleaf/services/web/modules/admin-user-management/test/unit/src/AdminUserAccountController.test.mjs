import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserUpdater from '../../../../../app/src/Features/User/UserUpdater.mjs'
import UserDeleter from '../../../../../app/src/Features/User/UserDeleter.mjs'
import UserSessionsManager from '../../../../../app/src/Features/User/UserSessionsManager.mjs'
import UserSessionsRedis from '../../../../../app/src/Features/User/UserSessionsRedis.mjs'
import UserAuditLogHandler from '../../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import ProjectGetter from '../../../../../app/src/Features/Project/ProjectGetter.mjs'
import EditorRealTimeController from '../../../../../app/src/Features/Editor/EditorRealTimeController.mjs'
import OwnershipTransferHandler from '../../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs'
import TagsHandler from '../../../../../app/src/Features/Tags/TagsHandler.mjs'
import GoogleDriveOAuthManager from '../../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs'
import { getUserById } from '../../../app/src/AdminUserQuery.mjs'
import {
  setAdminStatus,
  checkTransferTarget,
  deleteAccount,
  transferOwnedProjects,
  AdminUserAccountController,
} from '../../../app/src/AdminUserAccountController.mjs'

const { settings, redisClient } = vi.hoisted(() => ({
  settings: { enableGoogleDriveSync: false, oauthProviders: {} },
  redisClient: { smembers: null, get: null, set: null },
}))

vi.mock('@overleaf/settings', () => ({ default: settings }))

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
      users: { findOne: vi.fn(), updateOne: vi.fn(), countDocuments: vi.fn() },
      projects: { find: vi.fn() },
    },
  }
})

vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: vi.fn() },
}))

vi.mock('../../../../../app/src/Features/User/UserUpdater.mjs', () => ({
  default: { promises: { suspendUser: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/User/UserDeleter.mjs', () => ({
  default: { promises: { deleteUser: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/User/UserSessionsManager.mjs', () => ({
  default: { promises: { removeSessionsFromRedis: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/User/UserSessionsRedis.mjs', () => ({
  default: {
    client: () => redisClient,
    sessionSetKey: user => `UserSessions:{${user._id}}`,
  },
}))

vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: { promises: { addEntry: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: { promises: { findAllUsersProjects: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/Editor/EditorRealTimeController.mjs', () => ({
  default: { emitToRoom: vi.fn() },
}))

vi.mock('../../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs', () => ({
  default: { promises: { transferOwnership: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/Tags/TagsHandler.mjs', () => ({
  default: {
    promises: {
      createTag: vi.fn().mockResolvedValue({ _id: 'tag-1', name: 'transferred-from' }),
      addProjectsToTag: vi.fn(),
    },
  },
}))

vi.mock('../../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs', () => ({
  default: { isLinked: vi.fn(), unlinkAccount: vi.fn() },
}))

vi.mock('../../../app/src/AdminUserQuery.mjs', () => ({
  getUserById: vi.fn(),
}))

describe('AdminUserAccountController', () => {
  const callerId = '507f1f77bcf86cd799439099'
  const targetId = '507f1f77bcf86cd799439011'
  const otherId = '507f1f77bcf86cd799439022'
  const ip = '127.0.0.1'

  let req
  let res

  beforeEach(() => {
    vi.clearAllMocks()
    SessionManager.getLoggedInUserId.mockReturnValue(callerId)
    db.users.findOne.mockResolvedValue({ loginCount: 1, hashedPassword: 'h', isAdmin: true })
    db.users.updateOne.mockResolvedValue({ matchedCount: 1 })
    db.users.countDocuments.mockResolvedValue(2)
    getUserById.mockResolvedValue({ _id: targetId, isAdmin: false, suspended: false })
    ProjectGetter.promises.findAllUsersProjects.mockResolvedValue({ owned: [], readAndWrite: [] })
    redisClient.smembers = vi.fn().mockResolvedValue([])
    redisClient.get = vi.fn()
    redisClient.set = vi.fn()
    req = { params: { userId: targetId }, body: {}, session: {}, ip }
    res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
  })

  afterEach(() => {
    settings.enableGoogleDriveSync = false
    settings.saml = undefined
  })

  describe('setUserSuspended', () => {
    it('rejects a non-boolean suspended flag', async () => {
      req.body = { suspended: 'true' }
      await AdminUserAccountController.setUserSuspended(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_suspended' })
      expect(UserUpdater.promises.suspendUser).not.toHaveBeenCalled()
    })

    it('refuses to suspend the caller own account', async () => {
      getUserById.mockResolvedValue({ _id: callerId, isAdmin: false, suspended: false })
      req.body = { suspended: true }
      await AdminUserAccountController.setUserSuspended(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'cannot_change_own_account' })
      expect(UserUpdater.promises.suspendUser).not.toHaveBeenCalled()
    })

    it('suspends, closes open editors and audits', async () => {
      ProjectGetter.promises.findAllUsersProjects.mockResolvedValue({
        owned: [{ _id: 'p1' }],
        readAndWrite: [{ _id: 'p2' }],
      })
      req.body = { suspended: true }
      await AdminUserAccountController.setUserSuspended(req, res)

      expect(UserUpdater.promises.suspendUser).toHaveBeenCalledWith(targetId, {
        initiatorId: callerId,
        ip,
      })
      expect(ProjectGetter.promises.findAllUsersProjects).toHaveBeenCalledWith(targetId, '_id')
      expect(EditorRealTimeController.emitToRoom).toHaveBeenCalledWith('p1', 'userRemovedFromProject', targetId)
      expect(EditorRealTimeController.emitToRoom).toHaveBeenCalledWith('p2', 'userRemovedFromProject', targetId)
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        targetId,
        'admin-suspend-user',
        callerId,
        ip,
        {}
      )
      expect(res.json).toHaveBeenCalledWith({ success: true, suspended: true })
    })

    it('does nothing when the account is already suspended', async () => {
      getUserById.mockResolvedValue({ _id: targetId, isAdmin: false, suspended: true })
      req.body = { suspended: true }
      await AdminUserAccountController.setUserSuspended(req, res)
      expect(UserUpdater.promises.suspendUser).not.toHaveBeenCalled()
      expect(UserAuditLogHandler.promises.addEntry).not.toHaveBeenCalled()
      expect(res.json).toHaveBeenCalledWith({ success: true, suspended: true })
    })

    it('unlinks Google Drive when the sync is enabled', async () => {
      settings.enableGoogleDriveSync = true
      req.body = { suspended: true }
      await AdminUserAccountController.setUserSuspended(req, res)
      expect(GoogleDriveOAuthManager.unlinkAccount).toHaveBeenCalledWith(targetId)
      expect(res.json).toHaveBeenCalledWith({ success: true, suspended: true })
    })

    it('still suspends when the Google Drive unlink fails', async () => {
      settings.enableGoogleDriveSync = true
      GoogleDriveOAuthManager.unlinkAccount.mockRejectedValueOnce(new Error('drive down'))
      req.body = { suspended: true }
      await AdminUserAccountController.setUserSuspended(req, res)
      expect(UserUpdater.promises.suspendUser).toHaveBeenCalled()
      expect(res.json).toHaveBeenCalledWith({ success: true, suspended: true })
    })

    it('enables a suspended account and unsets the flag', async () => {
      getUserById.mockResolvedValue({ _id: targetId, isAdmin: false, suspended: true })
      req.body = { suspended: false }
      await AdminUserAccountController.setUserSuspended(req, res)
      expect(db.users.updateOne).toHaveBeenCalledWith(
        { _id: targetId },
        { $unset: { suspended: true } }
      )
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        targetId,
        'admin-enable-user',
        callerId,
        ip,
        {}
      )
      expect(res.json).toHaveBeenCalledWith({ success: true, suspended: false })
    })

    it('refuses to suspend the last active admin', async () => {
      getUserById.mockResolvedValue({ _id: targetId, isAdmin: true, suspended: false, loginCount: 3 })
      db.users.countDocuments.mockResolvedValue(1)
      req.body = { suspended: true }
      await AdminUserAccountController.setUserSuspended(req, res)
      expect(res.status).toHaveBeenCalledWith(403)
      expect(res.json).toHaveBeenCalledWith({ error: 'cannot_modify_last_admin' })
      expect(UserUpdater.promises.suspendUser).not.toHaveBeenCalled()
    })

    it('rejects a suspension if the reservation finds no active admin', async () => {
      getUserById.mockResolvedValue({ _id: targetId, isAdmin: true, suspended: false, loginCount: 3 })
      db.users.countDocuments.mockResolvedValueOnce(2).mockResolvedValueOnce(0)
      req.body = { suspended: true }
      await AdminUserAccountController.setUserSuspended(req, res)
      expect(res.status).toHaveBeenCalledWith(403)
      expect(res.json).toHaveBeenCalledWith({ error: 'cannot_modify_last_admin' })
      expect(db.users.updateOne).not.toHaveBeenCalled()
    })

    it('returns 404 for an unknown user', async () => {
      getUserById.mockResolvedValue(null)
      req.body = { suspended: true }
      await AdminUserAccountController.setUserSuspended(req, res)
      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.json).toHaveBeenCalledWith({ error: 'user_not_found' })
    })
  })

  describe('batchSetSuspended', () => {
    it('rejects an empty list', async () => {
      req.body = { userIds: [], suspended: true }
      await AdminUserAccountController.batchSetSuspended(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_user_ids' })
    })

    it('rejects more than 500 users', async () => {
      req.body = { userIds: Array(501).fill(targetId), suspended: true }
      await AdminUserAccountController.batchSetSuspended(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'too_many_users' })
    })

    it('skips the caller and reports invalid and failed ids', async () => {
      getUserById.mockImplementation(async id =>
        id === otherId ? { _id: otherId, isAdmin: false, suspended: false } : null
      )
      req.body = { userIds: [callerId, 'bad', otherId, targetId], suspended: true }
      await AdminUserAccountController.batchSetSuspended(req, res)

      expect(UserUpdater.promises.suspendUser).toHaveBeenCalledTimes(1)
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        updatedCount: 1,
        skippedSelf: true,
        failed: [
          { userId: 'bad', reason: 'invalid_user_id' },
          { userId: targetId, reason: 'user_not_found' },
        ],
      })
    })
  })

  describe('setAdminStatus', () => {
    it('refuses to demote the caller', async () => {
      const err = await setAdminStatus(callerId, callerId, false, ip).catch(e => e)
      expect(err.message).toBe('cannot_demote_self')
      expect(db.users.updateOne).not.toHaveBeenCalled()
    })

    it('refuses to demote the caller given in uppercase', async () => {
      const ownId = '507f191e810c19729de860ea'
      const err = await setAdminStatus(ownId, ownId.toUpperCase(), false, ip).catch(e => e)
      expect(err.message).toBe('cannot_demote_self')
      expect(db.users.updateOne).not.toHaveBeenCalled()
    })

    it('rejects a demotion before writing when no active admin remains', async () => {
      db.users.countDocuments.mockResolvedValueOnce(0)
      const err = await setAdminStatus(callerId, targetId, false, ip).catch(e => e)
      expect(err.message).toBe('cannot_modify_last_admin')
      expect(db.users.updateOne).not.toHaveBeenCalled()
      expect(UserSessionsManager.promises.removeSessionsFromRedis).not.toHaveBeenCalled()
    })

    it('removes the sessions of a demoted user', async () => {
      await setAdminStatus(callerId, targetId, false, ip)
      expect(UserSessionsManager.promises.removeSessionsFromRedis).toHaveBeenCalledWith({
        _id: expect.objectContaining({ id: targetId }),
      })
      expect(redisClient.smembers).not.toHaveBeenCalled()
    })

    it('sets isAdmin in the live sessions of a promoted user', async () => {
      const session = { passport: { user: { _id: targetId, isAdmin: false } } }
      redisClient.smembers = vi.fn().mockResolvedValue(['sess:1'])
      redisClient.get = vi.fn().mockResolvedValue(JSON.stringify(session))
      redisClient.set = vi.fn().mockResolvedValue('OK')

      await setAdminStatus(callerId, targetId, true, ip)

      expect(redisClient.smembers).toHaveBeenCalledWith(`UserSessions:{${targetId}}`)
      expect(redisClient.set).toHaveBeenCalledWith(
        'sess:1',
        JSON.stringify({ passport: { user: { _id: targetId, isAdmin: true } } }),
        'KEEPTTL',
        'XX'
      )
      expect(UserSessionsManager.promises.removeSessionsFromRedis).not.toHaveBeenCalled()
    })
  })

  describe('batchSetAdminStatus', () => {
    it('rejects a non-boolean isAdmin', async () => {
      req.body = { userIds: [targetId], isAdmin: 'yes' }
      await AdminUserAccountController.batchSetAdminStatus(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_admin_status' })
    })

    it('reports SSO-locked admin flags as failures', async () => {
      settings.saml = { attAdmin: true, valAdmin: true }
      db.users.findOne.mockResolvedValue({ samlIdentifiers: [{ providerId: 'x' }] })
      req.body = { userIds: [targetId], isAdmin: true }
      await AdminUserAccountController.batchSetAdminStatus(req, res)
      expect(db.users.updateOne).not.toHaveBeenCalled()
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        updatedCount: 0,
        skippedSelf: false,
        failed: [{ userId: targetId, reason: 'sso_locked' }],
      })
    })

    it('skips the caller given in uppercase', async () => {
      const ownId = '507f191e810c19729de860ea'
      SessionManager.getLoggedInUserId.mockReturnValue(ownId)
      req.body = { userIds: [` ${ownId.toUpperCase()} `], isAdmin: false }
      await AdminUserAccountController.batchSetAdminStatus(req, res)
      expect(db.users.updateOne).not.toHaveBeenCalled()
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        updatedCount: 0,
        skippedSelf: true,
        failed: [],
      })
    })

    it('grants admin, skips the caller and counts the updates', async () => {
      req.body = { userIds: [callerId, targetId, otherId], isAdmin: true }
      await AdminUserAccountController.batchSetAdminStatus(req, res)
      expect(db.users.updateOne).toHaveBeenCalledTimes(2)
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        updatedCount: 2,
        skippedSelf: true,
        failed: [],
      })
    })
  })

  describe('checkTransferTarget', () => {
    it('rejects a target that is being deleted, given in uppercase', async () => {
      const id = '507f191e810c19729de860ea'
      const err = await checkTransferTarget(id.toUpperCase(), [id]).catch(e => e)
      expect(err.message).toBe('invalid_target_user')
      expect(getUserById).not.toHaveBeenCalled()
    })

    it('returns null when no target is given', async () => {
      expect(await checkTransferTarget(undefined, [targetId])).toBeNull()
    })

    it('rejects an invalid, deleted, missing, suspended or holding target', async () => {
      expect((await checkTransferTarget('nope', [targetId]).catch(e => e)).message).toBe('invalid_target_user')
      expect((await checkTransferTarget(targetId, [targetId]).catch(e => e)).message).toBe('invalid_target_user')
      expect((await checkTransferTarget(targetId, [` ${targetId}`]).catch(e => e)).message).toBe('invalid_target_user')
      getUserById.mockResolvedValueOnce(null)
      expect((await checkTransferTarget(otherId, [targetId]).catch(e => e)).message).toBe('invalid_target_user')
      getUserById.mockResolvedValueOnce({ _id: otherId, suspended: true })
      expect((await checkTransferTarget(otherId, [targetId]).catch(e => e)).message).toBe('invalid_target_user')
      getUserById.mockResolvedValueOnce({ _id: otherId, holdingAccount: true })
      expect((await checkTransferTarget(otherId, [targetId]).catch(e => e)).message).toBe('invalid_target_user')
    })

    it('returns the id of a usable target', async () => {
      getUserById.mockResolvedValueOnce({ _id: otherId })
      expect(await checkTransferTarget(otherId, [targetId])).toBe(otherId)
    })
  })

  describe('deleteAccount', () => {
    const user = { _id: targetId, email: 'a@example.com' }

    it('transfers projects before deleting and reports the count', async () => {
      TagsHandler.promises.createTag.mockResolvedValue({ _id: 'tag-1', name: 'transferred-from' })
      db.projects.find.mockReturnValue({ toArray: async () => [{ _id: 'p1' }, { _id: 'p2' }, { _id: 'p3' }] })
      const count = await deleteAccount(callerId, user, { sendEmail: false, toUserId: otherId }, ip)

      expect(count).toBe(3)
      expect(OwnershipTransferHandler.promises.transferOwnership).toHaveBeenCalledTimes(3)
      expect(TagsHandler.promises.createTag).toHaveBeenCalled()
      expect(OwnershipTransferHandler.promises.transferOwnership).toHaveBeenCalledWith('p1', otherId, {
        allowTransferToNonCollaborators: true,
        skipEmails: true,
        ipAddress: ip,
        sessionUserId: callerId,
      })
      expect(UserDeleter.promises.deleteUser.mock.invocationCallOrder[0]).toBeGreaterThan(
        OwnershipTransferHandler.promises.transferOwnership.mock.invocationCallOrder[2]
      )
      expect(UserDeleter.promises.deleteUser).toHaveBeenCalledWith(expect.objectContaining({ id: targetId }), {
        ipAddress: ip,
        deleterUser: { _id: callerId },
        skipEmail: true,
        force: true,
      })
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.objectContaining({ id: targetId }),
        'admin-delete-user',
        callerId,
        ip,
        { sendEmail: false, toUserId: otherId, transferredCount: 3 }
      )
    })

    it('sends the deletion email when asked and does not transfer without a target', async () => {
      const count = await deleteAccount(callerId, user, { sendEmail: true, toUserId: null }, ip)
      expect(count).toBe(0)
      expect(OwnershipTransferHandler.promises.transferOwnership).not.toHaveBeenCalled()
      expect(UserDeleter.promises.deleteUser).toHaveBeenCalledWith(
        expect.objectContaining({ id: targetId }),
        expect.objectContaining({ skipEmail: false })
      )
    })
  })

  describe('transferOwnedProjects', () => {
    it('tags the new owner, moves each project as the admin and reports the count', async () => {
      db.users.findOne.mockResolvedValueOnce({ email: 'a@example.com' })
      db.projects.find.mockReturnValue({ toArray: async () => [{ _id: 'p1' }, { _id: 'p2' }] })
      TagsHandler.promises.createTag.mockResolvedValue({ _id: 'tag-1', name: 'transferred-from-a@example.com' })

      const result = await transferOwnedProjects(targetId, otherId, { sessionUserId: callerId, ipAddress: ip })

      expect(result).toEqual({ projectCount: 2, newTagName: 'transferred-from-a@example.com' })
      expect(TagsHandler.promises.createTag).toHaveBeenCalledWith(
        otherId,
        'transferred-from-a@example.com',
        '#434AF0',
        { truncate: true }
      )
      expect(TagsHandler.promises.addProjectsToTag).toHaveBeenCalledWith(otherId, 'tag-1', ['p1', 'p2'])
      expect(OwnershipTransferHandler.promises.transferOwnership).toHaveBeenCalledTimes(2)
      expect(OwnershipTransferHandler.promises.transferOwnership).toHaveBeenCalledWith('p2', otherId, {
        allowTransferToNonCollaborators: true,
        skipEmails: true,
        ipAddress: ip,
        sessionUserId: callerId,
      })
    })

    it('creates no tag and moves nothing for a user with no projects', async () => {
      db.projects.find.mockReturnValue({ toArray: async () => [] })
      const result = await transferOwnedProjects(targetId, otherId, { sessionUserId: callerId, ipAddress: ip })

      expect(result).toEqual({ projectCount: 0, newTagName: undefined })
      expect(TagsHandler.promises.createTag).not.toHaveBeenCalled()
      expect(OwnershipTransferHandler.promises.transferOwnership).not.toHaveBeenCalled()
    })
  })
})
