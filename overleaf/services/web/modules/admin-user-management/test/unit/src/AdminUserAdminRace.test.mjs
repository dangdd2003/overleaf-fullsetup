import { describe, it, expect, vi, beforeEach } from 'vitest'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserUpdater from '../../../../../app/src/Features/User/UserUpdater.mjs'
import UserDeleter from '../../../../../app/src/Features/User/UserDeleter.mjs'
import UserSessionsManager from '../../../../../app/src/Features/User/UserSessionsManager.mjs'
import ProjectGetter from '../../../../../app/src/Features/Project/ProjectGetter.mjs'
import { getUserById } from '../../../app/src/AdminUserQuery.mjs'
import {
  setAdminStatus,
  deleteAccount,
  AdminUserAccountController,
} from '../../../app/src/AdminUserAccountController.mjs'

const { settings, redisClient, locks } = vi.hoisted(() => ({
  locks: { insertOne: vi.fn(), deleteOne: vi.fn(), distinct: vi.fn() },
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
    getCollectionInternal: vi.fn(async () => locks),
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

describe('active administrator coordination', () => {
  const caller = '507f1f77bcf86cd799439099'
  const a = '507f1f77bcf86cd799439011'
  const b = '507f1f77bcf86cd799439022'
  let users
  let held

  beforeEach(() => {
    vi.resetAllMocks()
    users = new Map([a, b].map(id => [id, { _id: id, isAdmin: true, suspended: false, loginCount: 1 }]))
    held = new Map()
    locks.insertOne.mockImplementation(async ({ _id, owner }) => {
      if (held.has(String(_id))) throw Object.assign(new Error('duplicate'), { code: 11000 })
      held.set(String(_id), owner)
    })
    locks.distinct.mockImplementation(async () => [...held.keys()])
    locks.deleteOne.mockImplementation(async ({ _id, owner }) => {
      if (held.get(String(_id)) === owner) held.delete(String(_id))
    })
    getUserById.mockImplementation(async id => {
      const user = users.get(String(id))
      return user ? { ...user } : null
    })
    db.users.findOne.mockImplementation(async query => {
      const user = users.get(String(query._id))
      return user ? { ...user, loginCount: 1, hashedPassword: 'h' } : null
    })
    db.users.countDocuments.mockImplementation(async query => {
      const reserved = query._id?.$nin.map(String) ?? []
      return [...users.values()].filter(u => u.isAdmin && !u.suspended && !reserved.includes(u._id)).length
    })
    db.users.updateOne.mockImplementation(async (query, update) => {
      const user = users.get(String(query._id))
      if (!user || (query.isAdmin !== undefined && user.isAdmin !== query.isAdmin) || (query.suspended && user.suspended)) return { matchedCount: 0 }
      Object.assign(user, update.$set || {})
      for (const key of Object.keys(update.$unset || {})) delete user[key]
      return { matchedCount: 1 }
    })
    SessionManager.getLoggedInUserId.mockReturnValue(caller)
    ProjectGetter.promises.findAllUsersProjects.mockResolvedValue({})
    UserUpdater.promises.suspendUser.mockImplementation(async id => { users.get(String(id)).suspended = true })
    UserDeleter.promises.deleteUser.mockImplementation(async id => { users.delete(String(id)) })
  })

  function response() { return { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() } }
  function request(id, body) { return { params: { userId: id }, body, session: {}, ip: '127.0.0.1' } }
  function count() { return [...users.values()].filter(u => u.isAdmin && !u.suspended).length }

  it('reserves deletion before side effects and blocks concurrent demotion and suspension', async () => {
    let proceed, entered
    const started = new Promise(resolve => { entered = resolve })
    UserDeleter.promises.deleteUser.mockImplementation(async id => {
      entered()
      await new Promise(resolve => { proceed = resolve })
      users.delete(String(id))
    })
    const deleting = deleteAccount(caller, users.get(a), {}, 'ip')
    await started
    expect(users.get(a).isAdmin).toBe(true)
    await expect(setAdminStatus(caller, a, false, 'ip')).to.be.rejectedWith(Error, 'admin_change_in_progress')
    await expect(setAdminStatus(caller, b, false, 'ip')).to.be.rejectedWith(Error, 'cannot_modify_last_admin')
    const res = response()
    await AdminUserAccountController.setUserSuspended(request(b, { suspended: true }), res)
    expect(res.status).toHaveBeenCalledWith(403)
    proceed()
    await deleting
    expect(count()).toBe(1)
    await expect(setAdminStatus(caller, b, false, 'ip')).to.be.rejectedWith(Error, 'cannot_modify_last_admin')
  })

  it('never removes both active administrators in concurrent deletes', async () => {
    await Promise.allSettled([a, b].map(id => deleteAccount(caller, users.get(id), {}, 'ip')))
    expect(count()).toBeGreaterThan(0)
    expect(held.size).toBe(0)
  })

  it('rolls back the reservation when deletion fails', async () => {
    UserDeleter.promises.deleteUser.mockRejectedValue(new Error('delete failed'))
    await expect(deleteAccount(caller, users.get(a), {}, 'ip')).to.be.rejectedWith(Error, 'delete failed')
    expect(count()).toBe(2)
    expect(held.size).toBe(0)
  })

  it('preserves the admin role if suspension fails before or after the suspension write', async () => {
    UserUpdater.promises.suspendUser.mockRejectedValueOnce(new Error('before write'))
    let res = response()
    await AdminUserAccountController.setUserSuspended(request(a, { suspended: true }), res)
    expect(count()).toBe(2)
    expect(users.get(a).isAdmin).toBe(true)
    UserUpdater.promises.suspendUser.mockImplementationOnce(async () => { users.get(a).suspended = true; throw new Error('after write') })
    res = response()
    await AdminUserAccountController.setUserSuspended(request(a, { suspended: true }), res)
    expect(users.get(a)).toMatchObject({ isAdmin: true, suspended: true })
    expect(count()).toBe(1)
  })

  it('rolls back demotion on a session failure', async () => {
    UserSessionsManager.promises.removeSessionsFromRedis.mockRejectedValue(new Error('redis failed'))
    await expect(setAdminStatus(caller, a, false, 'ip')).to.be.rejectedWith(Error, 'redis failed')
    expect(count()).toBe(2)
  })

  it('protects the last admin in batch suspension', async () => {
    const res = response()
    await AdminUserAccountController.batchSetSuspended(request(a, { userIds: [a, b], suspended: true }), res)
    expect(count()).toBe(1)
    expect(res.json.mock.calls[0][0]).toMatchObject({ updatedCount: 1, failed: [{ userId: b, reason: 'cannot_modify_last_admin' }] })
  })

  it('fails closed if lock acquisition fails', async () => {
    locks.insertOne.mockRejectedValue(new Error('database unavailable'))
    await expect(deleteAccount(caller, users.get(a), {}, 'ip')).to.be.rejectedWith(Error, 'database unavailable')
    expect(count()).toBe(2)
    expect(UserDeleter.promises.deleteUser).not.toHaveBeenCalled()
  })
})
