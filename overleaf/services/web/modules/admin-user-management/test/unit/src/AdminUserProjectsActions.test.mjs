import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Project } from '../../../../../app/src/models/Project.mjs'
import { DeletedProject } from '../../../../../app/src/models/DeletedProject.mjs'
import ProjectDeleter from '../../../../../app/src/Features/Project/ProjectDeleter.mjs'
import ProjectAuditLogHandler from '../../../../../app/src/Features/Project/ProjectAuditLogHandler.mjs'
import UserAuditLogHandler from '../../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import OwnershipTransferHandler from '../../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs'
import { ObjectId } from '../../../../../app/src/infrastructure/mongodb.mjs'
import AdminUserProjectsController from '../../../app/src/AdminUserProjectsController.mjs'
import AdminUserProjectsRoutes from '../../../app/src/AdminUserProjectsRoutes.mjs'
import { getUserById } from '../../../app/src/AdminUserQuery.mjs'
import EditorController from '../../../../../app/src/Features/Editor/EditorController.mjs'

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
  return { ObjectId: MockObjectId, db: {} }
})

vi.mock('../../../../../app/src/models/Project.mjs', () => ({
  Project: { exists: vi.fn() },
}))

vi.mock('../../../../../app/src/models/DeletedProject.mjs', () => ({
  DeletedProject: { exists: vi.fn() },
}))

vi.mock(
  '../../../../../app/src/Features/Authentication/SessionManager.mjs',
  () => ({
    default: { getLoggedInUserId: vi.fn(() => CALLER_ID) },
  })
)

vi.mock('../../../../../app/src/Features/Project/ProjectDeleter.mjs', () => ({
  default: {
    promises: {
      deleteProject: vi.fn(),
      undeleteProject: vi.fn(),
      expireDeletedProject: vi.fn(),
    },
  },
}))

vi.mock(
  '../../../../../app/src/Features/Project/ProjectAuditLogHandler.mjs',
  () => ({
    default: { promises: { addEntry: vi.fn() } },
  })
)

vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: { promises: { addEntry: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({
  default: { promises: { getUser: vi.fn(async () => ({ email: 'a@x.com' })) } },
}))

vi.mock(
  '../../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs',
  () => ({
    default: { promises: { transferOwnership: vi.fn() } },
  })
)

vi.mock('../../../../../app/src/Features/Tags/TagsHandler.mjs', () => ({
  default: {
    promises: {
      createTag: vi.fn(async () => ({ _id: 'tag-1' })),
      addProjectToTag: vi.fn(),
    },
  },
}))

vi.mock('@overleaf/settings', () => ({
  default: {
    allowedImageNames: [
      { imageName: 'texlive-full:2026', imageDesc: '2026' },
      { imageName: 'texlive-full:2025', imageDesc: '2025' },
    ],
  },
}))

vi.mock('../../../../../app/src/Features/Editor/EditorController.mjs', () => ({
  default: { promises: { setImageName: vi.fn() } },
}))

vi.mock('../../../app/src/AdminUserQuery.mjs', () => ({
  getUserById: vi.fn(),
}))

vi.mock(
  '../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs',
  () => ({
    default: { ensureUserIsSiteAdmin: vi.fn() },
  })
)

const USER_ID = '507f1f77bcf86cd799439011'
const CALLER_ID = '507f191e810c19729de860ea'
const PROJECT_ID = '607f1f77bcf86cd799439012'
const OTHER_PROJECT_ID = '607f1f77bcf86cd799439013'
const DESTINATION_ID = '707f1f77bcf86cd799439014'

function makeRes() {
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }
  return res
}

describe('AdminUserProjectsController', () => {
  let req
  let res

  beforeEach(() => {
    vi.clearAllMocks()
    req = {
      params: { userId: USER_ID, projectId: PROJECT_ID },
      body: {},
      session: {},
      ip: '127.0.0.1',
    }
    res = makeRes()
    getUserById.mockResolvedValue({ _id: DESTINATION_ID, email: 'dest@x.com' })
  })

  describe('the caller own account', () => {
    it.each([CALLER_ID, CALLER_ID.toUpperCase()])('cannot delete, purge or transfer projects (%s)', async userId => {
      req.params.userId = userId
      req.body = { projectIds: [PROJECT_ID], toUserId: DESTINATION_ID }
      for (const action of [
        'deleteProject',
        'batchDeleteProjects',
        'purgeProject',
        'batchPurgeProjects',
        'transferProject',
        'batchTransferProjects',
      ]) {
        res = makeRes()
        await AdminUserProjectsController[action](req, res)
        expect(res.status, action).toHaveBeenCalledWith(400)
        expect(res.json, action).toHaveBeenCalledWith({ error: 'cannot_change_own_account' })
      }
    })

    it('can restore a project and change its TeX Live version', async () => {
      req.params.userId = CALLER_ID
      req.body = { projectIds: [PROJECT_ID], imageName: 'texlive-full:2025' }
      DeletedProject.exists.mockResolvedValue({ _id: PROJECT_ID })
      Project.exists.mockResolvedValue(null)
      await AdminUserProjectsController.restoreProject(req, res)
      expect(res.json).toHaveBeenLastCalledWith({ success: true, projectId: PROJECT_ID })
      await AdminUserProjectsController.batchRestoreProjects(req, res)
      expect(res.json).toHaveBeenLastCalledWith({ succeeded: [PROJECT_ID], failed: [] })
      Project.exists.mockResolvedValue({ _id: PROJECT_ID })
      await AdminUserProjectsController.setTexLiveImage(req, res)
      expect(res.json).toHaveBeenLastCalledWith({ success: true, projectId: PROJECT_ID })
    })
  })

  describe('deleteProject', () => {
    it('refuses the caller own account', async () => {
      req.params.userId = CALLER_ID

      await AdminUserProjectsController.deleteProject(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({
        error: 'cannot_change_own_account',
      })
      expect(ProjectDeleter.promises.deleteProject).not.toHaveBeenCalled()
    })

    it('rejects a project the user does not own', async () => {
      Project.exists.mockResolvedValue(null)

      await AdminUserProjectsController.deleteProject(req, res)

      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.json).toHaveBeenCalledWith({ error: 'project_not_found' })
      expect(ProjectDeleter.promises.deleteProject).not.toHaveBeenCalled()
    })

    it('soft-deletes as the admin, with the user deletion reason, and audit logs it', async () => {
      Project.exists.mockResolvedValue({ _id: PROJECT_ID })

      await AdminUserProjectsController.deleteProject(req, res)

      expect(ProjectDeleter.promises.deleteProject).toHaveBeenCalledWith(
        PROJECT_ID,
        {
          deleterUser: { _id: CALLER_ID },
          ipAddress: '127.0.0.1',
          deletedReason: 'user',
        }
      )
      expect(ProjectAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.any(ObjectId),
        'project-deleted',
        CALLER_ID,
        '127.0.0.1',
        {}
      )
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.any(ObjectId),
        'admin-delete-project',
        CALLER_ID,
        '127.0.0.1',
        { projectId: PROJECT_ID }
      )
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        projectId: PROJECT_ID,
      })
    })

    it('returns 500 when core delete fails', async () => {
      Project.exists.mockResolvedValue({ _id: PROJECT_ID })
      ProjectDeleter.promises.deleteProject.mockRejectedValue(new Error('boom'))

      await AdminUserProjectsController.deleteProject(req, res)

      expect(res.status).toHaveBeenCalledWith(500)
      expect(res.json).toHaveBeenCalledWith({
        error: 'failed_to_delete_project',
      })
    })

    it('rejects a project id that is not 24 hex characters', async () => {
      req.params.projectId = 'not-a-project'

      await AdminUserProjectsController.deleteProject(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_id' })
    })
  })

  describe('restoreProject', () => {
    it('rejects a deleted project the user did not own', async () => {
      DeletedProject.exists.mockResolvedValue(null)

      await AdminUserProjectsController.restoreProject(req, res)

      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.json).toHaveBeenCalledWith({ error: 'project_not_found' })
      expect(ProjectDeleter.promises.undeleteProject).not.toHaveBeenCalled()
    })

    it('conflicts when a live project already has that id', async () => {
      DeletedProject.exists.mockResolvedValue({ _id: 'd1' })
      Project.exists.mockResolvedValue({ _id: PROJECT_ID })

      await AdminUserProjectsController.restoreProject(req, res)

      expect(res.status).toHaveBeenCalledWith(409)
      expect(res.json).toHaveBeenCalledWith({ error: 'project_is_active' })
      expect(ProjectDeleter.promises.undeleteProject).not.toHaveBeenCalled()
    })

    it('restores through core and audit logs it', async () => {
      DeletedProject.exists.mockResolvedValue({ _id: 'd1' })
      Project.exists.mockResolvedValue(null)

      await AdminUserProjectsController.restoreProject(req, res)

      expect(ProjectDeleter.promises.undeleteProject).toHaveBeenCalledWith(
        PROJECT_ID
      )
      expect(ProjectAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.any(ObjectId),
        'project-restored',
        CALLER_ID,
        '127.0.0.1',
        {}
      )
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.any(ObjectId),
        'admin-restore-project',
        CALLER_ID,
        '127.0.0.1',
        { projectId: PROJECT_ID }
      )
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        projectId: PROJECT_ID,
      })
    })
  })

  describe('purgeProject', () => {
    it('rejects a deleted project the user did not own', async () => {
      DeletedProject.exists.mockResolvedValue(null)

      await AdminUserProjectsController.purgeProject(req, res)

      expect(res.status).toHaveBeenCalledWith(404)
      expect(
        ProjectDeleter.promises.expireDeletedProject
      ).not.toHaveBeenCalled()
    })

    it('expires the deleted project through core and audit logs it', async () => {
      DeletedProject.exists.mockResolvedValue({ _id: 'd1' })
      Project.exists.mockResolvedValue(null)

      await AdminUserProjectsController.purgeProject(req, res)

      expect(ProjectDeleter.promises.expireDeletedProject).toHaveBeenCalledWith(
        PROJECT_ID
      )
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.any(ObjectId),
        'admin-purge-project',
        CALLER_ID,
        '127.0.0.1',
        { projectId: PROJECT_ID }
      )
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        projectId: PROJECT_ID,
      })
    })
  })

  describe('batch endpoints', () => {
    it('deletes each project and reports the ones it could not', async () => {
      req.body = { projectIds: [PROJECT_ID, OTHER_PROJECT_ID, PROJECT_ID] }
      Project.exists.mockImplementation(async ({ _id }) =>
        String(_id) === PROJECT_ID ? { _id } : null
      )

      await AdminUserProjectsController.batchDeleteProjects(req, res)

      expect(ProjectDeleter.promises.deleteProject).toHaveBeenCalledTimes(1)
      expect(res.json).toHaveBeenCalledWith({
        succeeded: [PROJECT_ID],
        failed: [{ projectId: OTHER_PROJECT_ID, error: 'project_not_found' }],
      })
    })

    it('restores and purges in batches with the same checks', async () => {
      req.body = { projectIds: [PROJECT_ID] }
      DeletedProject.exists.mockResolvedValue({ _id: 'd1' })
      Project.exists.mockResolvedValue(null)

      await AdminUserProjectsController.batchRestoreProjects(req, res)
      expect(ProjectDeleter.promises.undeleteProject).toHaveBeenCalledWith(
        PROJECT_ID
      )

      await AdminUserProjectsController.batchPurgeProjects(req, res)
      expect(ProjectDeleter.promises.expireDeletedProject).toHaveBeenCalledWith(
        PROJECT_ID
      )
    })

    it('rejects an empty, malformed or oversized list before doing work', async () => {
      req.body = { projectIds: [] }
      await AdminUserProjectsController.batchDeleteProjects(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenLastCalledWith({
        error: 'invalid_project_ids',
      })

      req.body = { projectIds: ['nope'] }
      await AdminUserProjectsController.batchDeleteProjects(req, res)
      expect(res.json).toHaveBeenLastCalledWith({
        error: 'invalid_project_ids',
      })

      req.body = {
        projectIds: Array.from({ length: 101 }, (_, i) =>
          i.toString(16).padStart(24, '0')
        ),
      }
      await AdminUserProjectsController.batchDeleteProjects(req, res)
      expect(res.json).toHaveBeenLastCalledWith({ error: 'batch_too_large' })

      expect(Project.exists).not.toHaveBeenCalled()
      expect(ProjectDeleter.promises.deleteProject).not.toHaveBeenCalled()
    })

    it('transfers selected projects to one destination', async () => {
      req.body = {
        projectIds: [PROJECT_ID, OTHER_PROJECT_ID],
        newOwnerId: DESTINATION_ID,
      }
      Project.exists.mockResolvedValue({ _id: PROJECT_ID })

      await AdminUserProjectsController.batchTransferProjects(req, res)

      expect(
        OwnershipTransferHandler.promises.transferOwnership
      ).toHaveBeenCalledTimes(2)
      expect(
        OwnershipTransferHandler.promises.transferOwnership
      ).toHaveBeenCalledWith(
        PROJECT_ID,
        DESTINATION_ID,
        expect.objectContaining({
          fromUserId: USER_ID,
          sessionUserId: CALLER_ID,
          allowTransferToNonCollaborators: true,
        })
      )
      expect(res.json).toHaveBeenCalledWith({
        succeeded: [PROJECT_ID, OTHER_PROJECT_ID],
        failed: [],
        newOwnerId: DESTINATION_ID,
      })
    })

    it('batch transfer checks the destination user once', async () => {
      req.body = { projectIds: [PROJECT_ID], newOwnerId: DESTINATION_ID }
      getUserById.mockResolvedValue(null)

      await AdminUserProjectsController.batchTransferProjects(req, res)

      expect(res.status).toHaveBeenCalledWith(404)
      expect(res.json).toHaveBeenCalledWith({ error: 'user_not_found' })
      expect(
        OwnershipTransferHandler.promises.transferOwnership
      ).not.toHaveBeenCalled()
    })
  })

  describe('setTexLiveImage', () => {
    it('sets an offered image like the editor and audit logs it', async () => {
      Project.exists.mockResolvedValue(true)
      req.body = { imageName: 'texlive-full:2025' }

      await AdminUserProjectsController.setTexLiveImage(req, res)

      expect(EditorController.promises.setImageName).toHaveBeenCalledWith(
        PROJECT_ID,
        'texlive-full:2025'
      )
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.anything(),
        'admin-change-tex-live',
        CALLER_ID,
        '127.0.0.1',
        { projectId: PROJECT_ID, imageName: 'texlive-full:2025' }
      )
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        projectId: PROJECT_ID,
      })
    })

    it('refuses an image the editor does not offer', async () => {
      Project.exists.mockResolvedValue(true)
      req.body = { imageName: 'evil/image:latest' }

      await AdminUserProjectsController.setTexLiveImage(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({ error: 'invalid_image_name' })
      expect(EditorController.promises.setImageName).not.toHaveBeenCalled()
    })

    it('rejects a project the user does not own', async () => {
      Project.exists.mockResolvedValue(false)
      req.body = { imageName: 'texlive-full:2025' }

      await AdminUserProjectsController.setTexLiveImage(req, res)

      expect(res.status).toHaveBeenCalledWith(404)
      expect(EditorController.promises.setImageName).not.toHaveBeenCalled()
    })
  })

  describe('routes', () => {
    it('registers the project actions as admin-only, rate-limited POSTs', () => {
      const webRouter = { post: vi.fn() }
      const rateLimit = vi.fn()

      AdminUserProjectsRoutes.apply(webRouter, { rateLimit })

      const paths = webRouter.post.mock.calls.map((call) => call[0])
      expect(paths).toEqual([
        '/admin/users/api/users/:userId/projects/:projectId/transfer',
        '/admin/users/api/users/:userId/projects/batch-transfer',
        '/admin/users/api/users/:userId/projects/:projectId/delete',
        '/admin/users/api/users/:userId/projects/:projectId/restore',
        '/admin/users/api/users/:userId/projects/:projectId/purge',
        '/admin/users/api/users/:userId/projects/:projectId/tex-live',
        '/admin/users/api/users/:userId/projects/batch-delete',
        '/admin/users/api/users/:userId/projects/batch-restore',
        '/admin/users/api/users/:userId/projects/batch-purge',
      ])
      for (const call of webRouter.post.mock.calls) {
        expect(call[1]).toBe(rateLimit)
        expect(call).toHaveLength(4)
      }
    })
  })
})
