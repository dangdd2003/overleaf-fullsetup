import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  mockProjectGetter,
  mockUserGetter,
  mockCollaboratorsGetter,
  mockOwnershipTransferHandler,
  mockSessionManager,
  mockEditorController,
  mockDocstoreManager,
  mockProject,
  mockAuditLog,
} = vi.hoisted(() => ({
  mockProjectGetter: { promises: { getProject: vi.fn() } },
  mockUserGetter: {
    promises: { getUser: vi.fn(), getUserByAnyEmail: vi.fn(), getUsers: vi.fn() },
  },
  mockCollaboratorsGetter: {
    promises: { getMemberIdsWithPrivilegeLevels: vi.fn() },
  },
  mockDocstoreManager: { promises: { getAllDeletedDocs: vi.fn() } },
  mockProject: { find: vi.fn(), countDocuments: vi.fn() },
  mockAuditLog: { find: vi.fn(), countDocuments: vi.fn(), aggregate: vi.fn() },
  mockOwnershipTransferHandler: { promises: { transferOwnership: vi.fn() } },
  mockSessionManager: { getSessionUser: vi.fn() },
  mockEditorController: { promises: { setImageName: vi.fn() } },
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
  default: mockEditorController,
}))

vi.mock('@overleaf/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db: {
    deletedUsers: {
      find: vi.fn(() => ({
        toArray: async () => [
          {
            deleterData: { deletedUserId: { toString: () => 'gone1' } },
            user: { email: 'gone@example.com', first_name: 'Gone' },
          },
        ],
      })),
    },
  },
  ObjectId: class MockObjectId {
    constructor(id) {
      this.id = id
    }
  },
}))

vi.mock('../../../../../app/src/Features/Docstore/DocstoreManager.mjs', () => ({
  default: mockDocstoreManager,
}))

vi.mock('../../../../../app/src/models/Project.mjs', () => ({
  Project: mockProject,
}))

vi.mock('../../../../../app/src/models/ProjectAuditLogEntry.mjs', () => ({
  ProjectAuditLogEntry: mockAuditLog,
}))

// A mongoose query: chainable, resolved by exec()
const query = result => {
  const q = {}
  for (const method of ['sort', 'skip', 'limit', 'lean']) {
    q[method] = vi.fn(() => q)
  }
  q.exec = vi.fn(async () => result)
  return q
}

vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: mockProjectGetter,
}))

vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({
  default: mockUserGetter,
}))

vi.mock(
  '../../../../../app/src/Features/Collaborators/CollaboratorsGetter.mjs',
  () => ({ default: mockCollaboratorsGetter })
)

vi.mock(
  '../../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs',
  () => ({ default: mockOwnershipTransferHandler })
)

vi.mock(
  '../../../../../app/src/Features/Authentication/SessionManager.mjs',
  () => ({ default: mockSessionManager })
)

import AdminProjectManagementController from '../../../app/src/AdminProjectManagementController.mjs'

describe('AdminProjectManagementController', () => {
  const projectId = '507f1f77bcf86cd799439011'
  let req
  let res
  let next

  beforeEach(() => {
    vi.clearAllMocks()
    mockSessionManager.getSessionUser.mockReturnValue({
      _id: '507f1f77bcf86cd799439099',
    })
    req = {
      params: { projectId },
      query: {},
      body: {},
      session: {},
      ip: '127.0.0.1',
    }
    res = {
      redirect: vi.fn(),
      render: vi.fn(),
      status: vi.fn().mockReturnThis(),
    }
    next = vi.fn()
  })

  describe('renderLookupPage', () => {
    it('lists projects site-wide with their owners, newest activity first', async () => {
      const findQuery = query([
        {
          _id: { toString: () => projectId },
          name: 'Thesis',
          owner_ref: 'owner1',
          lastUpdated: new Date('2026-01-01'),
          archived: [],
          trashed: ['someone'],
        },
      ])
      mockProject.find.mockReturnValue(findQuery)
      mockProject.countDocuments.mockReturnValue(query(51))
      mockUserGetter.promises.getUsers.mockResolvedValue([
        { _id: { toString: () => 'owner1' }, email: 'owner@example.com' },
      ])
      req.query = { search: 'the.sis', page: '2' }

      await AdminProjectManagementController.renderLookupPage(req, res, next)

      // the search is matched literally, not as a pattern
      const [filter] = mockProject.find.mock.calls[0]
      expect(filter.name.source).toBe('the\\.sis')
      expect(findQuery.sort).toHaveBeenCalledWith({ lastUpdated: -1, _id: -1 })
      expect(findQuery.skip).toHaveBeenCalledWith(50)
      const locals = res.render.mock.calls[0][1]
      expect(locals).toMatchObject({ search: 'the.sis', page: 2, pageCount: 2, total: 51 })
      expect(locals.projects).toEqual([
        {
          id: projectId,
          name: 'Thesis',
          ownerEmail: 'owner@example.com',
          lastUpdated: new Date('2026-01-01'),
          archived: false,
          trashed: true,
        },
      ])
    })
  })

  describe('renderProjectDetail', () => {
    beforeEach(() => {
      mockProjectGetter.promises.getProject.mockResolvedValue({
        _id: { toString: () => projectId },
        name: 'Thesis',
        owner_ref: 'owner1',
      })
      mockUserGetter.promises.getUser.mockResolvedValue({ email: 'owner@example.com' })
      mockCollaboratorsGetter.promises.getMemberIdsWithPrivilegeLevels.mockResolvedValue([
        { id: 'owner1', privilegeLevel: 'owner', source: 'owner' },
        { id: 'user2', privilegeLevel: 'readOnly', source: 'invite', pendingEditor: true },
      ])
      mockUserGetter.promises.getUsers.mockImplementation(async ids =>
        ids.map(id => ({ _id: { toString: () => id }, email: `${id}@example.com` }))
      )
      mockDocstoreManager.promises.getAllDeletedDocs.mockResolvedValue([
        { _id: 'd1', name: 'old.tex', deletedAt: '2026-01-01T00:00:00Z' },
        { _id: 'd2', name: 'newer.tex', deletedAt: '2026-02-01T00:00:00Z' },
      ])
    })

    it('loads the members and deleted files tabs', async () => {
      await AdminProjectManagementController.renderProjectDetail(req, res, next)

      const locals = res.render.mock.calls[0][1]
      expect(locals.collaboratorCount).toBe(1)
      expect(locals.members).toEqual([
        { id: 'owner1', email: 'owner1@example.com', privilegeLevel: 'owner', source: 'owner', pending: false },
        { id: 'user2', email: 'user2@example.com', privilegeLevel: 'readOnly', source: 'invite', pending: true },
      ])
      expect(locals.deletedDocs.map(doc => doc.name)).toEqual(['newer.tex', 'old.tex'])
    })

    it('still renders the page when the docstore is unavailable', async () => {
      mockDocstoreManager.promises.getAllDeletedDocs.mockRejectedValue(new Error('down'))

      await AdminProjectManagementController.renderProjectDetail(req, res, next)

      expect(next).not.toHaveBeenCalled()
      expect(res.render.mock.calls[0][1].deletedDocs).toBeNull()
    })

    it('forwards unexpected errors to next(err)', async () => {
      const boom = new Error('mongo error')
      mockProjectGetter.promises.getProject.mockRejectedValue(boom)

      await AdminProjectManagementController.renderProjectDetail(req, res, next)

      expect(next).toHaveBeenCalledWith(boom)
      expect(res.render).not.toHaveBeenCalled()
    })
  })

  describe('getAuditLogs', () => {
    beforeEach(() => {
      res.json = vi.fn()
      mockAuditLog.find.mockReturnValue(
        query([
          {
            _id: 'e1',
            operation: 'send-invite',
            initiatorId: { toString: () => 'admin1' },
            ipAddress: '127.0.0.1',
            timestamp: new Date('2026-03-01'),
            info: { invitedUserEmail: 'a@example.com' },
          },
          {
            _id: 'e2',
            operation: 'leave-project',
            initiatorId: { toString: () => 'gone1' },
            timestamp: new Date('2026-02-01'),
          },
        ])
      )
      mockAuditLog.countDocuments.mockReturnValue(query(12))
      mockAuditLog.aggregate.mockReturnValue(
        query([
          { _id: 'send-invite', count: 10 },
          { _id: 'leave-project', count: 2 },
        ])
      )
      mockUserGetter.promises.getUsers.mockResolvedValue([
        { _id: { toString: () => 'admin1' }, email: 'admin@example.com', first_name: 'Ada' },
      ])
    })

    it('answers in the user audit trail shape, with initiators and action counts', async () => {
      req.query = { page: '2', limit: '10', operation: 'send-invite', search: 'send invite' }

      await AdminProjectManagementController.getAuditLogs(req, res)

      const [match] = mockAuditLog.find.mock.calls[0]
      expect(match.operation).toBe('send-invite')
      expect(match.$or[0].operation.source).toBe('send-invite')
      // the counts ignore the picked action but keep the search
      const [{ $match }] = mockAuditLog.aggregate.mock.calls[0][0]
      expect($match.operation).toBeUndefined()
      expect($match.$or).toBeDefined()
      const body = res.json.mock.calls[0][0]
      expect(body).toMatchObject({ total: 12, page: 2, totalPages: 2 })
      expect(body.counts).toEqual({
        all: 12,
        operations: [
          { operation: 'send-invite', count: 10 },
          { operation: 'leave-project', count: 2 },
        ],
      })
      expect(body.auditLogs.map(entry => entry.initiator)).toEqual([
        { name: 'Ada', email: 'admin@example.com' },
        { name: 'Gone', email: 'gone@example.com', deleted: true },
      ])
    })

    it('also matches the actions whose translated label the page matched', async () => {
      req.query = { search: 'Lời mời', searchOperations: 'send-invite,resend-invite,{$ne:1}' }

      await AdminProjectManagementController.getAuditLogs(req, res)

      const [match] = mockAuditLog.find.mock.calls[0]
      expect(match.$or).toContainEqual({
        operation: { $in: ['send-invite', 'resend-invite'] },
      })
    })

    it('refuses a malformed project id', async () => {
      req.params.projectId = 'nope'
      await AdminProjectManagementController.getAuditLogs(req, res)
      expect(res.status).toHaveBeenCalledWith(400)
      expect(mockAuditLog.find).not.toHaveBeenCalled()
    })
  })

  describe('setTexLiveImage', () => {
    it('sets an offered image like the editor does', async () => {
      req.body.imageName = 'texlive-full:2025'
      mockProjectGetter.promises.getProject.mockResolvedValue({ _id: projectId })

      await AdminProjectManagementController.setTexLiveImage(req, res)

      expect(mockEditorController.promises.setImageName).toHaveBeenCalledWith(
        projectId,
        'texlive-full:2025'
      )
      expect(res.redirect).toHaveBeenCalledWith(
        `/admin/project/${projectId}?success=tex_live`
      )
    })

    it('refuses an image the editor does not offer', async () => {
      req.body.imageName = 'evil/image:latest'

      await AdminProjectManagementController.setTexLiveImage(req, res)

      expect(mockEditorController.promises.setImageName).not.toHaveBeenCalled()
      expect(res.redirect).toHaveBeenCalledWith(
        `/admin/project/${projectId}?error=tex_live_failed`
      )
    })

    it('sends a missing project back to the lookup page', async () => {
      req.body.imageName = 'texlive-full:2025'
      mockProjectGetter.promises.getProject.mockResolvedValue(null)

      await AdminProjectManagementController.setTexLiveImage(req, res)

      expect(mockEditorController.promises.setImageName).not.toHaveBeenCalled()
      expect(res.redirect).toHaveBeenCalledWith('/admin/project?error=not_found')
    })
  })

  describe('transferOwnership', () => {
    it.each([
      { name: 'holdingAccount', user: { _id: 'u1', holdingAccount: true, suspended: false } },
      { name: 'suspended', user: { _id: 'u2', holdingAccount: false, suspended: true } },
    ])(
      'rejects transfer to a $name account without calling OwnershipTransferHandler',
      async ({ user }) => {
        req.body.newOwnerEmail = 'target@example.com'
        mockUserGetter.promises.getUserByAnyEmail.mockResolvedValue(user)

        await AdminProjectManagementController.transferOwnership(req, res)

        expect(mockUserGetter.promises.getUserByAnyEmail).toHaveBeenCalledWith(
          'target@example.com',
          { _id: 1, holdingAccount: 1, suspended: 1 }
        )
        expect(
          mockOwnershipTransferHandler.promises.transferOwnership
        ).not.toHaveBeenCalled()
        expect(res.redirect).toHaveBeenCalledWith(
          `/admin/project/${projectId}?error=invalid_target_user`
        )
      }
    )

    it('transfers ownership when target user is active and not a holding account', async () => {
      req.body.newOwnerEmail = 'target@example.com'
      mockUserGetter.promises.getUserByAnyEmail.mockResolvedValue({
        _id: 'u-active',
        holdingAccount: false,
        suspended: false,
      })
      mockOwnershipTransferHandler.promises.transferOwnership.mockResolvedValue()

      await AdminProjectManagementController.transferOwnership(req, res)

      expect(
        mockOwnershipTransferHandler.promises.transferOwnership
      ).toHaveBeenCalledWith(
        projectId,
        'u-active',
        expect.objectContaining({ allowTransferToNonCollaborators: true })
      )
      expect(res.redirect).toHaveBeenCalledWith(
        `/admin/project/${projectId}?success=transferred`
      )
    })
  })
})
