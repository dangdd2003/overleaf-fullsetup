import { describe, it, expect, vi, beforeEach } from 'vitest'
import Settings from '@overleaf/settings'
import AdminUserIntegrationsController from '../../../app/src/AdminUserIntegrationsController.mjs'
import { getUserById } from '../../../app/src/AdminUserQuery.mjs'
import PersonalAccessTokenManager from '../../../../../app/src/Features/PersonalAccessToken/PersonalAccessTokenManager.mjs'
import UserAuditLogHandler from '../../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import OwnershipTransferHandler from '../../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs'
import GoogleDriveOAuthManager from '../../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs'
import GitHubCredentialsManager from '../../../../github-sync/app/src/GitHubCredentialsManager.mjs'
import { db, ObjectId } from '../../../../../app/src/infrastructure/mongodb.mjs'

vi.mock('@overleaf/settings', () => ({
  default: { enableGoogleDriveSync: true, enableGithubSync: true },
}))
vi.mock('@overleaf/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: session => session.userId },
}))
vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: { promises: { addEntry: vi.fn(async () => {}) } },
}))
vi.mock('../../../../../app/src/Features/PersonalAccessToken/PersonalAccessTokenManager.mjs', () => ({
  default: { promises: { listTokens: vi.fn() } },
}))
vi.mock('../../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs', () => ({
  default: { promises: { transferAllProjectsToUser: vi.fn() } },
}))
vi.mock('../../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs', () => ({
  default: { isLinked: vi.fn(), unlinkAccount: vi.fn(async () => ({ success: true })) },
}))
vi.mock('../../../../github-sync/app/src/GitHubCredentialsManager.mjs', () => ({
  default: { promises: { getCredentials: vi.fn() } },
}))
vi.mock('../../../app/src/AdminUserQuery.mjs', () => ({
  getUserById: vi.fn(),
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
  return { ObjectId: MockObjectId, db: { users: { findOne: vi.fn() } } }
})
vi.mock('../../../../references/app/src/ReferencesAccess.mjs', () => ({
  PROVIDERS: ['zotero', 'mendeley'],
  isProviderConfigured: vi.fn(provider => provider === 'zotero'),
}))

vi.mock('../../../../references/app/src/ProvidersController.mjs', () => ({
  unlinkAccount: vi.fn(),
}))

vi.mock('../../../../gitlab-sync/app/src/GitLabCredentialsManager.mjs', () => ({
  default: { promises: { getCredentials: vi.fn(), deleteCredentials: vi.fn() } },
}))
vi.mock('../../../../gitlab-sync/app/src/GitLabSyncProvider.mjs', () => ({
  manager: { promises: { unlinkAccount: vi.fn() } },
}))

vi.mock('../../../../nextcloud-sync/app/src/models/NextcloudSyncModels.mjs', () => ({
  NextcloudCredentials: { findOne: vi.fn() },
}))
vi.mock('../../../../nextcloud-sync/app/src/NextcloudAccount.mjs', () => ({
  default: { unlink: vi.fn() },
}))

const USER_ID = '507f1f77bcf86cd799439011'
const TARGET_ID = '507f1f77bcf86cd799439012'
const OTHER_ID = '507f1f77bcf86cd799439013'
const ADMIN_ID = '507f1f77bcf86cd799439099'

function makeRes() {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }
}

describe('AdminUserIntegrationsController', () => {
  let req
  let res

  beforeEach(() => {
    vi.clearAllMocks()
    Settings.enableGoogleDriveSync = true
    Settings.enableGithubSync = true
    getUserById.mockImplementation(async id =>
      [USER_ID, TARGET_ID, OTHER_ID].includes(id)
        ? { _id: id, email: `${id}@example.com` }
        : null
    )
    req = {
      params: { userId: USER_ID },
      body: {},
      session: { userId: ADMIN_ID },
      ip: '127.0.0.1',
    }
    res = makeRes()
  })

  it('reports and unlinks GitLab credentials with an audit entry', async () => {
    Settings.enableGitlabSync = true
    try {
      const { default: manager } = await import('../../../../gitlab-sync/app/src/GitLabCredentialsManager.mjs')
      manager.promises.getCredentials.mockResolvedValue({})
      PersonalAccessTokenManager.promises.listTokens.mockResolvedValue([])
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: false })
      await AdminUserIntegrationsController.getIntegrations(req, res)
      expect(res.json.mock.calls[0][0].linked.gitlab).toBe(true)
      req.params.provider = 'gitlab'
      await AdminUserIntegrationsController.unlinkProvider(req, res)
      // as the user's own unlink: credentials and server-side clones
      const { manager: syncManager } = await import('../../../../gitlab-sync/app/src/GitLabSyncProvider.mjs')
      expect(syncManager.promises.unlinkAccount).toHaveBeenCalledWith(USER_ID)
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.any(ObjectId), 'admin-unlink-integration', ADMIN_ID, req.ip, { provider: 'gitlab' }
      )
    } finally {
      Settings.enableGitlabSync = false
    }
  })

  it('reports and unlinks a Nextcloud account', async () => {
    Settings.enableNextcloudSync = true
    try {
      const { NextcloudCredentials } = await import('../../../../nextcloud-sync/app/src/models/NextcloudSyncModels.mjs')
      const { default: account } = await import('../../../../nextcloud-sync/app/src/NextcloudAccount.mjs')
      NextcloudCredentials.findOne.mockResolvedValue({})
      PersonalAccessTokenManager.promises.listTokens.mockResolvedValue([])
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: false })
      await AdminUserIntegrationsController.getIntegrations(req, res)
      expect(res.json.mock.calls[0][0].linked.nextcloud).toBe(true)
      req.params.provider = 'nextcloud'
      await AdminUserIntegrationsController.unlinkProvider(req, res)
      expect(account.unlink).toHaveBeenCalledWith(USER_ID)
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.any(ObjectId), 'admin-unlink-integration', ADMIN_ID, req.ip, { provider: 'nextcloud' }
      )
    } finally {
      Settings.enableNextcloudSync = false
    }
  })

  it('reports the configured reference managers only while References is on', async () => {
    PersonalAccessTokenManager.promises.listTokens.mockResolvedValue([])
    GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: false })
    db.users.findOne.mockResolvedValue({ refProviders: { zotero: {}, mendeley: {} } })
    Settings.enableReferences = true
    try {
      await AdminUserIntegrationsController.getIntegrations(req, res)
      const { linked } = res.json.mock.calls[0][0]
      expect(linked.zotero).toBe(true)
      expect(linked).not.toHaveProperty('mendeley')
      expect(db.users.findOne).toHaveBeenCalledWith(
        { _id: expect.any(ObjectId) }, { projection: { refProviders: 1 } }
      )
    } finally {
      Settings.enableReferences = false
    }
    await AdminUserIntegrationsController.getIntegrations(req, res)
    expect(res.json.mock.calls[1][0].linked).not.toHaveProperty('zotero')
  })

  it('unlinks a configured reference manager through the References module', async () => {
    const { unlinkAccount } = await import('../../../../references/app/src/ProvidersController.mjs')
    Settings.enableReferences = true
    try {
      req.params.provider = 'zotero'
      await AdminUserIntegrationsController.unlinkProvider(req, res)
      expect(unlinkAccount).toHaveBeenCalledWith(USER_ID, 'zotero')
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.any(ObjectId), 'admin-unlink-integration', ADMIN_ID, req.ip, { provider: 'zotero' }
      )
      req.params.provider = 'mendeley'
      await AdminUserIntegrationsController.unlinkProvider(req, res)
      expect(res.status).toHaveBeenCalledWith(404)
    } finally {
      Settings.enableReferences = false
    }
    unlinkAccount.mockClear()
    req.params.provider = 'zotero'
    await AdminUserIntegrationsController.unlinkProvider(req, res)
    expect(unlinkAccount).not.toHaveBeenCalled()
  })

  it('rejects unlink for disabled or unknown providers', async () => {
    req.params.provider = 'gitlab'
    Settings.enableGitlabSync = false
    await AdminUserIntegrationsController.unlinkProvider(req, res)
    expect(res.status).toHaveBeenCalledWith(404)
  })

  describe('getIntegrations', () => {
    it('returns 400 for an invalid user id', async () => {
      req.params.userId = 'nope'
      await AdminUserIntegrationsController.getIntegrations(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_user_id' })
    })

    it('returns 404 for an unknown user', async () => {
      req.params.userId = '507f1f77bcf86cd799439098'
      await AdminUserIntegrationsController.getIntegrations(req, res)
      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.json).toHaveBeenCalledWith({ error: 'user_not_found' })
    })

    it('returns git token metadata without hashes and the linked state', async () => {
      const createdAt = new Date('2026-01-01')
      const expiresAt = new Date('2027-01-01')
      PersonalAccessTokenManager.promises.listTokens.mockResolvedValue([
        {
          _id: new ObjectId('607f1f77bcf86cd799439011'),
          tokenPrefix: 'olp_abcd',
          tokenHash: 'should-not-leak',
          createdAt,
          expiresAt,
          lastUsedAt: undefined,
        },
      ])
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({
        isLinked: true,
        googleEmail: 'g@example.com',
        linkedAt: createdAt,
      })
      GitHubCredentialsManager.promises.getCredentials.mockResolvedValue({
        githubUsername: 'octo',
      })

      await AdminUserIntegrationsController.getIntegrations(req, res)

      expect(res.json).toHaveBeenCalledWith({
        gitTokens: [
          {
            id: '607f1f77bcf86cd799439011',
            prefix: 'olp_abcd',
            createdAt,
            expiresAt,
            lastUsedAt: undefined,
          },
        ],
        linked: {
          googleDrive: {
            available: true,
            linked: true,
            googleEmail: 'g@example.com',
            linkedAt: createdAt,
            needsReauth: undefined,
          },
          github: true,
        },
      })
      expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain(
        'should-not-leak'
      )
    })

    it('reports Google Drive as unavailable and omits github when both modules are disabled', async () => {
      Settings.enableGoogleDriveSync = false
      Settings.enableGithubSync = false
      PersonalAccessTokenManager.promises.listTokens.mockResolvedValue([])

      await AdminUserIntegrationsController.getIntegrations(req, res)

      expect(GoogleDriveOAuthManager.isLinked).not.toHaveBeenCalled()
      expect(GitHubCredentialsManager.promises.getCredentials).not.toHaveBeenCalled()
      expect(res.json).toHaveBeenCalledWith({
        gitTokens: [],
        linked: { googleDrive: { available: false, linked: false } },
      })
    })

    it('reports needsReauth from the Google Drive status', async () => {
      Settings.enableGithubSync = false
      PersonalAccessTokenManager.promises.listTokens.mockResolvedValue([])
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({
        isLinked: false,
        needsReauth: true,
        googleEmail: 'g@example.com',
      })

      await AdminUserIntegrationsController.getIntegrations(req, res)

      expect(res.json.mock.calls[0][0].linked.googleDrive).toEqual({
        available: true,
        linked: false,
        googleEmail: 'g@example.com',
        needsReauth: true,
      })
    })

    it('returns 500 when the token lookup fails', async () => {
      PersonalAccessTokenManager.promises.listTokens.mockRejectedValue(new Error('db'))
      await AdminUserIntegrationsController.getIntegrations(req, res)
      expect(res.status).toHaveBeenCalledWith(500)
      expect(res.json).toHaveBeenCalledWith({ error: 'failed_to_fetch_integrations' })
    })
  })

  describe('unlinkGoogleDrive', () => {
    it('returns 400 for an invalid user id', async () => {
      req.params.userId = 'nope'
      await AdminUserIntegrationsController.unlinkGoogleDrive(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(GoogleDriveOAuthManager.unlinkAccount).not.toHaveBeenCalled()
    })

    it('returns 404 when Google Drive is disabled', async () => {
      Settings.enableGoogleDriveSync = false
      await AdminUserIntegrationsController.unlinkGoogleDrive(req, res)
      expect(res.status).toHaveBeenCalledWith(404)
      expect(GoogleDriveOAuthManager.unlinkAccount).not.toHaveBeenCalled()
    })

    it('returns 404 for an unknown user', async () => {
      req.params.userId = '507f1f77bcf86cd799439098'
      await AdminUserIntegrationsController.unlinkGoogleDrive(req, res)
      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.json).toHaveBeenCalledWith({ error: 'user_not_found' })
    })

    it('unlinks the account and writes the audit entry', async () => {
      await AdminUserIntegrationsController.unlinkGoogleDrive(req, res)

      expect(GoogleDriveOAuthManager.unlinkAccount).toHaveBeenCalledWith(USER_ID)
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.any(ObjectId),
        'admin-unlink-google-drive',
        ADMIN_ID,
        '127.0.0.1',
        {}
      )
      expect(res.json).toHaveBeenCalledWith({ success: true })
    })
  })

  describe('batchTransferProjects', () => {
    beforeEach(() => {
      req.body = { userIds: [USER_ID, OTHER_ID], toUserId: TARGET_ID }
      OwnershipTransferHandler.promises.transferAllProjectsToUser.mockImplementation(
        async ({ fromUserId }) => ({
          projectCount: fromUserId === USER_ID ? 3 : 2,
          newTagName: 'transferred-from-x',
        })
      )
    })

    it('rejects an empty or oversized user list', async () => {
      req.body = { userIds: [], toUserId: TARGET_ID }
      await AdminUserIntegrationsController.batchTransferProjects(req, res)
      expect(res.json).toHaveBeenLastCalledWith({ error: 'invalid_user_ids' })

      req.body = {
        userIds: Array.from({ length: 501 }, () => USER_ID),
        toUserId: TARGET_ID,
      }
      await AdminUserIntegrationsController.batchTransferProjects(req, res)
      expect(res.status).toHaveBeenLastCalledWith(400)
      expect(res.json).toHaveBeenLastCalledWith({ error: 'too_many_users' })
    })

    it('rejects an invalid target id', async () => {
      req.body = { userIds: [USER_ID], toUserId: 'nope' }
      await AdminUserIntegrationsController.batchTransferProjects(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_id' })
    })

    it('rejects an unknown, suspended or holding target', async () => {
      req.body = { userIds: [USER_ID], toUserId: '507f1f77bcf86cd799439098' }
      await AdminUserIntegrationsController.batchTransferProjects(req, res)
      expect(res.status).toHaveBeenLastCalledWith(404)

      getUserById.mockResolvedValueOnce({ _id: TARGET_ID, suspended: true })
      await AdminUserIntegrationsController.batchTransferProjects(req, res)
      expect(res.status).toHaveBeenLastCalledWith(400)
      expect(res.json).toHaveBeenLastCalledWith({ error: 'invalid_target_user' })

      getUserById.mockResolvedValueOnce({ _id: TARGET_ID, holdingAccount: true })
      await AdminUserIntegrationsController.batchTransferProjects(req, res)
      expect(res.json).toHaveBeenLastCalledWith({ error: 'invalid_target_user' })
      expect(OwnershipTransferHandler.promises.transferAllProjectsToUser).not.toHaveBeenCalled()
    })

    it('rejects the target hidden by whitespace in the list', async () => {
      req.body = { userIds: [` ${TARGET_ID} `], toUserId: TARGET_ID }
      await AdminUserIntegrationsController.batchTransferProjects(req, res)
      expect(res.json).toHaveBeenCalledWith({ error: 'cannot_transfer_to_self' })
      expect(OwnershipTransferHandler.promises.transferAllProjectsToUser).not.toHaveBeenCalled()
    })

    it('rejects a target that is also in the list', async () => {
      req.body = { userIds: [USER_ID, TARGET_ID], toUserId: TARGET_ID }
      await AdminUserIntegrationsController.batchTransferProjects(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'cannot_transfer_to_self' })
    })

    it('sums transferred projects, audits each source and skips the caller', async () => {
      req.body = { userIds: [USER_ID, OTHER_ID, ADMIN_ID], toUserId: TARGET_ID }

      await AdminUserIntegrationsController.batchTransferProjects(req, res)

      expect(OwnershipTransferHandler.promises.transferAllProjectsToUser).toHaveBeenCalledTimes(2)
      expect(OwnershipTransferHandler.promises.transferAllProjectsToUser).toHaveBeenCalledWith({
        fromUserId: USER_ID,
        toUserId: TARGET_ID,
        ipAddress: '127.0.0.1',
      })
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.any(ObjectId),
        'admin-transfer-projects',
        ADMIN_ID,
        '127.0.0.1',
        { toUserId: TARGET_ID, transferredCount: 3 }
      )
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        transferredCount: 5,
        failed: [{ userId: ADMIN_ID, reason: 'cannot_change_own_account' }],
      })
    })

    it('reports missing sources and per-user failures without stopping the batch', async () => {
      req.body = { userIds: ['bad-id', '507f1f77bcf86cd799439098', USER_ID, OTHER_ID], toUserId: TARGET_ID }
      OwnershipTransferHandler.promises.transferAllProjectsToUser.mockImplementation(
        async ({ fromUserId }) => {
          if (fromUserId === OTHER_ID) throw new Error('boom')
          return { projectCount: 1 }
        }
      )

      await AdminUserIntegrationsController.batchTransferProjects(req, res)

      expect(res.json).toHaveBeenCalledWith({
        success: true,
        transferredCount: 1,
        failed: [
          { userId: 'bad-id', reason: 'invalid_user_id' },
          { userId: '507f1f77bcf86cd799439098', reason: 'user_not_found' },
          { userId: OTHER_ID, reason: 'boom' },
        ],
      })
    })
  })
})
