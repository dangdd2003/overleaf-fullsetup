import { describe, it, beforeEach, vi, expect } from 'vitest'

const modulePath =
  '../../../app/src/GoogleDriveHookHandler.mjs'

describe('GoogleDriveHookHandler', () => {
  let GoogleDriveHookHandler

  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }

  const Features = { hasFeature: vi.fn() }

  const db = {
    googleDriveProjectStates: {
      findOne: vi.fn(),
      updateOne: vi.fn(),
    },
  }

  const GoogleDriveSyncManager = {
    hasProjectAccess: vi.fn(),
    isIgnoredFile: vi.fn(),
    normalizePath: vi.fn(p => String(p).replace(/^\/+/, '')),
    encodePathKey: vi.fn(p => String(p).replace(/\./g, '%2E')),
  }

  const ProjectEntityHandler = {
    promises: { getDocPathFromProjectByDocId: vi.fn(), getAllEntities: vi.fn() },
  }

  const ProjectGetter = { promises: { getProject: vi.fn() } }

  class MockObjectId {
    constructor(id) {
      this.id = id
      this._bsontype = 'ObjectID'
    }
    toString() {
      return this.id.toString()
    }
    static isValid(id) {
      return typeof id === 'string' && id.length === 24
    }
  }

  vi.doMock('@overleaf/logger', () => ({ default: logger }))
  vi.doMock('../../../../../app/src/infrastructure/Features.mjs', () => ({
    default: Features,
  }))
  vi.doMock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
    db,
    ObjectId: MockObjectId,
  }))
  vi.doMock(
    '../../../app/src/GoogleDriveSyncManager.mjs',
    () => ({ default: GoogleDriveSyncManager, ...GoogleDriveSyncManager })
  )
  vi.doMock(
    '../../../../../app/src/Features/Project/ProjectEntityHandler.mjs',
    () => ({ default: ProjectEntityHandler })
  )

  vi.doMock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
    default: ProjectGetter,
  }))

  const projectId = 'project-1'
  const entityId = 'entity-1'

  beforeEach(async () => {
    vi.clearAllMocks()
    Features.hasFeature.mockReturnValue(true)
    GoogleDriveSyncManager.isIgnoredFile.mockReturnValue(false)
    GoogleDriveSyncManager.hasProjectAccess.mockResolvedValue(true)
    db.googleDriveProjectStates.findOne.mockResolvedValue({ projectId, userId: "user-1" })
    db.googleDriveProjectStates.updateOne.mockResolvedValue({})
    ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: 'user-1' })
    ProjectEntityHandler.promises.getDocPathFromProjectByDocId.mockResolvedValue(
      '/main.tex'
    )

    const mod = await import(modulePath)
    GoogleDriveHookHandler = mod.default
  })

  describe('onProjectModified', () => {
    it('queues a move by stable entity id without deleting the old Drive file', async () => {
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId, userId: 'user-1', fileMap: { 'old.tex': { entityId } },
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [{ path: '/folder/new.tex', doc: { _id: entityId } }], files: [],
      })
      await GoogleDriveHookHandler.onProjectModified(projectId)
      const updates = db.googleDriveProjectStates.updateOne.mock.calls.map(([, update]) => update.$set)
      expect(updates[0]['pendingChanges.folder/new%2Etex']).toMatchObject({ op: 'upsert', entityId })
      expect(updates).toHaveLength(1)
    })

    it('does not queue a delete when the destination is already mapped', async () => {
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId, userId: 'user-1', fileMap: { 'old.tex': { entityId }, 'new.tex': { entityId: 'other' } },
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [{ path: '/new.tex', doc: { _id: entityId } }], files: [],
      })
      await GoogleDriveHookHandler.onProjectModified(projectId)
      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })
  })

  describe('onFileModified', () => {
    it('queues an upsert for the changed path', async () => {
      await GoogleDriveHookHandler.onFileModified(
        projectId,
        entityId,
        '/main.tex',
        'editor'
      )

      expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledTimes(1)
      const [query, update] =
        db.googleDriveProjectStates.updateOne.mock.calls[0]
      expect(query.projectId).toBeDefined()
      expect(update.$set['pendingChanges.main%2Etex'].op).toBe('upsert')
      expect(update.$set['pendingChanges.main%2Etex'].entityId).toBe(entityId)
      expect(update.$set.outboundDirtyAt).toBeInstanceOf(Date)
    })

    it('does not enqueue after access is lost or checking it fails', async () => {
      GoogleDriveSyncManager.hasProjectAccess.mockResolvedValueOnce(false)
      await GoogleDriveHookHandler.onFileModified(projectId, entityId, '/main.tex', 'editor')
      GoogleDriveSyncManager.hasProjectAccess.mockRejectedValueOnce(new Error('lookup failed'))
      await GoogleDriveHookHandler.onFileModified(projectId, entityId, '/main.tex', 'editor')
      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('does nothing when the feature is disabled', async () => {
      Features.hasFeature.mockReturnValue(false)

      await GoogleDriveHookHandler.onFileModified(
        projectId,
        entityId,
        '/main.tex',
        'editor'
      )

      expect(db.googleDriveProjectStates.findOne).not.toHaveBeenCalled()
      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('ignores changes that originated from Google Drive', async () => {
      await GoogleDriveHookHandler.onFileModified(
        projectId,
        entityId,
        '/main.tex',
        'google-drive'
      )

      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('ignores LaTeX build artefacts', async () => {
      GoogleDriveSyncManager.isIgnoredFile.mockReturnValue(true)

      await GoogleDriveHookHandler.onFileModified(
        projectId,
        entityId,
        '/main.aux',
        'editor'
      )

      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('does nothing when the project is not linked to Drive', async () => {
      db.googleDriveProjectStates.findOne.mockResolvedValue(null)

      await GoogleDriveHookHandler.onFileModified(
        projectId,
        entityId,
        '/main.tex',
        'editor'
      )

      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('never throws, so a sync bookkeeping error cannot fail the edit', async () => {
      db.googleDriveProjectStates.updateOne.mockRejectedValue(
        new Error('mongo down')
      )

      const result = await GoogleDriveHookHandler.onFileModified(
        projectId,
        entityId,
        '/main.tex',
        'editor'
      )
      expect(result).toBeUndefined()
      expect(logger.error).toHaveBeenCalled()
    })
  })

  describe('onEntityDeleted', () => {
    it('queues a delete for the removed path', async () => {
      await GoogleDriveHookHandler.onEntityDeleted(
        projectId,
        '/figures/old.png',
        'file',
        'editor'
      )

      const [, update] = db.googleDriveProjectStates.updateOne.mock.calls[0]
      const entry = update.$set['pendingChanges.figures/old%2Epng']
      expect(entry.op).toBe('delete')
      expect(entry.entityType).toBe('file')
    })

    it('ignores deletes that originated from Google Drive', async () => {
      await GoogleDriveHookHandler.onEntityDeleted(
        projectId,
        '/figures/old.png',
        'file',
        'google-drive'
      )

      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })
  })

  describe('onDocModified', () => {
    it('resolves the doc path and queues a doc upsert', async () => {
      ProjectEntityHandler.promises.getDocPathFromProjectByDocId.mockResolvedValue(
        '/chapters/intro.tex'
      )

      await GoogleDriveHookHandler.onDocModified(projectId, 'doc-9', null, null)

      const [, update] = db.googleDriveProjectStates.updateOne.mock.calls[0]
      const entry = update.$set['pendingChanges.chapters/intro%2Etex']
      expect(entry.op).toBe('upsert')
      expect(entry.entityType).toBe('doc')
      expect(entry.entityId).toBe('doc-9')
    })

    it('reads the sync state and the project once each', async () => {
      const project = { owner_ref: 'user-1' }
      ProjectGetter.promises.getProject.mockResolvedValue(project)

      await GoogleDriveHookHandler.onDocModified(projectId, 'doc-9', null, null)

      expect(db.googleDriveProjectStates.findOne).toHaveBeenCalledTimes(1)
      expect(ProjectGetter.promises.getProject).toHaveBeenCalledTimes(1)
      expect(GoogleDriveSyncManager.hasProjectAccess).toHaveBeenCalledWith(
        projectId,
        'user-1',
        project
      )
      expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledTimes(1)
    })

    it('queues nothing for an unlinked project, a missing doc or lost access', async () => {
      db.googleDriveProjectStates.findOne.mockResolvedValueOnce({ userId: 'user-1', unlinked: true })
      await GoogleDriveHookHandler.onDocModified(projectId, 'doc-9', null, null)
      expect(ProjectGetter.promises.getProject).not.toHaveBeenCalled()

      ProjectEntityHandler.promises.getDocPathFromProjectByDocId.mockResolvedValueOnce(null)
      await GoogleDriveHookHandler.onDocModified(projectId, 'doc-9', null, null)
      ProjectGetter.promises.getProject.mockResolvedValueOnce(null)
      await GoogleDriveHookHandler.onDocModified(projectId, 'doc-9', null, null)
      expect(logger.error).toHaveBeenCalledTimes(2)

      GoogleDriveSyncManager.hasProjectAccess.mockResolvedValueOnce(false)
      await GoogleDriveHookHandler.onDocModified(projectId, 'doc-9', null, null)
      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('checks the project is linked before resolving the path', async () => {
      // Path resolution loads the whole project; skip it for unlinked projects.
      db.googleDriveProjectStates.findOne.mockResolvedValue(null)

      await GoogleDriveHookHandler.onDocModified(projectId, 'doc-9', null, null)

      expect(
        ProjectGetter.promises.getProject
      ).not.toHaveBeenCalled()
      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('does nothing when the feature is disabled', async () => {
      Features.hasFeature.mockReturnValue(false)

      await GoogleDriveHookHandler.onDocModified(projectId, 'doc-9', null, null)

      expect(db.googleDriveProjectStates.findOne).not.toHaveBeenCalled()
    })

    it('ignores a doc whose path resolves to a build artefact', async () => {
      ProjectEntityHandler.promises.getDocPathFromProjectByDocId.mockResolvedValue(
        '/main.aux'
      )
      GoogleDriveSyncManager.isIgnoredFile.mockReturnValue(true)

      await GoogleDriveHookHandler.onDocModified(projectId, 'doc-9', null, null)

      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('never throws when the path cannot be resolved', async () => {
      ProjectEntityHandler.promises.getDocPathFromProjectByDocId.mockRejectedValue(
        new Error('doc not in project')
      )

      const result = await GoogleDriveHookHandler.onDocModified(
        projectId,
        'doc-9',
        null,
        null
      )
      expect(result).toBeUndefined()
      expect(logger.error).toHaveBeenCalled()
    })
  })
})
