import { describe, it, beforeEach, afterEach, vi, expect } from 'vitest'
import { Readable } from 'node:stream'
import { promisifyMultiResult } from '@overleaf/promise-utils'

const modulePath =
  '../../../app/src/GoogleDriveSyncManager.mjs'

describe('GoogleDriveSyncManager', function () {
  let GoogleDriveSyncManager

  const userId = '60d5ecb8b392d40015b6d5a1'
  const projectId = '60d5ecb8b392d40015b6d5b2'
  const docId = '60d5ecb8b392d40015b6d5c3'
  const fileId = '60d5ecb8b392d40015b6d5d4'
  const rootFolderId = 'gdrive-root-folder-id-111'
  const projectFolderId = 'gdrive-project-folder-id-222'
  const driveFileId = 'gdrive-file-id-333'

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

  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }

  const Settings = {
    googleDrive: { folderName: 'Overleaf' },
  }

  const db = {
    googleDriveUserCredentials: {
      findOne: vi.fn(),
      updateOne: vi.fn(),
    },
    googleDriveProjectStates: {
      findOne: vi.fn(),
      find: vi.fn(),
      findOneAndUpdate: vi.fn(),
      insertOne: vi.fn(),
      updateOne: vi.fn(),
      updateMany: vi.fn(),
      deleteOne: vi.fn(),
    },
    projects: { find: vi.fn() },
  }

  const GoogleDriveClient = {
    getOrCreateRootFolder: vi.fn(),
    getOrCreateSubfolder: vi.fn(),
    getOrCreateProjectFolder: vi.fn(),
    uploadFile: vi.fn(),
    moveFile: vi.fn(),
    escapeQueryString: vi.fn(value => value),
    downloadFile: vi.fn(),
    downloadFileBuffer: vi.fn(),
    deleteFile: vi.fn(),
    getStartPageToken: vi.fn(),
    getChanges: vi.fn(),
    listFiles: vi.fn(),
    getFileMetadata: vi.fn(),
  }

  const GoogleDriveOAuthManager = {
    getValidAccessToken: vi.fn(),
    isLinked: vi.fn(),
  }

  const EditorController = {
    promises: {
      upsertDocWithPath: vi.fn(),
      upsertFileWithPath: vi.fn(),
      deleteEntityWithPath: vi.fn(),
      renameEntity: vi.fn(),
      moveEntity: vi.fn(),
      mkdirp: vi.fn(),
    },
  }

  const DocstoreManager = {
    promises: {
      getDoc: vi.fn(),
      getAllDocs: vi.fn(),
    },
  }

  const FileStoreController = {}

  const ProjectEntityHandler = {
    promises: {
      getAllEntities: vi.fn(),
      getAllDocs: vi.fn(),
      getAllFiles: vi.fn(),
    },
    getAllEntitiesFromProject: vi.fn(),
  }

  const ProjectGetter = {
    promises: {
      getProject: vi.fn(),
      findUsersProjectsByName: vi.fn(),
    },
  }

  const ProjectCreationHandler = {
    promises: {
      createBlankProject: vi.fn(),
    },
  }

  const ProjectDeleter = {
    promises: {
      deleteProject: vi.fn(),
    },
  }

  const ProjectDetailsHandler = {
    promises: {
      getDetails: vi.fn(),
    },
  }

  const HistoryManager = {
    promises: {
      requestBlobWithProjectId: vi.fn(),
    },
  }

  const ProjectRootDocManager = {
    promises: {
      setRootDocAutomatically: vi.fn(),
    },
  }

  const DocumentUpdaterHandler = {
    promises: {
      flushProjectToMongo: vi.fn(),
    },
  }

  const hasGoogleDriveAccess = vi.fn().mockResolvedValue(true)
  vi.doMock('../../../app/src/GoogleDriveAccess.mjs', () => ({
    hasGoogleDriveAccess,
    getGoogleDriveAdminOverride: async () => undefined,
  }))

  vi.doMock('@overleaf/logger', () => ({ default: logger }))
  vi.doMock('@overleaf/settings', () => ({ default: Settings }))
  vi.doMock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
    db,
    ObjectId: MockObjectId,
  }))
  vi.doMock(
    '../../../app/src/GoogleDriveClient.mjs',
    () => ({
      default: GoogleDriveClient,
      ...GoogleDriveClient,
    })
  )
  vi.doMock(
    '../../../app/src/GoogleDriveOAuthManager.mjs',
    () => ({
      default: GoogleDriveOAuthManager,
      ...GoogleDriveOAuthManager,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/Editor/EditorController.mjs',
    () => ({
      default: EditorController,
      ...EditorController,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/Docstore/DocstoreManager.mjs',
    () => ({
      default: DocstoreManager,
      ...DocstoreManager,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/FileStore/FileStoreController.mjs',
    () => ({
      default: FileStoreController,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/Project/ProjectEntityHandler.mjs',
    () => ({
      default: ProjectEntityHandler,
      ...ProjectEntityHandler,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/Project/ProjectGetter.mjs',
    () => ({
      default: ProjectGetter,
      ...ProjectGetter,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/Project/ProjectDeleter.mjs',
    () => ({
      default: ProjectDeleter,
      ...ProjectDeleter,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/Project/ProjectCreationHandler.mjs',
    () => ({
      default: ProjectCreationHandler,
      ...ProjectCreationHandler,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/Project/ProjectDetailsHandler.mjs',
    () => ({
      default: ProjectDetailsHandler,
      ...ProjectDetailsHandler,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/History/HistoryManager.mjs',
    () => ({
      default: HistoryManager,
      ...HistoryManager,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/Project/ProjectRootDocManager.mjs',
    () => ({
      default: ProjectRootDocManager,
      ...ProjectRootDocManager,
    })
  )
  vi.doMock(
    '../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs',
    () => ({
      default: DocumentUpdaterHandler,
      ...DocumentUpdaterHandler,
    })
  )

  const AuthorizationManager = {
    promises: {
      canUserWriteProjectContent: vi.fn(),
    },
  }
  vi.doMock(
    '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs',
    () => ({
      default: AuthorizationManager,
    })
  )

  beforeEach(async () => {
    vi.clearAllMocks()
    hasGoogleDriveAccess.mockResolvedValue(true)
    ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: userId })
    db.googleDriveProjectStates.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) })
    db.googleDriveProjectStates.updateMany.mockResolvedValue({ matchedCount: 1 })
    // The projects that getProject reports as owned by the user
    db.projects.find.mockImplementation(query => ({
      toArray: async () => {
        const owned = []
        for (const _id of query._id.$in) {
          const project = await ProjectGetter.promises.getProject(_id)
          if (String(project?.owner_ref) === String(query.owner_ref)) owned.push({ _id })
        }
        return owned
      },
    }))
    Settings.googleDrive = { folderName: 'Overleaf' }
    // Users can write to projects, and locks/leases are free, unless a test says otherwise.
    AuthorizationManager.promises.canUserWriteProjectContent.mockResolvedValue(
      true
    )
    db.googleDriveUserCredentials.updateOne.mockResolvedValue({
      matchedCount: 1,
    })
    db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
      value: { projectId },
    })
    DocumentUpdaterHandler.promises.flushProjectToMongo.mockResolvedValue(
      undefined
    )
    GoogleDriveSyncManager = (await import(modulePath)).default
  })

  it('syncs only the Drive of the owner, also when a previous owner still has access', async () => {
    ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: 'new-owner' })
    expect(await GoogleDriveSyncManager.hasProjectAccess(projectId, userId)).toBe(false)
    expect(ProjectGetter.promises.getProject).toHaveBeenCalledWith(projectId, { owner_ref: 1 })
    ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: userId })
    expect(await GoogleDriveSyncManager.hasProjectAccess(projectId, userId)).toBe(true)
    hasGoogleDriveAccess.mockResolvedValue(false)
    expect(await GoogleDriveSyncManager.hasProjectAccess(projectId, userId)).toBe(false)
  })

  it('checks manual sync access without touching the project', async () => {
    const check = () => GoogleDriveSyncManager.assertUserMayManageProjectSync(projectId, userId).catch(err => err)
    ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: 'owner-id' })
    db.googleDriveProjectStates.findOne.mockResolvedValue({ userId: 'owner-id' })
    expect((await check())?.code).toBe('forbidden')
    ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: userId })
    hasGoogleDriveAccess.mockResolvedValue(false)
    expect((await check())?.code).toBe('disabled_by_admin')
    hasGoogleDriveAccess.mockResolvedValue(true)
    expect(await check()).toBeUndefined()
  })

  it('records a missing baseline and starts tracking even when a project owner has no access', async () => {
    ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: 'denied-owner' })
    hasGoogleDriveAccess.mockImplementation(async id => String(id) !== 'denied-owner')
    db.googleDriveProjectStates.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([{ projectId, userId }]) })
    db.googleDriveUserCredentials.findOne.mockResolvedValue({ rootFolderId, startPageToken: null })
    GoogleDriveClient.getStartPageToken.mockResolvedValue('baseline')
    const result = await GoogleDriveSyncManager.pollUserChanges(userId)
    expect(result.initialized).toBe(true)
    expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, update]) => update.$set?.reconciliationRequired)).toBe(true)
    expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, update]) => update.$set?.deferredPageToken === 'baseline')).toBe(true)
    expect(db.googleDriveUserCredentials.updateOne.mock.calls.some(([, update]) => update.$set?.startPageToken === 'baseline')).toBe(true)
  })

  it('does not initialize the cursor if durable reconciliation bookkeeping fails', async () => {
    ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: 'denied-owner' })
    hasGoogleDriveAccess.mockImplementation(async id => String(id) !== 'denied-owner')
    db.googleDriveProjectStates.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([{ projectId, userId }]) })
    db.googleDriveUserCredentials.findOne.mockResolvedValue({ rootFolderId, startPageToken: null })
    db.googleDriveProjectStates.updateOne.mockRejectedValueOnce(new Error('database unavailable'))
    let error
    try { await GoogleDriveSyncManager.pollUserChanges(userId) } catch (err) { error = err }
    expect(error?.message).toBe('database unavailable')
    expect(GoogleDriveClient.getStartPageToken).not.toHaveBeenCalled()
    expect(db.googleDriveUserCredentials.updateOne.mock.calls.some(([, update]) => update.$set?.startPageToken)).toBe(false)
  })

  it('does not resolve unknown descendants through a denied project folder', async () => {
    GoogleDriveClient.getFileMetadata.mockResolvedValue({
      id: 'nested', name: 'subfolder', parents: ['denied-root'],
    })
    const result = await GoogleDriveSyncManager.resolveDriveFolderHierarchy(
      userId, 'nested', rootFolderId,
      [{ projectId, driveFolderId: 'eligible-root', folderName: 'same-name' }],
      {}, null, new Set(['denied-root'])
    )
    expect(result).toBe(null)
    expect(GoogleDriveClient.getFileMetadata).toHaveBeenCalledTimes(1)
  })

  describe('isIgnoredFile', function () {
    it('ignores LaTeX auxiliary and log artifacts', function () {
      const ignoredFiles = [
        'main.aux',
        'document.log',
        'report.toc',
        'paper.out',
        'thesis.synctex.gz',
        'build.fls',
        'file.fdb_latexmk',
        'ref.bbl',
        'ref.blg',
        'beamer.nav',
        'beamer.snm',
        'beamer.vrb',
        'output.dvi',
        'output.ps',
        'figures.lof',
        'tables.lot',
      ]

      for (const f of ignoredFiles) {
        expect(GoogleDriveSyncManager.isIgnoredFile(f)).toBe(true)
        expect(GoogleDriveSyncManager.isIgnoredFile(`subfolder/${f}`)).toBe(
          true
        )
        expect(GoogleDriveSyncManager.isIgnoredFile(f.toUpperCase())).toBe(true)
      }
    })

    it('ignores OS noise files and git metadata', function () {
      const noiseFiles = [
        '.DS_Store',
        'sub/.DS_Store',
        'Thumbs.db',
        'desktop.ini',
        '.git/config',
        '.git/HEAD',
      ]

      for (const f of noiseFiles) {
        expect(GoogleDriveSyncManager.isIgnoredFile(f)).toBe(true)
      }
    })

    it('does NOT ignore valid source code and asset files', function () {
      const validFiles = [
        'main.tex',
        'references.bib',
        'styles.sty',
        'thesis.cls',
        'figures/diagram.png',
        'figures/photo.jpg',
        'figures/vector.pdf',
        'data/results.csv',
        'README.md',
        'notes.txt',
      ]

      for (const f of validFiles) {
        expect(GoogleDriveSyncManager.isIgnoredFile(f)).toBe(false)
      }
    })

    it('returns true for empty or non-string inputs', function () {
      expect(GoogleDriveSyncManager.isIgnoredFile(null)).toBe(true)
      expect(GoogleDriveSyncManager.isIgnoredFile('')).toBe(true)
      expect(GoogleDriveSyncManager.isIgnoredFile(undefined)).toBe(true)
    })
  })

  describe('isBinaryFile', function () {
    it('identifies binary files by extension', function () {
      expect(GoogleDriveSyncManager.isBinaryFile('image.png')).toBe(true)
      expect(GoogleDriveSyncManager.isBinaryFile('doc.pdf')).toBe(true)
      expect(GoogleDriveSyncManager.isBinaryFile('figure.eps')).toBe(true)
      expect(GoogleDriveSyncManager.isBinaryFile('archive.zip')).toBe(true)
      expect(GoogleDriveSyncManager.isBinaryFile('font.woff2')).toBe(true)
    })

    it('identifies text / doc files as non-binary', function () {
      expect(GoogleDriveSyncManager.isBinaryFile('main.tex')).toBe(false)
      expect(GoogleDriveSyncManager.isBinaryFile('ref.bib')).toBe(false)
      expect(GoogleDriveSyncManager.isBinaryFile('notes.txt')).toBe(false)
      expect(GoogleDriveSyncManager.isBinaryFile('README.md')).toBe(false)
    })

    it('uses mimeType to distinguish text vs binary', function () {
      expect(
        GoogleDriveSyncManager.isBinaryFile('unknown_file', 'image/jpeg')
      ).toBe(true)
      expect(
        GoogleDriveSyncManager.isBinaryFile('unknown_file', 'text/plain')
      ).toBe(false)
      expect(
        GoogleDriveSyncManager.isBinaryFile(
          'main.tex',
          'application/octet-stream'
        )
      ).toBe(false)
    })
  })

  describe('normalizePath', function () {
    it('strips leading slashes and normalizes separators', function () {
      expect(GoogleDriveSyncManager.normalizePath('/main.tex')).toBe('main.tex')
      expect(GoogleDriveSyncManager.normalizePath('///a/b/c.tex')).toBe(
        'a/b/c.tex'
      )
      expect(GoogleDriveSyncManager.normalizePath('a\\b\\c.tex')).toBe(
        'a/b/c.tex'
      )
      expect(GoogleDriveSyncManager.normalizePath('')).toBe('')
      expect(GoogleDriveSyncManager.normalizePath(null)).toBe('')
    })
  })

  describe('encodePathKey / decodePathKey', () => {
    it('escapes dots and dollars, which Mongo forbids in field names', () => {
      const key = GoogleDriveSyncManager.encodePathKey('figures/plot.v2.png')
      expect(key).not.toContain('.')
      expect(key).not.toContain('$')
    })

    it('round-trips every path shape we expect', () => {
      const paths = [
        'main.tex',
        'figures/plot.png',
        'a/b/c/deep.file.name.tex',
        'weird$name.tex',
        'spaces in name.bib',
        'unicode-éà.tex',
      ]
      for (const p of paths) {
        const key = GoogleDriveSyncManager.encodePathKey(p)
        expect(GoogleDriveSyncManager.decodePathKey(key)).toBe(p)
      }
    })

    it('produces distinct keys for distinct paths', () => {
      const a = GoogleDriveSyncManager.encodePathKey('a.b')
      const b = GoogleDriveSyncManager.encodePathKey('a/b')
      expect(a).not.toBe(b)
    })
  })

  describe('recordSyncFailure', () => {
    it('sets an exponential backoff window and increments the failure count', async () => {
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId,
        consecutiveFailures: 2,
      })

      const err = new Error('quota')
      err.rateLimited = true
      await GoogleDriveSyncManager.recordSyncFailure(projectId, err)

      const update = db.googleDriveProjectStates.updateOne.mock.calls[0][1]
      expect(update.$set.consecutiveFailures).toBe(3)
      expect(update.$set.syncStatus).toBe('error')
      expect(update.$set.lastOutboundError).toContain('quota')
      // base 5 min, doubled twice for the 2 prior failures => 20 min
      const backoffMs = update.$set.backoffUntil.getTime() - Date.now()
      expect(backoffMs).toBeGreaterThan(19 * 60 * 1000)
      expect(backoffMs).toBeLessThan(21 * 60 * 1000)
    })

    it('caps the backoff at one hour', async () => {
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId,
        consecutiveFailures: 20,
      })

      await GoogleDriveSyncManager.recordSyncFailure(projectId, new Error('x'))

      const update = db.googleDriveProjectStates.updateOne.mock.calls[0][1]
      const backoffMs = update.$set.backoffUntil.getTime() - Date.now()
      expect(backoffMs).toBeLessThanOrEqual(60 * 60 * 1000 + 1000)
    })
  })

  describe('clearSyncFailure', () => {
    it('resets the failure count and removes the backoff', async () => {
      await GoogleDriveSyncManager.clearSyncFailure(projectId)

      const update = db.googleDriveProjectStates.updateOne.mock.calls[0][1]
      expect(update.$set.consecutiveFailures).toBe(0)
      expect(update.$unset).toHaveProperty('backoffUntil')
    })
  })

  describe('enforceManualSyncCooldown', () => {
    it('defaults the cooldown from settings', async () => {
      Settings.googleDrive.manualSyncCooldownSeconds = 30
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        projectId,
      })

      await GoogleDriveSyncManager.enforceManualSyncCooldown(projectId)

      const query =
        db.googleDriveProjectStates.findOneAndUpdate.mock.calls[0][0]
      const cutoff = query.$or[2].lastManualSyncAt.$lt
      const windowMs = Date.now() - cutoff.getTime()
      expect(windowMs).toBeGreaterThan(29000)
      expect(windowMs).toBeLessThan(31000)
    })
  })

  describe('generateConflictPath', function () {
    it('generates conflict file path with timestamp', function () {
      const fixedDate = new Date('2026-08-30T17:35:00Z')
      const conflict = GoogleDriveSyncManager.generateConflictPath(
        'main.tex',
        fixedDate
      )
      expect(conflict).toBe('main (Google Drive Conflict 2026-08-30-1735).tex')
    })

    it('preserves folder path in conflict filename', function () {
      const fixedDate = new Date('2026-08-30T17:35:00Z')
      const conflict = GoogleDriveSyncManager.generateConflictPath(
        'chapters/intro.tex',
        fixedDate
      )
      expect(conflict).toBe(
        'chapters/intro (Google Drive Conflict 2026-08-30-1735).tex'
      )
    })

    it('handles files with no extension', function () {
      const fixedDate = new Date('2026-08-30T17:35:00Z')
      const conflict = GoogleDriveSyncManager.generateConflictPath(
        'Makefile',
        fixedDate
      )
      expect(conflict).toBe('Makefile (Google Drive Conflict 2026-08-30-1735)')
    })
  })

  describe('Project Lock Management', function () {
    it('acquires lock when not locked and returns an owner token', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: {
          projectId: new MockObjectId(projectId),
          isSyncing: true,
        },
      })

      const token = await GoogleDriveSyncManager.acquireProjectLock(projectId)
      expect(typeof token).toBe('string')
      expect(token.length).toBeGreaterThan(0)
      expect(db.googleDriveProjectStates.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        {
          $set: expect.objectContaining({ isSyncing: true, lockToken: token }),
        },
        expect.anything()
      )
    })

    it('acquires lock when state document does not exist yet', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue(null)
      db.googleDriveProjectStates.findOne.mockResolvedValue(null)
      db.googleDriveProjectStates.insertOne.mockResolvedValue({
        insertedId: projectId,
      })

      const token = await GoogleDriveSyncManager.acquireProjectLock(projectId)
      expect(typeof token).toBe('string')
      expect(db.googleDriveProjectStates.insertOne).toHaveBeenCalledWith(
        expect.objectContaining({ lockToken: token })
      )
    })

    it('returns null when already locked', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue(null)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        isSyncing: true,
        lockExpiresAt: new Date(Date.now() + 50000),
      })

      const token = await GoogleDriveSyncManager.acquireProjectLock(projectId)
      expect(token).toBe(null)
    })

    it('releases lock only for the owning token', async function () {
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        matchedCount: 1,
        modifiedCount: 1,
      })

      const released = await GoogleDriveSyncManager.releaseProjectLock(
        projectId,
        'owner-token'
      )
      expect(released).toBe(true)
      expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
        { projectId: expect.anything(), lockToken: 'owner-token' },
        {
          $set: { isSyncing: false, lockExpiresAt: null },
          $unset: { lockToken: '' },
        }
      )
    })

    it('does not release a lock that another owner has taken over', async function () {
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        matchedCount: 0,
        modifiedCount: 0,
      })

      const released = await GoogleDriveSyncManager.releaseProjectLock(
        projectId,
        'stale-token'
      )
      expect(released).toBe(false)
      expect(logger.warn).toHaveBeenCalled()
    })

    it('does nothing without a token', async function () {
      const released = await GoogleDriveSyncManager.releaseProjectLock(
        projectId,
        undefined
      )
      expect(released).toBe(false)
      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('handles database error when releasing lock', async function () {
      db.googleDriveProjectStates.updateOne.mockRejectedValue(
        new Error('DB Error')
      )

      const released = await GoogleDriveSyncManager.releaseProjectLock(
        projectId,
        'owner-token'
      )
      expect(released).toBe(false)
      expect(logger.warn).toHaveBeenCalled()
    })
  })

  describe('Drive folder binding (_createProjectFromDriveFolder)', function () {
    it('reuses the existing project bound to the folder instead of creating one', async function () {
      const bound = {
        projectId: new MockObjectId(projectId),
        driveFolderId: 'folder-bound',
        folderName: 'Thesis',
      }
      db.googleDriveProjectStates.findOne.mockResolvedValue(bound)

      const state = await GoogleDriveSyncManager._createProjectFromDriveFolder(
        userId,
        new MockObjectId(userId),
        { id: 'folder-bound', name: 'Thesis' }
      )

      expect(state).toBe(bound)
      expect(ProjectCreationHandler.promises.createBlankProject).not.toHaveBeenCalled()
    })

    it('discards its blank project and reuses the winner on a duplicate-key race', async function () {
      const winnerId = new MockObjectId('60d5ecb8b392d40015b6d5ff')
      const winner = { projectId: winnerId, driveFolderId: 'folder-race' }
      db.googleDriveProjectStates.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner)
      ProjectCreationHandler.promises.createBlankProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
      })
      db.googleDriveProjectStates.insertOne.mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
      )
      ProjectDeleter.promises.deleteProject.mockResolvedValue(undefined)

      const state = await GoogleDriveSyncManager._createProjectFromDriveFolder(
        userId,
        new MockObjectId(userId),
        { id: 'folder-race', name: 'Thesis' }
      )

      expect(ProjectDeleter.promises.deleteProject).toHaveBeenCalledWith(
        expect.anything()
      )
      expect(state).toBe(winner)
    })
  })

  describe('Manual Sync Cooldown', function () {
    beforeEach(function () {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-09-02T12:00:00.000Z'))
    })

    afterEach(function () {
      vi.useRealTimers()
    })

    it('allows the first manual sync when no state document exists yet', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue(null)
      db.googleDriveProjectStates.findOne.mockResolvedValue(null)

      const cooldown =
        await GoogleDriveSyncManager.enforceManualSyncCooldown(projectId)

      expect(cooldown).toEqual({ allowed: true })
    })

    it('allows a manual sync when the last one was more than 60s ago', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: {
          projectId: new MockObjectId(projectId),
          lastManualSyncAt: new Date('2026-09-02T11:58:00.000Z'),
        },
      })

      const cooldown =
        await GoogleDriveSyncManager.enforceManualSyncCooldown(projectId)

      expect(cooldown).toEqual({ allowed: true })
      expect(db.googleDriveProjectStates.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: expect.anything() }),
        { $set: { lastManualSyncAt: new Date('2026-09-02T12:00:00.000Z') } },
        expect.anything()
      )
    })

    it('blocks a manual sync within 60s and reports the seconds remaining', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue(null)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        lastManualSyncAt: new Date('2026-09-02T11:59:31.000Z'), // 29s ago
      })

      const cooldown =
        await GoogleDriveSyncManager.enforceManualSyncCooldown(projectId)

      expect(cooldown).toEqual({ allowed: false, retryAfterSeconds: 31 })
    })
  })

  describe('getProjectStatus', function () {
    it('returns unlinked status when the account is not linked to Google Drive', async function () {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: false })
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        driveFolderId: projectFolderId,
      })

      const status = await GoogleDriveSyncManager.getProjectStatus(
        projectId,
        userId
      )
      expect(status).toEqual({
        linked: false,
        syncStatus: 'unlinked',
        isSyncing: false,
        fileCount: 0,
      })
    })

    it('returns linked, never-synced status when the account is linked but the project has no sync state yet', async function () {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: true })
      db.googleDriveProjectStates.findOne.mockResolvedValue(null)

      const status = await GoogleDriveSyncManager.getProjectStatus(
        projectId,
        userId
      )
      expect(status).toEqual({
        linked: true,
        syncStatus: 'idle',
        isSyncing: false,
        fileCount: 0,
        turnedOff: false,
      })
    })

    it('reports turnedOff when the credential holder or owner has no access', async function () {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: true })
      db.googleDriveProjectStates.findOne.mockResolvedValue(null)
      hasGoogleDriveAccess.mockResolvedValue(false)

      const status = await GoogleDriveSyncManager.getProjectStatus(
        projectId,
        userId
      )
      expect(status).toMatchObject({ linked: true, turnedOff: true })
    })

    it('shows nothing of a link left by a previous owner', async function () {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: true })
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: 'previous-owner',
        driveFolderId: projectFolderId,
        folderName: 'My Project',
      })
      expect(await GoogleDriveSyncManager.getProjectStatus(projectId, userId)).toEqual({
        linked: true,
        syncStatus: 'idle',
        isSyncing: false,
        fileCount: 0,
        turnedOff: false,
      })
    })

    it('returns linked status with details when the account is linked and project state exists', async function () {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: true })
      const lastSynced = new Date()
      const lastManualSynced = new Date()
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        driveFolderId: projectFolderId,
        folderName: 'My Project',
        syncStatus: 'idle',
        lastSyncedAt: lastSynced,
        lastManualSyncAt: lastManualSynced,
        lastError: null,
        isSyncing: false,
        fileMap: { 'main.tex': {}, 'ref.bib': {} },
      })

      const status = await GoogleDriveSyncManager.getProjectStatus(
        projectId,
        userId
      )
      expect(status).toEqual({
        linked: true,
        turnedOff: false,
        driveFolderId: projectFolderId,
        folderName: 'My Project',
        syncStatus: 'idle',
        lastSyncedAt: lastSynced,
        lastManualSyncAt: lastManualSynced,
        lastError: null,
        isSyncing: false,
        fileCount: 2,
      })
    })

    it('returns null lastManualSyncAt when the project has never been manually synced', async function () {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: true })
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        driveFolderId: projectFolderId,
        folderName: 'My Project',
        syncStatus: 'idle',
        lastSyncedAt: new Date(),
        lastError: null,
        isSyncing: false,
        fileMap: {},
      })

      const status = await GoogleDriveSyncManager.getProjectStatus(
        projectId,
        userId
      )
      expect(status.lastManualSyncAt).toBeNull()
    })
  })

  describe('Outbound Synchronization', function () {
    describe('handleOutboundMove', function () {
      it('moves the original file and retains its content baseline', async function () {
        const entry = { driveFileId, entityId: docId, md5Checksum: 'old-md5', rev: 4 }
        db.googleDriveProjectStates.findOne.mockResolvedValue({ userId, projectId, driveFolderId: projectFolderId, fileMap: { 'old.tex': entry } })
        GoogleDriveClient.getFileMetadata.mockResolvedValue({ id: driveFileId, name: 'old.tex', parents: [projectFolderId], md5Checksum: 'remote-edit' })
        GoogleDriveClient.getOrCreateSubfolder.mockResolvedValue('subfolder')
        GoogleDriveClient.listFiles.mockResolvedValue({ files: [] })
        GoogleDriveClient.moveFile.mockResolvedValue({ id: driveFileId })
        const result = await GoogleDriveSyncManager.handleOutboundMove(projectId, 'old.tex', 'dir/new.tex', docId)
        expect(result).toMatchObject({ success: true, entry })
        expect(GoogleDriveClient.moveFile).toHaveBeenCalledWith(userId, driveFileId, 'new.tex', 'subfolder', [projectFolderId])
        expect(GoogleDriveClient.deleteFile).not.toHaveBeenCalled()
        expect(GoogleDriveClient.uploadFile).not.toHaveBeenCalled()
        const update = db.googleDriveProjectStates.updateOne.mock.calls.find(([, u]) => u.$set?.fileMap)?.[1]
        expect(update.$set.fileMap).toEqual({ 'dir/new.tex': entry })
      })

      it('does not overwrite a destination already on Drive', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue({ userId, projectId, driveFolderId: projectFolderId, fileMap: { 'old.tex': { driveFileId, entityId: docId } } })
        GoogleDriveClient.getFileMetadata.mockResolvedValue({ id: driveFileId, name: 'old.tex', parents: [projectFolderId] })
        GoogleDriveClient.listFiles.mockResolvedValue({ files: [{ id: 'another-file' }] })
        expect(await GoogleDriveSyncManager.handleOutboundMove(projectId, 'old.tex', 'new.tex', docId)).toEqual({ skipped: 'target-exists' })
        expect(GoogleDriveClient.moveFile).not.toHaveBeenCalled()
      })
    })

    describe('handleOutboundDocUpdate', function () {
      it('skips ignored files', async function () {
        const result = await GoogleDriveSyncManager.handleOutboundDocUpdate(
          projectId,
          docId,
          'main.aux',
          1
        )
        expect(result).toEqual({ ignored: true })
        expect(DocstoreManager.promises.getDoc).not.toHaveBeenCalled()
      })

      it('returns unlinked if project state has no driveFolderId', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue(null)

        const result = await GoogleDriveSyncManager.handleOutboundDocUpdate(
          projectId,
          docId,
          'main.tex',
          1
        )
        expect(result).toEqual({ unlinked: true })
      })

      it('fetches doc content from Docstore and uploads to Google Drive', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId),
          userId: new MockObjectId(userId),
          driveFolderId: projectFolderId,
          fileMap: {},
        })

        DocstoreManager.promises.getDoc.mockResolvedValue({
          lines: [
            '\\documentclass{article}',
            '\\begin{document}',
            'Hello',
            '\\end{document}',
          ],
          rev: 3,
        })

        GoogleDriveClient.uploadFile.mockResolvedValue({
          id: driveFileId,
          md5Checksum: 'checksum123',
          modifiedTime: '2026-08-30T17:00:00.000Z',
        })

        db.googleDriveProjectStates.updateOne.mockResolvedValue({
          modifiedCount: 1,
        })

        const result = await GoogleDriveSyncManager.handleOutboundDocUpdate(
          projectId,
          docId,
          'main.tex',
          3
        )

        expect(result).toEqual({
          success: true,
          driveFileId,
          fileMapEntry: expect.any(Object),
        })
        expect(DocstoreManager.promises.getDoc).toHaveBeenCalledWith(
          projectId,
          docId
        )
        expect(GoogleDriveClient.uploadFile).toHaveBeenCalledWith(
          expect.anything(),
          projectFolderId,
          'main.tex',
          expect.any(Buffer),
          'text/plain',
          null
        )
        expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalled()
      })

      it('creates subfolders in Google Drive if doc is nested', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId),
          userId: new MockObjectId(userId),
          driveFolderId: projectFolderId,
          fileMap: {},
        })

        GoogleDriveClient.getOrCreateSubfolder.mockResolvedValue(
          'subfolder-drive-id-444'
        )
        DocstoreManager.promises.getDoc.mockResolvedValue({
          lines: ['Sub doc content'],
          rev: 1,
        })
        GoogleDriveClient.uploadFile.mockResolvedValue({
          id: driveFileId,
          md5Checksum: 'checksum456',
        })

        const result = await GoogleDriveSyncManager.handleOutboundDocUpdate(
          projectId,
          docId,
          'chapters/intro.tex',
          1
        )

        expect(result).toEqual({
          success: true,
          driveFileId,
          fileMapEntry: expect.any(Object),
        })
        expect(GoogleDriveClient.getOrCreateSubfolder).toHaveBeenCalledWith(
          expect.anything(),
          projectFolderId,
          'chapters'
        )
        expect(GoogleDriveClient.uploadFile).toHaveBeenCalledWith(
          expect.anything(),
          'subfolder-drive-id-444',
          'intro.tex',
          expect.any(Buffer),
          'text/plain',
          null
        )
      })

      it('updates existing Google Drive file if already in fileMap', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId),
          userId: new MockObjectId(userId),
          driveFolderId: projectFolderId,
          fileMap: {
            'main.tex': {
              driveFileId: 'existing-drive-file-id-555',
              rev: 2,
            },
          },
        })

        DocstoreManager.promises.getDoc.mockResolvedValue({
          lines: ['Updated line'],
          rev: 3,
        })
        GoogleDriveClient.uploadFile.mockResolvedValue({
          id: 'existing-drive-file-id-555',
          md5Checksum: 'newchecksum',
        })

        const result = await GoogleDriveSyncManager.handleOutboundDocUpdate(
          projectId,
          docId,
          'main.tex',
          3
        )

        expect(result).toEqual({
          success: true,
          driveFileId: 'existing-drive-file-id-555',
          fileMapEntry: expect.any(Object),
        })
        expect(GoogleDriveClient.uploadFile).toHaveBeenCalledWith(
          expect.anything(),
          projectFolderId,
          'main.tex',
          expect.any(Buffer),
          'text/plain',
          'existing-drive-file-id-555'
        )
      })
    })

    describe('handleOutboundFileUpdate', function () {
      it('streams binary file from HistoryManager and uploads to Drive', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId),
          userId: new MockObjectId(userId),
          driveFolderId: projectFolderId,
          fileMap: {},
        })

        const mockStream = Readable.from(['image data buffer'])
        HistoryManager.promises.requestBlobWithProjectId.mockResolvedValue({
          stream: mockStream,
          contentLength: 17,
        })

        GoogleDriveClient.uploadFile.mockResolvedValue({
          id: driveFileId,
          md5Checksum: 'imgmd5',
        })

        const result = await GoogleDriveSyncManager.handleOutboundFileUpdate(
          projectId,
          fileId,
          'plot.png',
          'hash123456'
        )

        expect(result).toEqual({
          success: true,
          driveFileId,
          fileMapEntry: expect.any(Object),
        })
        expect(
          HistoryManager.promises.requestBlobWithProjectId
        ).toHaveBeenCalledWith(projectId, 'hash123456', 'GET')
        expect(GoogleDriveClient.uploadFile).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'plot.png',
          mockStream,
          'image/png',
          null
        )
      })

      it('resolves hash from project entities if hash parameter is omitted', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId),
          userId: new MockObjectId(userId),
          driveFolderId: projectFolderId,
          fileMap: {},
        })

        ProjectGetter.promises.getProject.mockResolvedValue({
        owner_ref: userId,
          _id: new MockObjectId(projectId),
        })

        ProjectEntityHandler.getAllEntitiesFromProject.mockReturnValue({
          files: [
            {
              path: '/figures/plot.png',
              file: {
                _id: new MockObjectId(fileId),
                hash: 'resolved-hash-abc',
              },
            },
          ],
        })

        const mockStream = Readable.from(['image content'])
        HistoryManager.promises.requestBlobWithProjectId.mockResolvedValue({
          stream: mockStream,
          contentLength: 13,
        })

        GoogleDriveClient.uploadFile.mockResolvedValue({
          id: driveFileId,
          md5Checksum: 'imgmd5',
        })

        const result = await GoogleDriveSyncManager.handleOutboundFileUpdate(
          projectId,
          fileId,
          'figures/plot.png'
        )

        expect(result).toEqual({
          success: true,
          driveFileId,
          fileMapEntry: expect.any(Object),
        })
        expect(
          HistoryManager.promises.requestBlobWithProjectId
        ).toHaveBeenCalledWith(projectId, 'resolved-hash-abc', 'GET')
      })

      it('throws error if file hash cannot be resolved', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId),
          userId: new MockObjectId(userId),
          driveFolderId: projectFolderId,
          fileMap: {},
        })

        ProjectGetter.promises.getProject.mockResolvedValue({
        owner_ref: userId,
          _id: new MockObjectId(projectId),
        })

        ProjectEntityHandler.getAllEntitiesFromProject.mockReturnValue({
          files: [],
        })

        let error
        try {
          await GoogleDriveSyncManager.handleOutboundFileUpdate(
            projectId,
            fileId,
            'missing.png'
          )
        } catch (err) {
          error = err
        }
        expect(error).toBeDefined()
        expect(error.message).toMatch(/Cannot find file hash/i)
      })
    })

    describe('handleOutboundDelete', function () {
      it('deletes file in Google Drive and updates fileMap', async function () {
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [], files: [] })
      GoogleDriveClient.getFileMetadata.mockResolvedValue({ id: 'old-drive-id-999', trashed: false })
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId),
          userId: new MockObjectId(userId),
          driveFolderId: projectFolderId,
          fileMap: {
            'old.tex': {
              driveFileId: 'old-drive-id-999',
            },
          },
        })

        GoogleDriveClient.deleteFile.mockResolvedValue({ success: true })
        db.googleDriveProjectStates.updateOne.mockResolvedValue({
          modifiedCount: 1,
        })

        const result = await GoogleDriveSyncManager.handleOutboundDelete(
          projectId,
          'old.tex'
        )

        expect(result).toEqual({ success: true })
        expect(GoogleDriveClient.deleteFile).toHaveBeenCalledWith(
          expect.anything(),
          'old-drive-id-999'
        )
        expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
          { projectId: expect.anything() },
          {
            $set: {
              fileMap: {},
              lastSyncedAt: expect.any(Date),
            },
          }
        )
      })

      it('keeps the mapping when the Drive delete fails, so the next sync retries (bug 7)', async function () {
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [], files: [] })
        GoogleDriveClient.getFileMetadata.mockResolvedValue({ id: 'old-drive-id-999', trashed: false })
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId),
          userId: new MockObjectId(userId),
          driveFolderId: projectFolderId,
          fileMap: {
            'old.tex': {
              driveFileId: 'old-drive-id-999',
            },
          },
        })

        GoogleDriveClient.deleteFile.mockRejectedValue(
          new Error('File not found')
        )
        db.googleDriveProjectStates.updateOne.mockResolvedValue({
          modifiedCount: 1,
        })

        const result = await GoogleDriveSyncManager.handleOutboundDelete(
          projectId,
          'old.tex'
        )

        expect(result).toEqual({ skipped: 'drive-delete-failed' })
        expect(logger.warn).toHaveBeenCalled()
        expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
      })
    })
  })

  describe('Inbound Synchronization: syncProject', function () {
    it('refuses a user who is not the owner, even one linked before the owner changed, and touches no Drive', async function () {
      AuthorizationManager.promises.canUserWriteProjectContent.mockResolvedValue(
        true
      )
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: projectId,
        name: 'Thesis',
        owner_ref: 'the-real-owner-id',
      })
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId,
        userId,
      })

      let error
      try {
        await GoogleDriveSyncManager.syncProject(projectId, userId)
      } catch (err) {
        error = err
      }

      expect(error?.code).toBe('forbidden')
      expect(GoogleDriveClient.getOrCreateRootFolder).not.toHaveBeenCalled()
      // Authorization runs before acquiring a project lock or creating a state stub.
      expect(db.googleDriveProjectStates.findOneAndUpdate).not.toHaveBeenCalled()
      expect(db.googleDriveProjectStates.insertOne).not.toHaveBeenCalled()
      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('removes a link left by a previous owner before it reads the project state', async function () {
      ProjectGetter.promises.getProject.mockResolvedValue({ _id: projectId, name: 'Thesis', owner_ref: userId })
      db.googleDriveProjectStates.findOne.mockResolvedValue({ reconciliationRequired: true })
      await GoogleDriveSyncManager.syncProject(projectId, userId).catch(() => {})
      const [filter] = db.googleDriveProjectStates.deleteOne.mock.calls[0]
      expect(String(filter.projectId)).toBe(projectId)
      expect(filter.userId.$exists).toBe(true)
      expect(String(filter.userId.$ne)).toBe(userId)
      expect(db.googleDriveProjectStates.deleteOne.mock.invocationCallOrder[0])
        .toBeLessThan(db.googleDriveProjectStates.findOne.mock.invocationCallOrder[0])
    })

    it('does not re-link a project that was unlinked while a sync waited for its lock (bug 5)', async function () {
      AuthorizationManager.promises.canUserWriteProjectContent.mockResolvedValue(true)
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: projectId,
        name: 'Thesis',
        owner_ref: userId,
      })
      const base = { projectId: new MockObjectId(projectId), userId: new MockObjectId(userId) }
      // The pre-lock read sees a linked project; the read under the lock sees the unlink.
      db.googleDriveProjectStates.findOne
        .mockResolvedValueOnce({ ...base, driveFolderId: projectFolderId, fileMap: {} })
        .mockResolvedValue({ ...base, unlinked: true, unlinkReason: 'drive_folder_trashed' })
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({ value: { projectId: new MockObjectId(projectId) } })
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)

      let error
      try {
        await GoogleDriveSyncManager.syncProject(projectId, userId)
      } catch (err) {
        error = err
      }

      expect(error?.code).toBe('forbidden')
      expect(
        db.googleDriveProjectStates.updateOne.mock.calls.some(([, update]) => update.$set?.driveFolderId)
      ).toBe(false)
    })

    it('refuses to sync a project unlinked because its Drive folder was trashed', async function () {
      AuthorizationManager.promises.canUserWriteProjectContent.mockResolvedValue(
        true
      )
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: projectId,
        name: 'Thesis',
        owner_ref: userId,
      })
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        unlinked: true,
        unlinkReason: 'drive_folder_trashed',
      })

      let error
      try {
        await GoogleDriveSyncManager.syncProject(projectId, userId)
      } catch (err) {
        error = err
      }

      expect(error?.code).toBe('forbidden')
      expect(GoogleDriveClient.getOrCreateRootFolder).not.toHaveBeenCalled()
      expect(GoogleDriveClient.getOrCreateProjectFolder).not.toHaveBeenCalled()
    })

    it('throws error when project lock cannot be acquired', async function () {
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: projectId,
        name: 'Thesis',
        owner_ref: userId,
      })
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue(null)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        isSyncing: true,
        lockExpiresAt: new Date(Date.now() + 50000),
      })

      let error
      try {
        await GoogleDriveSyncManager.syncProject(projectId, userId)
      } catch (err) {
        error = err
      }
      expect(error).toBeDefined()
      expect(error.message).toMatch(/Could not acquire project lock/i)
    })

    it('does not acquire lock when project does not exist', async function () {
      ProjectGetter.promises.getProject.mockResolvedValue(null)

      let error
      try {
        await GoogleDriveSyncManager.syncProject(projectId, userId)
      } catch (err) {
        error = err
      }
      expect(error).toBeDefined()
      expect(error.message).toMatch(/Project not found for sync/)
      expect(db.googleDriveProjectStates.findOneAndUpdate).not.toHaveBeenCalled()
      expect(db.googleDriveProjectStates.insertOne).not.toHaveBeenCalled()
    })

    it('cleans up an unlinked stub state document if syncProject fails before linking driveFolderId', async function () {
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: projectId,
        name: 'Thesis',
        owner_ref: userId,
      })
      db.googleDriveProjectStates.findOne.mockResolvedValue(null)
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.deleteOne.mockResolvedValue({
        deletedCount: 1,
      })
      GoogleDriveClient.getOrCreateRootFolder.mockRejectedValue(
        new Error('Drive API failure')
      )

      let error
      try {
        await GoogleDriveSyncManager.syncProject(projectId, userId)
      } catch (err) {
        error = err
      }
      expect(error).toBeDefined()
      expect(error.message).toMatch(/Drive API failure/)

      expect(db.googleDriveProjectStates.deleteOne).toHaveBeenCalledWith({
        projectId: expect.anything(),
        driveFolderId: { $exists: false },
        syncSuspended: { $ne: true },
      })
      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalledWith(
        { projectId: expect.anything() },
        expect.objectContaining({
          $set: expect.objectContaining({ syncStatus: 'error' }),
        })
      )
    })

    it('flushes pending document-updater edits to Mongo before reading docs', async function () {
      // Live editor keystrokes sit in document-updater's Redis and only reach
      // docstore when it flushes. Without an explicit flush, a manual "Sync
      // now" reconciles against stale docstore content and pushes nothing,
      // leaving the user to wait for the outbound worker's next tick.
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        modifiedCount: 1,
      })

      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })

      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(
        projectFolderId
      )

      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {},
      })

      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
        folders: [],
      })
      DocstoreManager.promises.getDoc.mockResolvedValue({
        lines: ['\\documentclass{article}', 'Overleaf content'],
        rev: 1,
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [],
        nextPageToken: null,
      })

      await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(
        DocumentUpdaterHandler.promises.flushProjectToMongo
      ).toHaveBeenCalledWith(projectId)

      // One check before the lock, where the linked account is the caller, and
      // one before the result is saved.
      expect(hasGoogleDriveAccess).toHaveBeenCalledTimes(2)

      // The flush is only useful if it happens before the docs are read.
      const flushOrder =
        DocumentUpdaterHandler.promises.flushProjectToMongo.mock
          .invocationCallOrder[0]
      const readOrder =
        DocstoreManager.promises.getAllDocs.mock.invocationCallOrder[0]
      expect(flushOrder).toBeLessThan(readOrder)
    })

    it('applies a Drive-only edit to the project before recording the new Drive checksum (bug 1)', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({ modifiedCount: 1 })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'main.tex': { driveFileId: 'drive-main-1', rev: 2, md5Checksum: 'chk1' },
        },
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [{ path: '/main.tex', doc: { _id: new MockObjectId(docId), name: 'main.tex' } }],
        files: [],
        folders: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        { _id: docId, lines: ['Overleaf content'], rev: 2 },
      ])
      DocstoreManager.promises.getDoc.mockResolvedValue({ lines: ['Overleaf content'], rev: 2 })
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          {
            id: 'drive-main-1',
            name: 'main.tex',
            mimeType: 'text/plain',
            md5Checksum: 'chk-drive-edit',
            modifiedTime: '2026-09-22T10:00:00Z',
          },
        ],
        nextPageToken: null,
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('Edited in Drive', 'utf8')
      )

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      // The Drive edit must be read and written into the project before the
      // new checksum is recorded, otherwise the next poll skips it.
      expect(GoogleDriveClient.downloadFileBuffer).toHaveBeenCalledWith(
        userId,
        'drive-main-1',
        expect.anything()
      )
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        projectId,
        '/main.tex',
        ['Edited in Drive'],
        'google-drive',
        expect.anything(), expect.objectContaining({ id: String(docId), hash: expect.stringMatching(/^doc:[a-f0-9]{40}$/) })
      )
    })

    it('keeps the file mapping when deleting a file from Drive fails, so the next sync can retry (bug 7)', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({ modifiedCount: 1 })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'gone.tex': { driveFileId: 'drive-gone', rev: 1, md5Checksum: 'chk-gone' },
        },
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [], files: [], folders: [] })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [{ id: 'drive-gone', name: 'gone.tex', mimeType: 'text/plain', md5Checksum: 'chk-gone' }],
        nextPageToken: null,
      })
      GoogleDriveClient.deleteFile.mockRejectedValue(new Error('Drive unavailable'))

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      expect(GoogleDriveClient.deleteFile).toHaveBeenCalledWith(userId, 'drive-gone')
      const lastFileMapWrite = db.googleDriveProjectStates.updateOne.mock.calls
        .map(([, update]) => update.$set?.fileMap)
        .filter(Boolean)
        .at(-1)
      expect(lastFileMapWrite['gone.tex']).toBeDefined()
    })

    it('keeps a Drive edit when the file was deleted in Overleaf, instead of deleting it in Drive (bug 1)', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({ value: { projectId: new MockObjectId(projectId) } })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({ modifiedCount: 1 })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId), name: 'My Project', owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: { 'gone.tex': { driveFileId: 'drive-gone', rev: 1, md5Checksum: 'chk-old' } },
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [], files: [], folders: [] })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [{ id: 'drive-gone', name: 'gone.tex', mimeType: 'text/plain', md5Checksum: 'chk-edited' }],
        nextPageToken: null,
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('Edited in Drive', 'utf8'))

      await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(GoogleDriveClient.deleteFile).not.toHaveBeenCalled()
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        projectId, '/gone.tex', ['Edited in Drive'], 'google-drive', expect.anything(), 'new'
      )
    })

    it('recreates an edited file in Drive as a new file when Drive deleted it (bug 1)', async function () {
      GoogleDriveClient.getFileMetadata.mockImplementation(async (_userId, fileId) => {
        if (fileId === projectFolderId) return { id: fileId, trashed: false }
        throw Object.assign(new Error('not found'), { status: 404 })
      })
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({ value: { projectId: new MockObjectId(projectId) } })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({ modifiedCount: 1 })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId), name: 'My Project', owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: { 'main.tex': { driveFileId: 'drive-main-gone', rev: 1, md5Checksum: 'chk1' } },
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [{ path: '/main.tex', doc: { _id: new MockObjectId(docId), name: 'main.tex' } }],
        files: [],
        folders: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([{ _id: docId, lines: ['Overleaf edit'], rev: 2 }])
      DocstoreManager.promises.getDoc.mockResolvedValue({ lines: ['Overleaf edit'], rev: 2 })
      GoogleDriveClient.listFiles.mockResolvedValue({ files: [], nextPageToken: null })
      GoogleDriveClient.uploadFile.mockResolvedValue({ id: 'drive-main-new', md5Checksum: 'chk-new', modifiedTime: '2026-09-22T10:00:00Z' })

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      // The old Drive id is not reused; the edit is uploaded as a new file.
      expect(GoogleDriveClient.uploadFile).toHaveBeenCalledWith(
        expect.anything(), projectFolderId, 'main.tex', expect.any(Buffer), 'text/plain', null
      )
    })

    it('pushes Overleaf documents to Google Drive without touching Overleaf', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        modifiedCount: 1,
      })

      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })

      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(
        projectFolderId
      )

      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'main.tex': {
            driveFileId: 'drive-main-1',
            rev: 1,
            md5Checksum: 'chk1',
          },
        },
      })

      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [
          {
            path: '/main.tex',
            doc: { _id: new MockObjectId(docId), name: 'main.tex' },
          },
        ],
        files: [],
        folders: [],
      })

      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        {
          _id: docId,
          lines: ['\\documentclass{article}', 'Overleaf content'],
          rev: 2,
        },
      ])

      DocstoreManager.promises.getDoc.mockResolvedValue({
        lines: ['\\documentclass{article}', 'Overleaf content'],
        rev: 2,
      })
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          {
            id: 'drive-main-1',
            name: 'main.tex',
            mimeType: 'text/plain',
            md5Checksum: 'chk1',
            modifiedTime: '2026-08-30T17:20:00Z',
          },
        ],
        nextPageToken: null,
      })

      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('\\documentclass{article}\nOld Drive line', 'utf8')
      )
      GoogleDriveClient.uploadFile.mockResolvedValue({
        id: 'drive-main-1',
        md5Checksum: 'chk2',
        modifiedTime: '2026-09-22T10:00:00Z',
      })

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      // Overleaf is NEVER modified
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalled()
      // Overleaf doc is pushed to Google Drive
      expect(GoogleDriveClient.uploadFile).toHaveBeenCalledWith(
        expect.anything(),
        projectFolderId,
        'main.tex',
        expect.anything(),
        'text/plain',
        'drive-main-1'
      )
    })

    it('does not touch Overleaf doc when content is identical except for CRLF line endings', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        modifiedCount: 1,
      })

      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })

      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)

      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'main.tex': {
            driveFileId: 'drive-main-1',
            md5Checksum: 'chk_old',
            rev: 4,
          },
        },
      })

      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [
          {
            path: 'main.tex',
            doc: { _id: docId, name: 'main.tex' },
          },
        ],
        files: [],
        folders: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        {
          _id: docId,
          name: 'main.tex',
          lines: ['\\documentclass{article}', '\\begin{document}', '\\end{document}'],
          rev: 4,
        },
      ])

      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          {
            id: 'drive-main-1',
            name: 'main.tex',
            mimeType: 'text/plain',
            md5Checksum: 'chk_new',
          },
        ],
        nextPageToken: null,
      })

      // Drive has Windows CRLF line endings
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('\\documentclass{article}\r\n\\begin{document}\r\n\\end{document}\r\n', 'utf8')
      )

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      // Must NOT overwrite Overleaf doc
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalled()
    })

    it('does not overwrite Overleaf doc on initial sync when lastMapped does not exist', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        modifiedCount: 1,
      })

      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })

      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)

      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {}, // Empty initial map
      })

      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [
          {
            path: 'main.tex',
            doc: { _id: docId, name: 'main.tex' },
          },
        ],
        files: [],
        folders: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        {
          _id: docId,
          name: 'main.tex',
          lines: ['\\documentclass{article}', 'Overleaf content'],
          rev: 1,
        },
      ])

      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          {
            id: 'drive-main-1',
            name: 'main.tex',
            mimeType: 'text/plain',
            md5Checksum: 'chk_drive',
          },
        ],
        nextPageToken: null,
      })

      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('\\documentclass{article}\nDifferent Drive content', 'utf8')
      )

      GoogleDriveClient.uploadFile.mockResolvedValue({ id: 'drive-main-1', md5Checksum: 'chk_new' })
      DocstoreManager.promises.getDoc.mockResolvedValue({
        lines: ['\\documentclass{article}', 'Overleaf content'],
        rev: 1,
      })

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      // Must NEVER overwrite Overleaf on initial sync
      // Overleaf file is not overwritten; a Drive-side conflicting version is kept as a conflict copy.
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalledWith(projectId, '/main.tex', expect.anything(), expect.anything(), expect.anything(), expect.anything())
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(projectId, expect.stringContaining('Google Drive Conflict'), expect.anything(), expect.anything(), expect.anything(), 'new')
      // Instead pushes to Drive
      expect(GoogleDriveClient.uploadFile).toHaveBeenCalled()
    })

    it('pushes Overleaf doc to Google Drive without editing Overleaf when both differ', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({ modifiedCount: 1 })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'main.tex': { driveFileId: 'drive-main-1', rev: 1, md5Checksum: 'chk1' },
        },
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [{ path: '/main.tex', doc: { _id: new MockObjectId(docId), name: 'main.tex' } }],
        files: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        { _id: docId, lines: ['\\documentclass{article}', 'Overleaf local edits'], rev: 3 },
      ])
      DocstoreManager.promises.getDoc.mockResolvedValue({
        lines: ['\\documentclass{article}', 'Overleaf local edits'],
        rev: 3,
      })
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [{ id: 'drive-main-1', name: 'main.tex', mimeType: 'text/plain', md5Checksum: 'chk_drive_new' }],
        nextPageToken: null,
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('\\documentclass{article}\nDrive conflicting edits', 'utf8')
      )
      GoogleDriveClient.uploadFile.mockResolvedValue({ id: 'drive-main-1', md5Checksum: 'chk3' })

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      // Overleaf file is not overwritten; a Drive-side conflicting version is kept as a conflict copy.
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalledWith(projectId, '/main.tex', expect.anything(), expect.anything(), expect.anything(), expect.anything())
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(projectId, expect.stringContaining('Google Drive Conflict'), expect.anything(), expect.anything(), expect.anything(), 'new')
      expect(GoogleDriveClient.uploadFile).toHaveBeenCalled()
    })

    it('pushes Overleaf binary file to Drive without editing Overleaf when both differ', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({ modifiedCount: 1 })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'logo.png': { driveFileId: 'drive-file-png', md5Checksum: 'pngmd5-old', overleafHash: 'ov-hash-old' },
        },
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [{ path: '/logo.png', file: { _id: fileId, name: 'logo.png', hash: 'ov-hash-new' } }],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [{ id: 'drive-file-png', name: 'logo.png', mimeType: 'image/png', md5Checksum: 'pngmd5-drive-new' }],
        nextPageToken: null,
      })
      HistoryManager.promises.requestBlobWithProjectId.mockResolvedValue({
        stream: Buffer.from('NEWPNGDATA'),
      })
      GoogleDriveClient.uploadFile.mockResolvedValue({ id: 'drive-file-png', md5Checksum: 'pngmd5-uploaded' })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('DRIVEPNG'))

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      // Drive version is kept as a conflict copy; logo.png itself is not overwritten.
      expect(EditorController.promises.upsertFileWithPath).toHaveBeenCalledTimes(1)
      expect(EditorController.promises.upsertFileWithPath).toHaveBeenCalledWith(projectId, expect.stringContaining('Google Drive Conflict'), expect.anything(), null, 'google-drive', expect.anything(), 'new')
      expect(EditorController.promises.upsertFileWithPath).not.toHaveBeenCalledWith(projectId, '/logo.png', expect.anything(), null, 'google-drive', expect.anything(), expect.anything())
      expect(GoogleDriveClient.uploadFile).toHaveBeenCalled()
    })

    it('pushes the doc to Google Drive instead of creating a conflict copy, when only Overleaf changed since the last sync', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        modifiedCount: 1,
      })

      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })

      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(
        projectFolderId
      )

      // Same state doc is read both by syncProject itself and internally by
      // handleOutboundDocUpdate - same shape works for both call sites here.
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'main.tex': {
            driveFileId: 'drive-main-1',
            rev: 1,
            md5Checksum: 'chk1',
          },
        },
      })

      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [
          {
            path: '/main.tex',
            doc: { _id: new MockObjectId(docId), name: 'main.tex' },
          },
        ],
        files: [],
      })

      // Overleaf's rev moved (2 vs the last-synced 1) - only Overleaf changed.
      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        {
          _id: docId,
          lines: ['\\documentclass{article}', 'Overleaf local edit'],
          rev: 2,
        },
      ])
      DocstoreManager.promises.getDoc.mockResolvedValue({
        lines: ['\\documentclass{article}', 'Overleaf local edit'],
        rev: 2,
      })

      // Drive's checksum is unchanged from the last sync - Drive was never
      // touched, only Overleaf was.
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          {
            id: 'drive-main-1',
            name: 'main.tex',
            mimeType: 'text/plain',
            md5Checksum: 'chk1',
          },
        ],
        nextPageToken: null,
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('\\documentclass{article}\nOld synced content', 'utf8')
      )
      GoogleDriveClient.uploadFile.mockResolvedValue({
        id: 'drive-main-1',
        md5Checksum: 'chk_new_pushed',
        modifiedTime: '2026-09-02T10:00:00Z',
      })

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      expect(GoogleDriveClient.uploadFile).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'main.tex',
        expect.anything(),
        'text/plain',
        'drive-main-1'
      )
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalled()

      const updateCall = db.googleDriveProjectStates.updateOne.mock.calls.find(
        call => call[1]?.$set?.fileMap?.['main.tex'] !== undefined
      )
      expect(updateCall[1].$set.fileMap['main.tex'].md5Checksum).toBe(
        'chk_new_pushed'
      )
    })

    it('never destructively overwrites live Overleaf content when it is not confirmed that Drive actually changed', async function () {
      // Reproduces the state left behind by an earlier conflict: fileMap's
      // rev already matches Overleaf's current rev (so
      // overleafModifiedSinceSync reads false) and its md5Checksum already
      // matches Drive's current checksum (so driveModifiedSinceSync also
      // reads false) - yet the actual content still differs, because the
      // conflict branch never pushed Overleaf's content to Drive, it only
      // recorded bookkeeping. With neither flag confirming a change, this
      // must never fall through to "Drive wins" and clobber the live doc.
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        modifiedCount: 1,
      })

      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })

      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(
        projectFolderId
      )

      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'main.tex': {
            driveFileId: 'drive-main-1',
            rev: 2, // already matches Overleaf's current rev below
            md5Checksum: 'chk_unchanged', // already matches Drive's current checksum below
          },
        },
      })

      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [
          {
            path: '/main.tex',
            doc: { _id: new MockObjectId(docId), name: 'main.tex' },
          },
        ],
        files: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        {
          _id: docId,
          lines: ['\\documentclass{article}', 'Live Overleaf content'],
          rev: 2,
        },
      ])
      DocstoreManager.promises.getDoc.mockResolvedValue({
        lines: ['\\documentclass{article}', 'Live Overleaf content'],
        rev: 2,
      })

      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          {
            id: 'drive-main-1',
            name: 'main.tex',
            mimeType: 'text/plain',
            md5Checksum: 'chk_unchanged',
          },
        ],
        nextPageToken: null,
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('\\documentclass{article}\nStale Drive content', 'utf8')
      )
      GoogleDriveClient.uploadFile.mockResolvedValue({
        id: 'drive-main-1',
        md5Checksum: 'chk_pushed_now',
        modifiedTime: '2026-09-02T11:00:00Z',
      })

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalled()
    })

    it('pushes a binary file to Google Drive instead of silently skipping it, when only Overleaf changed since the last sync', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        modifiedCount: 1,
      })

      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })

      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(
        projectFolderId
      )

      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'logo.png': {
            driveFileId: 'drive-file-png',
            md5Checksum: 'pngmd5-old',
            overleafHash: 'ov-hash-old',
            entityType: 'file',
          },
        },
      })

      // Overleaf's file hash changed (re-uploaded), Drive's is untouched.
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [
          {
            path: '/logo.png',
            file: { _id: fileId, name: 'logo.png', hash: 'ov-hash-new' },
          },
        ],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])

      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          {
            id: 'drive-file-png',
            name: 'logo.png',
            mimeType: 'image/png',
            md5Checksum: 'pngmd5-old',
          },
        ],
        nextPageToken: null,
      })

      HistoryManager.promises.requestBlobWithProjectId.mockResolvedValue({
        stream: Buffer.from('NEWPNGDATA'),
      })
      GoogleDriveClient.uploadFile.mockResolvedValue({
        id: 'drive-file-png',
        md5Checksum: 'pngmd5-new',
        modifiedTime: '2026-09-02T10:00:00Z',
      })

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      expect(GoogleDriveClient.uploadFile).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'logo.png',
        expect.anything(),
        'image/png',
        'drive-file-png'
      )
      expect(
        EditorController.promises.upsertFileWithPath
      ).not.toHaveBeenCalled()

      const updateCall = db.googleDriveProjectStates.updateOne.mock.calls.find(
        call => call[1]?.$set?.fileMap?.['logo.png'] !== undefined
      )
      expect(updateCall[1].$set.fileMap['logo.png'].md5Checksum).toBe(
        'pngmd5-new'
      )
    })

    it('imports nested folders with the importing user through the native mkdirp promise contract', async function () {
      GoogleDriveClient.listFiles.mockImplementation(async (_userId, query) => ({
        files: query.startsWith(`'${projectFolderId}'`)
          ? [{ id: 'chapters-folder', name: 'chapters', mimeType: 'application/vnd.google-apps.folder' }]
          : query.startsWith("'chapters-folder'")
            ? [{ id: 'sections-folder', name: 'sections', mimeType: 'application/vnd.google-apps.folder' }]
            : [{ id: driveFileId, name: 'intro.tex', mimeType: 'text/plain' }],
        nextPageToken: null,
      }))
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('Introduction'))
      EditorController.promises.upsertDocWithPath.mockResolvedValue({ doc: { _id: docId } })

      const mkdirp = vi.fn(function (projectId, path, userId, callback) {
        callback(null, [], { _id: 'imported-folder' })
      })
      EditorController.promises.mkdirp.mockImplementation(
        promisifyMultiResult(mkdirp, ['newFolders', 'lastFolder'])
      )

      try {
        const result = await GoogleDriveSyncManager.downloadDriveFolderToOverleaf(
          projectId, userId, projectFolderId
        )

        expect(result.success).toBe(true)
        expect(mkdirp).toHaveBeenCalledTimes(2)
        for (const folderPath of ['/chapters', '/chapters/sections']) {
          expect(mkdirp).toHaveBeenCalledWith(
            projectId, folderPath, new MockObjectId(userId), expect.any(Function)
          )
        }
        expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
          projectId, '/chapters/sections/intro.tex', ['Introduction'],
          'google-drive', new MockObjectId(userId), 'new'
        )
      } finally {
        EditorController.promises.mkdirp.mockReset()
      }
    })

    it('downloadDriveFolderToOverleaf imports files and automatically sets root doc', async function () {
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          {
            id: 'drive-file-png',
            name: 'logo.png',
            mimeType: 'image/png',
            md5Checksum: 'pngmd5',
            relativePath: 'logo.png',
            isFolder: false,
          },
          {
            id: 'drive-doc-bib',
            name: 'references.bib',
            mimeType: 'text/plain',
            md5Checksum: 'bibmd5',
            relativePath: 'references.bib',
            isFolder: false,
          },
        ],
        nextPageToken: null,
      })

      GoogleDriveClient.downloadFileBuffer.mockImplementation((uId, fileId) => {
        if (fileId === 'drive-file-png')
          return Promise.resolve(Buffer.from('PNGDATA'))
        return Promise.resolve(Buffer.from('@article{test, author={Test}}'))
      })

      EditorController.promises.upsertFileWithPath.mockResolvedValue({ file: {} })
      EditorController.promises.upsertDocWithPath.mockResolvedValue({ doc: {} })

      const res = await GoogleDriveSyncManager.downloadDriveFolderToOverleaf(projectId, userId, projectFolderId)

      expect(res.success).toBe(true)
      expect(
        DocumentUpdaterHandler.promises.flushProjectToMongo
      ).toHaveBeenCalledWith(projectId)
      expect(EditorController.promises.upsertFileWithPath).toHaveBeenCalledWith(
        projectId,
        '/logo.png',
        expect.any(String),
        null,
        'google-drive',
        expect.anything(), 'new'
      )
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        projectId,
        '/references.bib',
        ['@article{test, author={Test}}'],
        'google-drive',
        expect.anything(), 'new'
      )
      expect(ProjectRootDocManager.promises.setRootDocAutomatically).toHaveBeenCalledWith(projectId)
    })

    it('records the Overleaf blob hash of an imported binary file so the next poll does not report a false conflict (bug 2)', async function () {
      const { createHash } = await import('node:crypto')
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          {
            id: 'drive-file-png',
            name: 'logo.png',
            mimeType: 'image/png',
            md5Checksum: 'pngmd5',
            relativePath: 'logo.png',
            isFolder: false,
          },
        ],
        nextPageToken: null,
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('PNGDATA'))
      EditorController.promises.upsertFileWithPath.mockResolvedValue({ file: {} })

      await GoogleDriveSyncManager.downloadDriveFolderToOverleaf(projectId, userId, projectFolderId)

      const saved = db.googleDriveProjectStates.updateOne.mock.calls.find(
        call => call[1]?.$set?.fileMap
      )
      const expectedHash = createHash('sha1')
        .update(`blob ${Buffer.byteLength('PNGDATA')}\x00`)
        .update('PNGDATA')
        .digest('hex')
      expect(saved[1].$set.fileMap['logo.png'].overleafHash).toBe(expectedHash)
    })

    it('deletes the file from Google Drive instead of resurrecting it in Overleaf, when a previously-synced file was deleted locally', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        modifiedCount: 1,
      })

      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })

      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(
        projectFolderId
      )

      // Previously synced: fileMap already knows about this path/driveFileId
      // from an earlier sync.
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'main (Google Drive Conflict 2026-09-01-2205).tex': {
            driveFileId: 'drive-conflict-file-1',
            md5Checksum: 'conflictmd5',
            rev: 1,
          },
        },
      })

      // The user deleted it in Overleaf, so it's no longer among the
      // project's entities.
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])

      // But it's still sitting in Drive, unchanged since last sync.
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          {
            id: 'drive-conflict-file-1',
            name: 'main (Google Drive Conflict 2026-09-01-2205).tex',
            mimeType: 'text/plain',
            md5Checksum: 'conflictmd5',
          },
        ],
        nextPageToken: null,
      })

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      expect(GoogleDriveClient.deleteFile).toHaveBeenCalledWith(
        userId,
        'drive-conflict-file-1'
      )
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalled()
      expect(
        EditorController.promises.upsertFileWithPath
      ).not.toHaveBeenCalled()

      const updateCall = db.googleDriveProjectStates.updateOne.mock.calls.find(
        call => call[1]?.$set?.fileMap !== undefined
      )
      expect(
        updateCall[1].$set.fileMap[
          'main (Google Drive Conflict 2026-09-01-2205).tex'
        ]
      ).toBeUndefined()
    })

    it('does not delete entity in Overleaf if removed from Drive during outbound sync', async function () {
      // A 404 is proof only while the project folder is still readable.
      GoogleDriveClient.getFileMetadata.mockImplementation(async (_userId, fileId) => {
        if (fileId === projectFolderId) return { id: fileId, trashed: false }
        throw Object.assign(new Error('not found'), { status: 404 })
      })
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({ modifiedCount: 1 })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {
          'deleted.tex': { driveFileId: 'deleted-drive-file', rev: 1 },
        },
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [{ path: '/deleted.tex', doc: { _id: docId, name: 'deleted.tex' } }],
        files: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        { _id: docId, name: 'deleted.tex', lines: ['still in overleaf'], rev: 1 },
      ])
      DocstoreManager.promises.getDoc.mockResolvedValue({
        lines: ['still in overleaf'],
        rev: 1,
      })
      GoogleDriveClient.uploadFile.mockResolvedValue({ id: 'drive-deleted-new', md5Checksum: 'chk' })
      // Removed in Drive: listFiles returns empty
      GoogleDriveClient.listFiles.mockResolvedValue({ files: [], nextPageToken: null })

      const res = await GoogleDriveSyncManager.syncProject(projectId, userId)

      expect(res.success).toBe(true)
      // Deleted in Drive and unchanged in Overleaf: the deletion is propagated,
      // and the file is not recreated in Drive.
      expect(EditorController.promises.deleteEntityWithPath).toHaveBeenCalledWith(projectId, '/deleted.tex', 'google-drive', expect.anything(), expect.objectContaining({ id: String(docId), hash: expect.stringMatching(/^doc:[a-f0-9]{40}$/) }))
      expect(GoogleDriveClient.uploadFile).not.toHaveBeenCalled()
    })

    it('guards pendingChanges clear in syncProject with timestamp captured before flushProjectToMongo', async function () {
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({ modifiedCount: 1 })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'My Project',
        owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(projectFolderId)
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        fileMap: {},
      })
      let duringFlushTime
      DocumentUpdaterHandler.promises.flushProjectToMongo.mockImplementation(
        async () => {
          await new Promise(resolve => setTimeout(resolve, 10))
          duringFlushTime = new Date()
        }
      )
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [],
        nextPageToken: null,
      })

      await GoogleDriveSyncManager.syncProject(projectId, userId)

      const clearCall = db.googleDriveProjectStates.updateOne.mock.calls.find(
        ([, update]) => update.$unset?.outboundDirtyAt !== undefined
      )
      expect(clearCall).toBeDefined()
      const [filter, update] = clearCall
      expect(filter.$or).toEqual([
        { outboundDirtyAt: { $lte: expect.any(Date) } },
        { outboundDirtyAt: null },
        { outboundDirtyAt: { $exists: false } },
      ])
      expect(filter.$or[0].outboundDirtyAt.$lte.getTime()).toBeLessThanOrEqual(
        duringFlushTime.getTime()
      )
      expect(update).toEqual({
        $set: { pendingChanges: {} },
        $unset: { outboundDirtyAt: '' },
      })
    })
  })

  describe('Incremental Polling: pollUserChanges', function () {
    it('returns unlinked if user has no credentials', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue(null)

      const result = await GoogleDriveSyncManager.pollUserChanges(userId)
      expect(result).toEqual({ unlinked: true })
    })

    it('initializes startPageToken if credentials do not have one', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: null,
      })

      GoogleDriveClient.getStartPageToken.mockResolvedValue('token-12345')

      const result = await GoogleDriveSyncManager.pollUserChanges(userId)
      expect(result).toEqual({
        initialized: true,
        startPageToken: 'token-12345',
      })
      expect(GoogleDriveClient.getStartPageToken).toHaveBeenCalledWith(userId, { persist: false })
    })

    it('does not mark eligible projects when initializing a cursor', async () => {
      db.googleDriveProjectStates.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([{ projectId, userId }]) })
      db.googleDriveUserCredentials.findOne.mockResolvedValue({ rootFolderId, startPageToken: null })
      GoogleDriveClient.getStartPageToken.mockResolvedValue('baseline')
      const result = await GoogleDriveSyncManager.pollUserChanges(userId)
      expect(result.initialized).toBe(true)
      expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, update]) => update.$set?.reconciliationRequired)).toBe(false)
    })

    it('handles empty changes list gracefully and updates startPageToken', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-100',
      })

      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [],
        nextPageToken: null,
        newStartPageToken: 'token-105',
      })

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res).toEqual({
        success: true,
        processedCount: 0,
        newStartPageToken: 'token-105',
      })
      expect(db.googleDriveUserCredentials.updateOne).toHaveBeenCalledWith(
        { user_id: expect.anything() },
        {
          $set: {
            startPageToken: 'token-105',
            updatedAt: expect.any(Date),
          },
        }
      )
    })

    it('creates new project when a new folder is created in Overleaf root', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-123',
      })

      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'new-folder-id-888',
            removed: false,
            file: {
              id: 'new-folder-id-888',
              name: 'New Research Paper',
              mimeType: 'application/vnd.google-apps.folder',
              parents: [rootFolderId],
              trashed: false,
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-124',
      })

      const cursorMock = {
        toArray: vi.fn().mockResolvedValue([]),
      }
      db.googleDriveProjectStates.find.mockReturnValue(cursorMock)

      ProjectCreationHandler.promises.createBlankProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'New Research Paper',
      })

      db.googleDriveProjectStates.insertOne.mockResolvedValue({
        insertedId: projectId,
      })
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'New Research Paper',
        owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(
        'new-folder-id-888'
      )
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [],
        nextPageToken: null,
      })

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(
        ProjectCreationHandler.promises.createBlankProject
      ).toHaveBeenCalledWith(userId, 'New Research Paper')
      expect(db.googleDriveUserCredentials.updateOne).toHaveBeenCalledWith(
        { user_id: expect.anything() },
        {
          $set: {
            startPageToken: 'token-124',
            updatedAt: expect.any(Date),
          },
        }
      )
    })

    it('unlinks the project and deletes no Overleaf entities when its folder is trashed in Drive', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-123',
      })

      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: projectFolderId,
            removed: true,
            file: {
              id: projectFolderId,
              name: 'Deleted Project Folder',
              mimeType: 'application/vnd.google-apps.folder',
              parents: [rootFolderId],
              trashed: true,
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-125',
      })

      const cursorMock = {
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'Deleted Project Folder',
            fileMap: {},
          },
        ]),
      }
      db.googleDriveProjectStates.find.mockReturnValue(cursorMock)
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        modifiedCount: 1,
      })

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(ProjectEntityHandler.promises.getAllEntities).not.toHaveBeenCalled()
      expect(
        EditorController.promises.deleteEntityWithPath
      ).not.toHaveBeenCalled()
      expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
        { projectId: expect.anything() },
        expect.objectContaining({
          $set: expect.objectContaining({
            unlinked: true,
            unlinkReason: 'drive_folder_trashed',
            syncSuspended: true,
          }),
        })
      )
    })

    it('ignores project states that are already unlinked', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-123',
      })
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: projectFolderId,
            removed: true,
            file: {
              id: projectFolderId,
              name: 'Gone',
              mimeType: 'application/vnd.google-apps.folder',
              parents: [rootFolderId],
              trashed: true,
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-126',
      })
      db.googleDriveProjectStates.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'Gone',
            unlinked: true,
            unlinkReason: 'drive_folder_trashed',
          },
        ]),
      })
      db.googleDriveProjectStates.updateOne.mockResolvedValue({
        modifiedCount: 0,
      })

      await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(ProjectEntityHandler.promises.getAllEntities).not.toHaveBeenCalled()
      expect(
        EditorController.promises.deleteEntityWithPath
      ).not.toHaveBeenCalled()
    })

    it('applies doc updates and deletions from incremental changes', async function () {
      // A 404 is proof only while the project folder is still readable.
      GoogleDriveClient.getFileMetadata.mockImplementation(async (_userId, fileId) => {
        if (fileId === projectFolderId) return { id: fileId, trashed: false }
        throw Object.assign(new Error('not found'), { status: 404 })
      })
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-100',
      })

      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'file-doc-1',
            removed: false,
            file: {
              id: 'file-doc-1',
              name: 'section1.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
            },
          },
          {
            fileId: 'file-doc-old',
            removed: true,
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-101',
      })

      const cursorMock = {
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            fileMap: {
              'old-section.tex': {
                driveFileId: 'file-doc-old',
              },
            },
          },
        ]),
      }
      db.googleDriveProjectStates.find.mockReturnValue(cursorMock)

      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('New section content', 'utf8')
      )
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      EditorController.promises.upsertDocWithPath.mockResolvedValue({
        doc: { _id: docId, rev: 8 },
      })
      EditorController.promises.deleteEntityWithPath.mockResolvedValue(true)

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        expect.anything(),
        '/section1.tex',
        ['New section content'],
        'google-drive',
        userId, 'new'
      )
      // The snapshot contains no local entity. A blind path delete would
      // remove a document created in the meantime.
      expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
      expect(db.googleDriveProjectStates.updateOne.mock.calls
        .map(([, update]) => update.$set?.fileMap).filter(Boolean).at(-1))
        .not.toHaveProperty('old-section.tex')
      expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
        { projectId: expect.anything() },
        expect.objectContaining({
          $set: expect.objectContaining({
            fileMap: expect.objectContaining({
              'section1.tex': expect.objectContaining({
                rev: 8,
              }),
            }),
          }),
        })
      )
    })

    it('resolves nested subfolder paths when a new file is added inside a subfolder', async function () {
      const subfolderId = 'subfolder-id-777'

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-500',
      })

      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'new-nested-file-id',
            removed: false,
            file: {
              id: 'new-nested-file-id',
              name: 'intro.tex',
              mimeType: 'text/plain',
              parents: [subfolderId],
              trashed: false,
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-501',
      })

      const cursorMock = {
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            folderMap: {
              [subfolderId]: 'chapters',
            },
            fileMap: {},
          },
        ]),
      }
      db.googleDriveProjectStates.find.mockReturnValue(cursorMock)

      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('\\section{Introduction}', 'utf8')
      )
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      EditorController.promises.upsertDocWithPath.mockResolvedValue({
        doc: { _id: 'doc-intro-id', rev: 1 },
      })

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        expect.anything(),
        '/chapters/intro.tex',
        ['\\section{Introduction}'],
        'google-drive',
        userId, 'new'
      )
      expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
        { projectId: expect.anything() },
        expect.objectContaining({
          $set: expect.objectContaining({
            fileMap: expect.objectContaining({
              'chapters/intro.tex': expect.objectContaining({
                driveFileId: 'new-nested-file-id',
                rev: 1,
              }),
            }),
          }),
        })
      )
    })

    it('defers a change and keeps the page token when the Overleaf lookup fails', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-700',
      })
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'deferred-file-id',
            removed: false,
            file: {
              id: 'deferred-file-id',
              name: 'main.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'deferred-md5',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-701',
      })
      db.googleDriveProjectStates.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            folderMap: {},
            fileMap: {},
          },
        ]),
      })
      DocstoreManager.promises.getAllDocs.mockRejectedValue(
        new Error('docstore down')
      )
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('drive text', 'utf8')
      )

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalled()
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'main.tex' }),
        expect.stringContaining('deferring')
      )
      expect(db.googleDriveUserCredentials.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({ startPageToken: 'token-701' }),
        })
      )
    })

    it('reloads the project lookup for a later change after an earlier change wrote to the project', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-800',
      })
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'first-file-id',
            removed: false,
            file: {
              id: 'first-file-id',
              name: 'first.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'first-md5',
            },
          },
          {
            fileId: 'second-file-id',
            removed: false,
            file: {
              id: 'second-file-id',
              name: 'second.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'second-md5',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-802',
      })
      db.googleDriveProjectStates.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            folderMap: {},
            fileMap: {},
          },
        ]),
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('content', 'utf8')
      )
      EditorController.promises.upsertDocWithPath.mockResolvedValue({
        doc: { _id: 'doc-id', rev: 1 },
      })

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledTimes(
        2
      )
      // The first write invalidates the project entry, so the second change
      // loads the tree again rather than using the pre-write listing.
      expect(
        ProjectEntityHandler.promises.getAllEntities
      ).toHaveBeenCalledTimes(2)
      expect(db.googleDriveUserCredentials.updateOne).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({ startPageToken: 'token-802' }),
        })
      )
    })

    it('dynamically discovers unknown parent subfolder hierarchy using GoogleDriveClient.getFileMetadata', async function () {
      const unknownSubfolderId = 'unknown-subfolder-999'

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-600',
      })

      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'nested-fig-id',
            removed: false,
            file: {
              id: 'nested-fig-id',
              name: 'diagram.png',
              mimeType: 'image/png',
              parents: [unknownSubfolderId],
              trashed: false,
              md5Checksum: 'diagmd5',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-601',
      })

      const cursorMock = {
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            folderMap: {},
            fileMap: {},
          },
        ]),
      }
      db.googleDriveProjectStates.find.mockReturnValue(cursorMock)
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })

      GoogleDriveClient.getFileMetadata.mockResolvedValue({
        id: unknownSubfolderId,
        name: 'figures',
        mimeType: 'application/vnd.google-apps.folder',
        parents: [projectFolderId],
        trashed: false,
      })

      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('PNG_BYTES')
      )
      EditorController.promises.upsertFileWithPath.mockResolvedValue(true)

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(GoogleDriveClient.getFileMetadata).toHaveBeenCalledWith(
        userId,
        unknownSubfolderId,
        'id,name,mimeType,parents,trashed'
      )
      expect(EditorController.promises.upsertFileWithPath).toHaveBeenCalledWith(
        expect.anything(),
        '/figures/diagram.png',
        expect.any(String),
        null,
        'google-drive',
        userId, 'new'
      )
    })

    it('applies binary file updates from incremental changes', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-200',
      })

      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'file-img-1',
            removed: false,
            file: {
              id: 'file-img-1',
              name: 'plot.png',
              mimeType: 'image/png',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'newpngmd5',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-201',
      })

      const cursorMock = {
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            fileMap: {},
          },
        ]),
      }
      db.googleDriveProjectStates.find.mockReturnValue(cursorMock)
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })

      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('PNG_BYTES')
      )
      EditorController.promises.upsertFileWithPath.mockResolvedValue(true)

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(EditorController.promises.upsertFileWithPath).toHaveBeenCalledWith(
        expect.anything(),
        '/plot.png',
        expect.any(String),
        null,
        'google-drive',
        userId, 'new'
      )
    })

    it('creates conflict copy during poll changes when doc is concurrently modified', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-300',
      })

      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'file-doc-conflicting',
            removed: false,
            file: {
              id: 'file-doc-conflicting',
              name: 'main.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-301',
      })

      const cursorMock = {
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            fileMap: {
              'main.tex': {
                driveFileId: 'file-doc-conflicting',
                rev: 1, // last synced rev was 1
              },
            },
          },
        ]),
      }
      db.googleDriveProjectStates.find.mockReturnValue(cursorMock)

      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('Drive remote edits', 'utf8')
      )
      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        {
          _id: docId,
          lines: ['Overleaf local concurrent edits'],
          rev: 4, // local rev bumped to 4
        },
      ])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [
          {
            path: '/main.tex',
            doc: { _id: new MockObjectId(docId), name: 'main.tex' },
          },
        ],
        files: [],
      })
      EditorController.promises.upsertDocWithPath.mockResolvedValue(true)

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(
        EditorController.promises.upsertDocWithPath
      ).not.toHaveBeenCalledWith(
        expect.anything(),
        '/main.tex',
        expect.anything(),
        expect.anything(),
        expect.anything(), expect.anything()
      )
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringMatching(/^\/main \(Google Drive Conflict .*\)\.tex$/),
        ['Drive remote edits'],
        'google-drive',
        userId, 'new'
      )
      expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
        { projectId: expect.anything() },
        expect.objectContaining({
          $push: {
            conflicts: {
              $each: [
                expect.objectContaining({
                  path: 'main.tex',
                  conflictPath: expect.stringMatching(
                    /^main \(Google Drive Conflict .*\)\.tex$/
                  ),
                  detectedAt: expect.any(Date),
                }),
              ],
              $slice: -20,
            },
          },
        })
      )
    })

    it('creates conflict copy during poll changes when binary file is concurrently modified', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-300',
      })

      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'file-img-conflicting',
            removed: false,
            file: {
              id: 'file-img-conflicting',
              name: 'diagram.png',
              mimeType: 'image/png',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'drive-diag-md5-new',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-301',
      })

      const cursorMock = {
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            fileMap: {
              'diagram.png': {
                driveFileId: 'file-img-conflicting',
                md5Checksum: 'diag-md5-old',
                overleafHash: 'ov-diag-hash-old',
                entityType: 'file',
              },
            },
          },
        ]),
      }
      db.googleDriveProjectStates.find.mockReturnValue(cursorMock)

      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('Drive remote png edits')
      )
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [
          {
            path: '/diagram.png',
            file: {
              _id: new MockObjectId(fileId),
              name: 'diagram.png',
              hash: 'ov-diag-hash-new',
            },
          },
        ],
      })
      EditorController.promises.upsertFileWithPath.mockResolvedValue(true)

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(
        EditorController.promises.upsertFileWithPath
      ).not.toHaveBeenCalledWith(
        expect.anything(),
        '/diagram.png',
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(), expect.anything()
      )
      expect(EditorController.promises.upsertFileWithPath).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringMatching(/^\/diagram \(Google Drive Conflict .*\)\.png$/),
        expect.any(String),
        null,
        'google-drive',
        userId, 'new'
      )
      expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
        { projectId: expect.anything() },
        expect.objectContaining({
          $push: {
            conflicts: {
              $each: [
                expect.objectContaining({
                  path: 'diagram.png',
                  conflictPath: expect.stringMatching(
                    /^diagram \(Google Drive Conflict .*\)\.png$/
                  ),
                  detectedAt: expect.any(Date),
                }),
              ],
              $slice: -20,
            },
          },
        })
      )
    })

    it('ignores a Drive change event whose checksum already matches the last-synced state, instead of re-fetching or misreading it as a conflict', async function () {
      // This is what happens right after our own outbound push updates a
      // file on Drive: the Changes API reports a real change (Drive's
      // content genuinely did change), but it's just an echo of a write we
      // ourselves just made - already fully reflected in fileMap. Without
      // this check, the very next poll re-processes it as if it were a
      // fresh Drive-side edit, and if Overleaf's rev has moved on since,
      // misclassifies it as a concurrent-edit conflict.
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-400',
      })

      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'file-doc-echo',
            removed: false,
            file: {
              id: 'file-doc-echo',
              name: 'main.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'chk_pushed_by_us',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-401',
      })

      const cursorMock = {
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            fileMap: {
              'main.tex': {
                driveFileId: 'file-doc-echo',
                rev: 4,
                md5Checksum: 'chk_pushed_by_us',
              },
            },
          },
        ]),
      }
      db.googleDriveProjectStates.find.mockReturnValue(cursorMock)

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(GoogleDriveClient.downloadFileBuffer).not.toHaveBeenCalled()
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalled()
    })

    it('keeps an unmapped Overleaf file when a Drive file with the same path appears (bug 3)', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-900',
      })
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'drive-new-main',
            removed: false,
            file: {
              id: 'drive-new-main',
              name: 'main.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'chk-drive',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-901',
      })
      db.googleDriveProjectStates.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            fileMap: {},
          },
        ]),
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [{ path: '/main.tex', doc: { _id: new MockObjectId(docId), name: 'main.tex' } }],
        files: [],
        folders: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        { _id: docId, lines: ['Overleaf content'], rev: 2 },
      ])
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('Drive content', 'utf8'))

      await GoogleDriveSyncManager.pollUserChanges(userId)

      // The Overleaf file must not be overwritten silently; the Drive copy goes to a conflict copy.
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalledWith(
        expect.anything(), '/main.tex', expect.anything(), expect.anything(), expect.anything(), expect.anything()
      )
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        expect.anything(), expect.stringContaining('Google Drive Conflict'), ['Drive content'], expect.anything(), expect.anything(), 'new'
      )
    })

    it('skips a Drive file whose name Overleaf rejects, records a warning, and still advances the cursor (bug 4)', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-950',
      })
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'drive-bad-name',
            removed: false,
            file: {
              id: 'drive-bad-name',
              name: ' leading-space.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'chk-bad',
            },
          },
          {
            fileId: 'drive-good',
            removed: false,
            file: {
              id: 'drive-good',
              name: 'good.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'chk-good',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-951',
      })
      db.googleDriveProjectStates.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            fileMap: {},
          },
        ]),
      })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [], files: [], folders: [] })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('content', 'utf8'))
      EditorController.promises.upsertDocWithPath.mockResolvedValue({ doc: { rev: 1 } })

      await GoogleDriveSyncManager.pollUserChanges(userId)

      // The bad name is never sent to Overleaf.
      expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalledWith(
        expect.anything(), '/ leading-space.tex', expect.anything(), expect.anything(), expect.anything(), expect.anything()
      )
      // The valid file is still applied.
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        expect.anything(), '/good.tex', ['content'], expect.anything(), expect.anything(), 'new'
      )
      // The skip is recorded for the UI.
      expect(
        db.googleDriveProjectStates.updateOne.mock.calls.some(
          ([, update]) => update.$push?.skippedFiles
        )
      ).toBe(true)
      // The cursor moves past the bad file instead of stalling the account.
      expect(db.googleDriveUserCredentials.updateOne).toHaveBeenCalledWith(
        { user_id: expect.anything() },
        { $set: expect.objectContaining({ startPageToken: 'token-951' }) }
      )
    })

    it('skips a root folder whose project cannot be created, so the rest of the account still syncs (bug 4)', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-960',
      })
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'drive-folder-ab',
            removed: false,
            file: {
              id: 'drive-folder-ab',
              name: 'A/B',
              mimeType: 'application/vnd.google-apps.folder',
              parents: [rootFolderId],
              trashed: false,
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-961',
      })
      db.googleDriveProjectStates.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) })
      ProjectCreationHandler.promises.createBlankProject.mockRejectedValue(new Error('invalid project name'))

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(db.googleDriveUserCredentials.updateOne).toHaveBeenCalledWith(
        { user_id: expect.anything() },
        { $set: expect.objectContaining({ startPageToken: 'token-961' }) }
      )
    })

    it('releases the poll lease only for the holder that claimed it (bug 6)', async function () {
      hasGoogleDriveAccess.mockResolvedValue(false)
      db.googleDriveUserCredentials.updateOne.mockResolvedValue({ matchedCount: 1 })

      await GoogleDriveSyncManager.pollUserChanges(userId)

      const claim = db.googleDriveUserCredentials.updateOne.mock.calls.find(
        ([, update]) => update.$set?.pollLeaseExpiresAt
      )
      const release = db.googleDriveUserCredentials.updateOne.mock.calls.find(
        ([, update]) => update.$unset?.pollLeaseExpiresAt !== undefined
      )
      expect(claim).toBeDefined()
      expect(release).toBeDefined()
      expect(release[0].pollLeaseToken).toBeDefined()
      expect(release[0].pollLeaseToken).toBe(claim[1].$set.pollLeaseToken)
    })

    it('renews the poll lease while a long poll runs (bug 6)', async function () {
      vi.useFakeTimers()
      hasGoogleDriveAccess.mockResolvedValue(true)
      db.googleDriveUserCredentials.updateOne.mockResolvedValue({ matchedCount: 1 })
      // The poll never finishes, so only renewal can keep its lease alive.
      db.googleDriveProjectStates.find.mockReturnValue({
        toArray: () => new Promise(() => {}),
      })

      GoogleDriveSyncManager.pollUserChanges(userId)
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000)

      const renewals = db.googleDriveUserCredentials.updateOne.mock.calls.filter(
        ([filter, update]) => filter.pollLeaseToken && update.$set?.pollLeaseExpiresAt
      )
      expect(renewals.length).toBeGreaterThanOrEqual(2)
      vi.useRealTimers()
    })

    it('re-reads project state after taking the lock, so a poll write does not undo a sync that finished meanwhile (bug 5)', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-970',
      })
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'drive-other',
            removed: false,
            file: {
              id: 'drive-other',
              name: 'other.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'chk-other',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-971',
      })
      const freshMain = { driveFileId: 'drive-main', md5Checksum: 'chk-main', rev: 3, entityType: 'doc' }
      const base = {
        projectId: new MockObjectId(projectId),
        userId: new MockObjectId(userId),
        driveFolderId: projectFolderId,
        folderName: 'My Project',
      }
      // First read (before the lock) is stale; the read after locking sees the finished sync.
      db.googleDriveProjectStates.find
        .mockReturnValueOnce({ toArray: vi.fn().mockResolvedValue([{ ...base, fileMap: {} }]) })
        .mockReturnValue({ toArray: vi.fn().mockResolvedValue([{ ...base, fileMap: { 'main.tex': freshMain } }]) })
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [], files: [], folders: [] })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('content', 'utf8'))
      EditorController.promises.upsertDocWithPath.mockResolvedValue({ doc: { rev: 1 } })

      await GoogleDriveSyncManager.pollUserChanges(userId)

      const fileMapWrites = db.googleDriveProjectStates.updateOne.mock.calls
        .map(([, update]) => update.$set?.fileMap)
        .filter(Boolean)
      expect(fileMapWrites.length).toBeGreaterThan(0)
      for (const written of fileMapWrites) {
        expect(written['main.tex']).toEqual(freshMain)
      }
    })

    it('returns skipped Drive files in the project status so the UI can show them', async function () {
      db.googleDriveProjectStates.findOne.mockResolvedValue({
        projectId: new MockObjectId(projectId), userId: new MockObjectId(userId), driveFolderId: projectFolderId,
        skippedFiles: [{ path: 'big.bin', driveFileId: 'd1', reason: 'not_syncable' }],
      })
      ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: new MockObjectId(userId) })
      hasGoogleDriveAccess.mockResolvedValue(true)
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: true })
      const status = await GoogleDriveSyncManager.getProjectStatus(projectId, userId)
      expect(status.skippedFiles).toEqual([{ path: 'big.bin', driveFileId: 'd1', reason: 'not_syncable' }])
    })

    describe('deletion safety', function () {
      function primeSync({ fileMap, files = [], docs = [], folderId = projectFolderId, stateExtra = {}, folderResolved = folderId }) {
        db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({ value: { projectId: new MockObjectId(projectId) } })
        db.googleDriveProjectStates.updateOne.mockResolvedValue({ modifiedCount: 1 })
        ProjectGetter.promises.getProject.mockResolvedValue({ _id: new MockObjectId(projectId), name: 'My Project', owner_ref: new MockObjectId(userId) })
        GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
        GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(folderResolved)
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId),
          userId: new MockObjectId(userId),
          driveFolderId: folderId,
          fileMap,
          ...stateExtra,
        })
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
          docs: docs.map(d => ({ path: d.path, doc: { _id: new MockObjectId(d.id), name: d.path.slice(1) } })),
          files: [],
          folders: [],
        })
        DocstoreManager.promises.getAllDocs.mockResolvedValue(docs.map(d => ({ _id: d.id, lines: d.lines, rev: d.rev })))
        DocstoreManager.promises.getDoc.mockResolvedValue({ lines: docs[0]?.lines || [], rev: docs[0]?.rev || 0 })
        GoogleDriveClient.listFiles.mockResolvedValue({ files, nextPageToken: null })
        GoogleDriveClient.uploadFile.mockResolvedValue({ id: 'new-id', md5Checksum: 'm', modifiedTime: '2026-09-22T10:00:00Z' })
      }
      const notFound = () => Object.assign(new Error('not found'), { status: 404 })
      const oldMapping = { 'main.tex': { driveFileId: 'drive-main', rev: 2, md5Checksum: 'chk1', entityId: docId, entityType: 'doc' } }
      const mainDoc = { path: '/main.tex', id: docId, lines: ['Overleaf content'], rev: 2 }

      it('does not delete the project copy when the metadata check fails (no proof either way)', async function () {
        primeSync({ fileMap: oldMapping, docs: [mainDoc] })
        GoogleDriveClient.getFileMetadata.mockRejectedValue(new Error('Drive unavailable'))
        await GoogleDriveSyncManager.syncProject(projectId, userId)
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
        expect(GoogleDriveClient.uploadFile).not.toHaveBeenCalled()
      })

      it('deletes the project copy only on positive proof: the Drive file is gone (404) and the project folder is still readable', async function () {
        primeSync({ fileMap: oldMapping, docs: [mainDoc] })
        GoogleDriveClient.getFileMetadata.mockImplementation(async (_userId, fileId) => {
          if (fileId === projectFolderId) return { id: fileId, trashed: false }
          throw notFound()
        })
        await GoogleDriveSyncManager.syncProject(projectId, userId)
        expect(EditorController.promises.deleteEntityWithPath).toHaveBeenCalledWith(projectId, '/main.tex', 'google-drive', expect.anything(), expect.objectContaining({ id: String(docId), hash: expect.stringMatching(/^doc:[a-f0-9]{40}$/) }))
      })

      it('keeps the project copy on a 404 when the project folder is unreadable too (lost access, no proof)', async function () {
        primeSync({ fileMap: oldMapping, docs: [mainDoc] })
        GoogleDriveClient.getFileMetadata.mockRejectedValue(notFound())
        await GoogleDriveSyncManager.syncProject(projectId, userId)
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
      })

      it('deletes the project copy when the Drive file is trashed (proof)', async function () {
        primeSync({ fileMap: oldMapping, docs: [mainDoc] })
        GoogleDriveClient.getFileMetadata.mockResolvedValue({ id: 'drive-main', trashed: true })
        await GoogleDriveSyncManager.syncProject(projectId, userId)
        expect(EditorController.promises.deleteEntityWithPath).toHaveBeenCalledWith(projectId, '/main.tex', 'google-drive', expect.anything(), expect.objectContaining({ id: String(docId), hash: expect.stringMatching(/^doc:[a-f0-9]{40}$/) }))
      })

      it('keeps a file that still exists in the project folder but is not syncable (oversized or Google-native), and records a warning', async function () {
        primeSync({ fileMap: oldMapping, docs: [mainDoc] })
        GoogleDriveClient.getFileMetadata.mockResolvedValue({ id: 'drive-main', trashed: false, parents: [projectFolderId] })
        await GoogleDriveSyncManager.syncProject(projectId, userId)
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
        expect(GoogleDriveClient.uploadFile).not.toHaveBeenCalled()
        expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, u]) => u.$push?.skippedFiles?.$each?.[0]?.reason === 'not_syncable')).toBe(true)
      })

      it('unmaps and keeps the project copy when the Drive file was moved outside the project folder', async function () {
        primeSync({ fileMap: oldMapping, docs: [mainDoc] })
        GoogleDriveClient.getFileMetadata.mockResolvedValue({ id: 'drive-main', trashed: false, parents: ['elsewhere-folder'] })
        await GoogleDriveSyncManager.syncProject(projectId, userId)
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
        const written = db.googleDriveProjectStates.updateOne.mock.calls.map(([, u]) => u.$set?.fileMap).filter(Boolean).at(-1)
        expect(written['main.tex']).toBeUndefined()
      })

      it('moves the project copy when the same Drive file now has another name (history survives)', async function () {
        primeSync({
          fileMap: { 'old.tex': { driveFileId: 'drive-x', rev: 2, md5Checksum: 'chk1', entityId: docId, entityType: 'doc' } },
          docs: [{ path: '/old.tex', id: docId, lines: ['Overleaf content'], rev: 2 }],
          files: [{ id: 'drive-x', name: 'renamed.tex', mimeType: 'text/plain', md5Checksum: 'chk1', relativePath: 'renamed.tex', isFolder: false }],
        })
        GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('Overleaf content'))
        await GoogleDriveSyncManager.syncProject(projectId, userId)
        expect(EditorController.promises.renameEntity).toHaveBeenCalledWith(projectId, expect.anything(), 'doc', 'renamed.tex', expect.anything(), 'google-drive')
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
        expect(GoogleDriveClient.deleteFile).not.toHaveBeenCalled()
      })

      it('treats a recreated or replaced project folder as no base: pushes the full project and deletes nothing', async function () {
        primeSync({
          fileMap: oldMapping,
          docs: [mainDoc],
          folderId: 'old-folder',
          folderResolved: 'new-empty-folder',
          files: [],
        })
        await GoogleDriveSyncManager.syncProject(projectId, userId)
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
        expect(GoogleDriveClient.deleteFile).not.toHaveBeenCalled()
        // Created fresh: the old Drive id is never sent.
        expect(GoogleDriveClient.uploadFile).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'main.tex', expect.any(Buffer), 'text/plain', null)
      })

      it('does not delete a gone Drive file whose project copy has unsynced edits; it recreates it', async function () {
        primeSync({ fileMap: oldMapping, docs: [mainDoc], stateExtra: { pendingChanges: { ['main%2Etex']: { queuedAt: new Date() } } } })
        GoogleDriveClient.getFileMetadata.mockRejectedValue(notFound())
        await GoogleDriveSyncManager.syncProject(projectId, userId)
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
        // The path was deferred, so its pending edit stays queued
        expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, u]) => u.$set?.pendingChanges)).toBe(false)
      })

      it('handleOutboundDelete keeps the Drive file when the project entity still exists', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId), userId: new MockObjectId(userId), driveFolderId: projectFolderId,
          fileMap: { 'old.tex': { driveFileId: 'old-drive-id-999', md5Checksum: 'chk' } },
        })
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [{ path: '/old.tex', doc: { _id: docId } }], files: [] })
        await GoogleDriveSyncManager.handleOutboundDelete(projectId, 'old.tex')
        expect(GoogleDriveClient.deleteFile).not.toHaveBeenCalled()
      })

      it('handleOutboundDelete keeps the Drive file when it changed in Drive since the last sync', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId), userId: new MockObjectId(userId), driveFolderId: projectFolderId,
          fileMap: { 'old.tex': { driveFileId: 'old-drive-id-999', md5Checksum: 'chk' } },
        })
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [], files: [] })
        GoogleDriveClient.getFileMetadata.mockResolvedValue({ id: 'old-drive-id-999', trashed: false, md5Checksum: 'chk-edited' })
        const res = await GoogleDriveSyncManager.handleOutboundDelete(projectId, 'old.tex')
        expect(res).toEqual({ skipped: 'drive-changed' })
        expect(GoogleDriveClient.deleteFile).not.toHaveBeenCalled()
      })
    })

    describe('poll removal handling', function () {
      function primePoll({ mapping, removedFileId = 'drive-gone-1', metaResult, docLines, pending, rev = mapping.rev }) {
        db.googleDriveUserCredentials.findOne.mockResolvedValue({ user_id: new MockObjectId(userId), rootFolderId, startPageToken: 'token-980' })
        GoogleDriveClient.getChanges.mockResolvedValue({
          changes: [{ fileId: removedFileId, removed: true, file: { id: removedFileId, name: 'main.tex', mimeType: 'text/plain', parents: [projectFolderId], trashed: false } }],
          nextPageToken: null,
          newStartPageToken: 'token-981',
        })
        db.googleDriveProjectStates.find.mockReturnValue({
          toArray: vi.fn().mockResolvedValue([{
            projectId: new MockObjectId(projectId), userId: new MockObjectId(userId), driveFolderId: projectFolderId, folderName: 'My Project',
            fileMap: { 'main.tex': mapping }, ...(pending ? { pendingChanges: pending } : {}),
          }]),
        })
        db.googleDriveProjectStates.findOne.mockResolvedValue({ projectId: new MockObjectId(projectId), userId: new MockObjectId(userId), driveFolderId: projectFolderId, fileMap: { 'main.tex': mapping } })
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [{ path: '/main.tex', doc: { _id: new MockObjectId(docId), name: 'main.tex' } }], files: [], folders: [] })
        DocstoreManager.promises.getAllDocs.mockResolvedValue([{ _id: docId, lines: docLines, rev }])
        DocstoreManager.promises.getDoc.mockResolvedValue({ lines: docLines, rev })
        if (metaResult instanceof Error) GoogleDriveClient.getFileMetadata.mockRejectedValue(metaResult)
        else GoogleDriveClient.getFileMetadata.mockResolvedValue(metaResult)
        GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from(docLines.join('\n')))
        GoogleDriveClient.uploadFile.mockResolvedValue({ id: 'drive-recreated', md5Checksum: 'm', modifiedTime: '2026-09-22T10:00:00Z' })
      }
      const mapping = { driveFileId: 'drive-gone-1', rev: 2, md5Checksum: 'chk1', entityId: docId, entityType: 'doc' }

      it('does not delete a removed file whose project copy changed since the last sync; recreates it in Drive', async function () {
        primePoll({ mapping, metaResult: Object.assign(new Error('nf'), { status: 404 }), docLines: ['edited in Overleaf'], rev: 3 })
        GoogleDriveClient.getFileMetadata.mockImplementation(async (_userId, fileId) => {
          if (fileId === projectFolderId) return { id: fileId, trashed: false }
          throw Object.assign(new Error('nf'), { status: 404 })
        })
        await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
        expect(GoogleDriveClient.uploadFile).toHaveBeenCalledWith(expect.anything(), projectFolderId, 'main.tex', expect.any(Buffer), 'text/plain', null)
      })

      it('deletes a removed file only on proof (404) when the project copy is unchanged and the folder is readable', async function () {
        primePoll({ mapping, metaResult: Object.assign(new Error('nf'), { status: 404 }), docLines: ['Overleaf content'] })
        GoogleDriveClient.getFileMetadata.mockImplementation(async (_userId, fileId) => {
          if (fileId === projectFolderId) return { id: fileId, trashed: false }
          throw Object.assign(new Error('nf'), { status: 404 })
        })
        // The project copy is unchanged only when its rev matches the mapping.
        DocstoreManager.promises.getAllDocs.mockResolvedValue([{ _id: docId, lines: ['Overleaf content'], rev: 2 }])
        await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(EditorController.promises.deleteEntityWithPath).toHaveBeenCalledWith(expect.anything(), '/main.tex', 'google-drive', expect.anything(), expect.objectContaining({ id: String(docId), hash: expect.stringMatching(/^doc:[a-f0-9]{40}$/) }))
      })

      it('keeps the project copy on a 404 when the project folder is unreadable too (no proof)', async function () {
        primePoll({ mapping, metaResult: Object.assign(new Error('nf'), { status: 404 }), docLines: ['Overleaf content'] })
        DocstoreManager.promises.getAllDocs.mockResolvedValue([{ _id: docId, lines: ['Overleaf content'], rev: 2 }])
        await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
        expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, u]) => u.$set?.unlinked === true)).toBe(false)
      })

      it('deletes a removed file whose Drive copy is trashed (proof)', async function () {
        primePoll({ mapping, metaResult: { id: 'drive-gone-1', trashed: true }, docLines: ['Overleaf content'] })
        DocstoreManager.promises.getAllDocs.mockResolvedValue([{ _id: docId, lines: ['Overleaf content'], rev: 2 }])
        await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(EditorController.promises.deleteEntityWithPath).toHaveBeenCalledWith(expect.anything(), '/main.tex', 'google-drive', expect.anything(), expect.objectContaining({ id: String(docId), hash: expect.stringMatching(/^doc:[a-f0-9]{40}$/) }))
      })

      it('unlinks instead of deleting when the feed reports removed but the file still exists (lost access)', async function () {
        primePoll({ mapping, metaResult: { id: 'drive-gone-1', trashed: false, parents: [projectFolderId] }, docLines: ['Overleaf content'] })
        await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
        expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, u]) => u.$set?.unlinked === true)).toBe(true)
      })

      it('keeps the project copy when the metadata check fails', async function () {
        primePoll({ mapping, metaResult: new Error('Drive unavailable'), docLines: ['Overleaf content'] })
        await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(EditorController.promises.deleteEntityWithPath).not.toHaveBeenCalled()
      })
    })

    describe('poll content check before conflict copies', function () {
      it('maps an unmapped file whose Drive contents already match, without a conflict copy', async function () {
        db.googleDriveUserCredentials.findOne.mockResolvedValue({ user_id: new MockObjectId(userId), rootFolderId, startPageToken: 'token-990' })
        GoogleDriveClient.getChanges.mockResolvedValue({
          changes: [{ fileId: 'drive-same', removed: false, file: { id: 'drive-same', name: 'main.tex', mimeType: 'text/plain', parents: [projectFolderId], trashed: false, md5Checksum: 'chk-same' } }],
          nextPageToken: null, newStartPageToken: 'token-991',
        })
        db.googleDriveProjectStates.find.mockReturnValue({
          toArray: vi.fn().mockResolvedValue([{ projectId: new MockObjectId(projectId), userId: new MockObjectId(userId), driveFolderId: projectFolderId, folderName: 'My Project', fileMap: {} }]),
        })
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [{ path: '/main.tex', doc: { _id: new MockObjectId(docId), name: 'main.tex' } }], files: [], folders: [] })
        DocstoreManager.promises.getAllDocs.mockResolvedValue([{ _id: docId, lines: ['same text'], rev: 4 }])
        GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('same text', 'utf8'))

        await GoogleDriveSyncManager.pollUserChanges(userId)

        expect(EditorController.promises.upsertDocWithPath).not.toHaveBeenCalled()
        const saved = db.googleDriveProjectStates.updateOne.mock.calls.map(([, u]) => u.$set?.fileMap).filter(Boolean).at(-1)
        expect(saved['main.tex']).toEqual(expect.objectContaining({ driveFileId: 'drive-same', entityType: 'doc', rev: 4 }))
      })
    })

    describe('skip notices are cleared once resolved', function () {
      it('clears a skipped-file notice when the poll syncs that file', async function () {
        db.googleDriveUserCredentials.findOne.mockResolvedValue({ user_id: new MockObjectId(userId), rootFolderId, startPageToken: 'token-skip-1' })
        GoogleDriveClient.getChanges.mockResolvedValue({
          changes: [{ fileId: 'drive-same', removed: false, file: { id: 'drive-same', name: 'main.tex', mimeType: 'text/plain', parents: [projectFolderId], trashed: false, md5Checksum: 'chk-same' } }],
          nextPageToken: null, newStartPageToken: 'token-skip-2',
        })
        db.googleDriveProjectStates.find.mockReturnValue({
          toArray: vi.fn().mockResolvedValue([{ projectId: new MockObjectId(projectId), userId: new MockObjectId(userId), driveFolderId: projectFolderId, folderName: 'My Project', fileMap: {} }]),
        })
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [{ path: '/main.tex', doc: { _id: new MockObjectId(docId), name: 'main.tex' } }], files: [], folders: [] })
        DocstoreManager.promises.getAllDocs.mockResolvedValue([{ _id: docId, lines: ['same text'], rev: 4 }])
        GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('same text', 'utf8'))

        await GoogleDriveSyncManager.pollUserChanges(userId)

        expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, u]) => u.$pull?.skippedFiles?.path === 'main.tex')).toBe(true)
      })

      it('clears a skipped-folder notice when the folder is trashed in Drive', async function () {
        db.googleDriveUserCredentials.findOne.mockResolvedValue({ user_id: new MockObjectId(userId), rootFolderId, startPageToken: 'token-skip-3' })
        GoogleDriveClient.getChanges.mockResolvedValue({
          changes: [{ fileId: 'folder-old', removed: true, file: { id: 'folder-old', name: 'Old', mimeType: 'application/vnd.google-apps.folder', parents: [rootFolderId], trashed: true } }],
          nextPageToken: null, newStartPageToken: 'token-skip-4',
        })
        db.googleDriveProjectStates.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) })

        await GoogleDriveSyncManager.pollUserChanges(userId)

        expect(db.googleDriveUserCredentials.updateOne.mock.calls.some(([, u]) => u.$pull?.skippedFolders?.driveFolderId === 'folder-old')).toBe(true)
      })
    })

    describe('rename and move by stable Drive file ID', function () {
      it('calls renameEntity with entity ID and new name without deleting when filename changed in same folder', async function () {
        const stableFileId = 'stable-drive-doc-1'
        db.googleDriveUserCredentials.findOne.mockResolvedValue({
          user_id: new MockObjectId(userId),
          rootFolderId,
          startPageToken: 'token-700',
        })

        GoogleDriveClient.getChanges.mockResolvedValue({
          changes: [
            {
              fileId: stableFileId,
              removed: false,
              file: {
                id: stableFileId,
                name: 'renamed_main.tex',
                mimeType: 'text/plain',
                parents: [projectFolderId],
                trashed: false,
                md5Checksum: 'chk1',
              },
            },
          ],
          nextPageToken: null,
          newStartPageToken: 'token-701',
        })

        const cursorMock = {
          toArray: vi.fn().mockResolvedValue([
            {
              projectId: new MockObjectId(projectId),
              userId: new MockObjectId(userId),
              driveFolderId: projectFolderId,
              folderName: 'My Project',
              fileMap: {
                'main.tex': {
                  driveFileId: stableFileId,
                  entityId: new MockObjectId(docId),
                  entityType: 'doc',
                  rev: 2,
                  md5Checksum: 'chk1',
                },
              },
            },
          ]),
        }
        db.googleDriveProjectStates.find.mockReturnValue(cursorMock)
        EditorController.promises.renameEntity.mockResolvedValue(true)

        const res = await GoogleDriveSyncManager.pollUserChanges(userId)

        expect(res.success).toBe(true)
        expect(EditorController.promises.renameEntity).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'doc',
          'renamed_main.tex',
          userId,
          'google-drive'
        )
        expect(
          EditorController.promises.deleteEntityWithPath
        ).not.toHaveBeenCalled()

        const updateCall =
          db.googleDriveProjectStates.updateOne.mock.calls.find(
            call => call[1]?.$set?.fileMap !== undefined
          )
        expect(updateCall).toBeDefined()
        expect(updateCall[1].$set.fileMap['main.tex']).toBeUndefined()
        expect(updateCall[1].$set.fileMap['renamed_main.tex']).toEqual(
          expect.objectContaining({
            driveFileId: stableFileId,
            entityType: 'doc',
            md5Checksum: 'chk1',
          })
        )
      })

      it('calls moveEntity with new parent folder ID without deleting when parent folder changed', async function () {
        const stableFileId = 'stable-drive-doc-2'
        const oldSubfolderId = 'subfolder-old-777'
        const newSubfolderId = 'subfolder-new-888'

        db.googleDriveUserCredentials.findOne.mockResolvedValue({
          user_id: new MockObjectId(userId),
          rootFolderId,
          startPageToken: 'token-710',
        })

        GoogleDriveClient.getChanges.mockResolvedValue({
          changes: [
            {
              fileId: stableFileId,
              removed: false,
              file: {
                id: stableFileId,
                name: 'intro.tex',
                mimeType: 'text/plain',
                parents: [newSubfolderId],
                trashed: false,
                md5Checksum: 'chk2',
              },
            },
          ],
          nextPageToken: null,
          newStartPageToken: 'token-711',
        })

        const cursorMock = {
          toArray: vi.fn().mockResolvedValue([
            {
              projectId: new MockObjectId(projectId),
              userId: new MockObjectId(userId),
              driveFolderId: projectFolderId,
              folderName: 'My Project',
              folderMap: {
                [oldSubfolderId]: 'chapters',
                [newSubfolderId]: 'sections',
              },
              fileMap: {
                'chapters/intro.tex': {
                  driveFileId: stableFileId,
                  entityId: new MockObjectId(docId),
                  entityType: 'doc',
                  rev: 1,
                  md5Checksum: 'chk2',
                },
              },
            },
          ]),
        }
        db.googleDriveProjectStates.find.mockReturnValue(cursorMock)
        EditorController.promises.mkdirp.mockResolvedValue({
          lastFolder: { _id: 'new-folder-sections-id' },
          newFolders: [],
        })
        EditorController.promises.moveEntity.mockResolvedValue(true)

        const res = await GoogleDriveSyncManager.pollUserChanges(userId)

        expect(res.success).toBe(true)
        expect(EditorController.promises.moveEntity).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'new-folder-sections-id',
          'doc',
          userId,
          'google-drive'
        )
        expect(
          EditorController.promises.deleteEntityWithPath
        ).not.toHaveBeenCalled()

        const updateCall =
          db.googleDriveProjectStates.updateOne.mock.calls.find(
            call => call[1]?.$set?.fileMap !== undefined
          )
        expect(updateCall).toBeDefined()
        expect(updateCall[1].$set.fileMap['chapters/intro.tex']).toBeUndefined()
        expect(updateCall[1].$set.fileMap['sections/intro.tex']).toEqual(
          expect.objectContaining({
            driveFileId: stableFileId,
            entityType: 'doc',
            md5Checksum: 'chk2',
          })
        )
      })

      it('rekeys fileMap with driveFileId, entityId, and entityType intact when both folder and name change', async function () {
        const stableFileId = 'stable-drive-bin-3'
        const oldSubfolderId = 'subfolder-figs-111'
        const newSubfolderId = 'subfolder-assets-222'

        db.googleDriveUserCredentials.findOne.mockResolvedValue({
          user_id: new MockObjectId(userId),
          rootFolderId,
          startPageToken: 'token-720',
        })

        GoogleDriveClient.getChanges.mockResolvedValue({
          changes: [
            {
              fileId: stableFileId,
              removed: false,
              file: {
                id: stableFileId,
                name: 'new_diagram.png',
                mimeType: 'image/png',
                parents: [newSubfolderId],
                trashed: false,
                md5Checksum: 'binchk3',
              },
            },
          ],
          nextPageToken: null,
          newStartPageToken: 'token-721',
        })

        const cursorMock = {
          toArray: vi.fn().mockResolvedValue([
            {
              projectId: new MockObjectId(projectId),
              userId: new MockObjectId(userId),
              driveFolderId: projectFolderId,
              folderName: 'My Project',
              folderMap: {
                [oldSubfolderId]: 'figures',
                [newSubfolderId]: 'assets',
              },
              fileMap: {
                'figures/old_diagram.png': {
                  driveFileId: stableFileId,
                  entityId: new MockObjectId(fileId),
                  entityType: 'file',
                  overleafHash: 'hash-abc',
                  md5Checksum: 'binchk3',
                },
              },
            },
          ]),
        }
        db.googleDriveProjectStates.find.mockReturnValue(cursorMock)
        EditorController.promises.mkdirp.mockResolvedValue({
          lastFolder: { _id: 'new-folder-assets-id' },
          newFolders: [],
        })
        EditorController.promises.moveEntity.mockResolvedValue(true)
        EditorController.promises.renameEntity.mockResolvedValue(true)

        const res = await GoogleDriveSyncManager.pollUserChanges(userId)

        expect(res.success).toBe(true)
        expect(EditorController.promises.moveEntity).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'new-folder-assets-id',
          'file',
          userId,
          'google-drive'
        )
        expect(EditorController.promises.renameEntity).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'file',
          'new_diagram.png',
          userId,
          'google-drive'
        )
        expect(
          EditorController.promises.deleteEntityWithPath
        ).not.toHaveBeenCalled()

        const updateCall =
          db.googleDriveProjectStates.updateOne.mock.calls.find(
            call => call[1]?.$set?.fileMap !== undefined
          )
        expect(updateCall).toBeDefined()
        expect(
          updateCall[1].$set.fileMap['figures/old_diagram.png']
        ).toBeUndefined()
        expect(updateCall[1].$set.fileMap['assets/new_diagram.png']).toEqual(
          expect.objectContaining({
            driveFileId: stableFileId,
            entityType: 'file',
            md5Checksum: 'binchk3',
          })
        )
      })
    })

    it('flushes live editor state to Mongo once per project before reading entities/docs during poll', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-flush-1',
      })
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'file-flush-1',
            removed: false,
            file: {
              id: 'file-flush-1',
              name: 'main.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
              md5Checksum: 'chk-new',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-flush-2',
      })
      db.googleDriveProjectStates.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            fileMap: {},
          },
        ]),
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('line1\r\nline2\rline3', 'utf8')
      )
      EditorController.promises.upsertDocWithPath.mockResolvedValue({
        doc: { _id: docId, rev: 1 },
      })

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(
        DocumentUpdaterHandler.promises.flushProjectToMongo
      ).toHaveBeenCalledTimes(1)
      expect(
        DocumentUpdaterHandler.promises.flushProjectToMongo
      ).toHaveBeenCalledWith(new MockObjectId(projectId))
      const flushOrder =
        DocumentUpdaterHandler.promises.flushProjectToMongo.mock
          .invocationCallOrder[0]
      const getAllDocsOrder =
        DocstoreManager.promises.getAllDocs.mock.invocationCallOrder[0]
      expect(flushOrder).toBeLessThan(getAllDocsOrder)
      // Also verifies CRLF / CR normalization on inbound poll doc upsert
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        expect.anything(),
        '/main.tex',
        ['line1', 'line2', 'line3'],
        'google-drive',
        userId, 'new'
      )
    })

    it('normalizes CRLF line endings when creating a conflict copy during poll', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-crlf-1',
      })
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'file-doc-conflicting',
            removed: false,
            file: {
              id: 'file-doc-conflicting',
              name: 'main.tex',
              mimeType: 'text/plain',
              parents: [projectFolderId],
              trashed: false,
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-crlf-2',
      })
      db.googleDriveProjectStates.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: projectFolderId,
            folderName: 'My Project',
            fileMap: {
              'main.tex': {
                driveFileId: 'file-doc-conflicting',
                rev: 1,
              },
            },
          },
        ]),
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('Drive\r\nCRLF\rline', 'utf8')
      )
      DocstoreManager.promises.getAllDocs.mockResolvedValue([
        { _id: docId, lines: ['Local edit'], rev: 2 },
      ])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [{ path: '/main.tex', doc: { _id: new MockObjectId(docId), name: 'main.tex' } }],
        files: [],
      })
      EditorController.promises.upsertDocWithPath.mockResolvedValue(true)

      await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringMatching(/^\/main \(Google Drive Conflict .*\)\.tex$/),
        ['Drive', 'CRLF', 'line'],
        'google-drive',
        userId, 'new'
      )
    })

    it('applies eligible changes while retaining denied changes for replay when access is back', async function () {
      const deniedId = '60d5ecb8b392d40015b6d5f8'
      const eligibleId = projectId
      const states = [
        { projectId: new MockObjectId(deniedId), userId: new MockObjectId(userId), driveFolderId: 'denied-folder', fileMap: {} },
        { projectId: new MockObjectId(eligibleId), userId: new MockObjectId(userId), driveFolderId: 'eligible-folder', fileMap: {} },
      ]
      db.googleDriveProjectStates.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue(states) })
      db.googleDriveUserCredentials.findOne.mockResolvedValue({ rootFolderId, startPageToken: 'old-token' })
      ProjectGetter.promises.getProject.mockImplementation(async id => ({ owner_ref: String(id) === deniedId ? 'denied-owner' : userId }))
      hasGoogleDriveAccess.mockImplementation(async id => String(id) !== 'denied-owner')
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          { fileId: 'denied-file', file: { id: 'denied-file', name: 'denied.tex', mimeType: 'text/plain', parents: ['denied-folder'], md5Checksum: 'denied-hash' } },
          { fileId: 'eligible-file', file: { id: 'eligible-file', name: 'eligible.tex', mimeType: 'text/plain', parents: ['eligible-folder'], md5Checksum: 'eligible-hash' } },
        ],
        newStartPageToken: 'new-token',
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [], files: [] })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('content'))
      EditorController.promises.upsertDocWithPath.mockResolvedValue({ doc: { _id: docId, rev: 1 } })

      const first = await GoogleDriveSyncManager.pollUserChanges(userId)
      expect(first.success).toBe(true)
      expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, update]) => update.$set?.deferredPageToken === 'old-token')).toBe(true)
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledTimes(1)
      expect(EditorController.promises.upsertDocWithPath.mock.calls[0][1]).toBe('/eligible.tex')
      expect(db.googleDriveUserCredentials.updateOne.mock.calls.some(([, update]) => update.$set?.startPageToken === 'new-token')).toBe(true)

      states[0].deferredPageToken = 'old-token'
      db.googleDriveUserCredentials.findOne.mockResolvedValue({ rootFolderId, startPageToken: 'new-token' })
      GoogleDriveClient.getChanges.mockImplementation(async (id, token) => token === 'old-token' ? { changes: [
        { fileId: 'denied-file', file: { id: 'denied-file', name: 'denied.tex', mimeType: 'text/plain', parents: ['denied-folder'], md5Checksum: 'denied-hash' } },
      ], newStartPageToken: 'new-token' } : { changes: [], newStartPageToken: 'new-token' })
      hasGoogleDriveAccess.mockResolvedValue(true)
      ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: userId })
      EditorController.promises.upsertDocWithPath.mockClear()
      const second = await GoogleDriveSyncManager.pollUserChanges(userId)
      expect(second.success).toBe(true)
      expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, update]) => update.$set?.deferredPageToken === 'new-token')).toBe(true)
      expect(EditorController.promises.upsertDocWithPath.mock.calls.some(call => call[1] === '/denied.tex')).toBe(true)
      expect(db.googleDriveUserCredentials.updateOne.mock.calls.some(([, update]) => update.$set?.startPageToken === 'new-token')).toBe(true)
    })

    it('retains a project cursor when replay fails while advancing other projects', async function () {
      const states = [{ projectId: new MockObjectId(projectId), userId: new MockObjectId(userId), driveFolderId: projectFolderId, deferredPageToken: 'old-token', fileMap: {} }]
      db.googleDriveProjectStates.find.mockReturnValue({ toArray: vi.fn().mockResolvedValue(states) })
      db.googleDriveUserCredentials.findOne.mockResolvedValue({ rootFolderId, startPageToken: 'current-token' })
      GoogleDriveClient.getChanges.mockImplementation(async (id, token) => {
        if (token === 'old-token') throw new Error('Drive unavailable')
        return { changes: [], newStartPageToken: 'next-token' }
      })
      const result = await GoogleDriveSyncManager.pollUserChanges(userId)
      expect(result.replayFailures).toEqual([projectId])
      expect(db.googleDriveProjectStates.updateOne.mock.calls.some(([, update]) => update.$set?.deferredPageToken)).toBe(false)
      expect(db.googleDriveUserCredentials.updateOne.mock.calls.some(([, update]) => update.$set?.startPageToken === 'next-token')).toBe(true)
    })

    it('defers changes targeting a busy project while still applying changes to unlocked projects', async function () {
      const unlockedProjectId = '60d5ecb8b392d40015b6d5b2'
      const busyProjectId = '60d5ecb8b392d40015b6d5f8'
      const unlockedFolderId = 'folder-unlocked-1'
      const busyFolderId = 'folder-busy-2'

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: new MockObjectId(userId),
        rootFolderId,
        startPageToken: 'token-busy-1',
      })
      GoogleDriveClient.getChanges.mockResolvedValue({
        changes: [
          {
            fileId: 'file-in-busy',
            removed: false,
            file: {
              id: 'file-in-busy',
              name: 'busy.tex',
              mimeType: 'text/plain',
              parents: [busyFolderId],
              trashed: false,
              md5Checksum: 'chk-busy',
            },
          },
          {
            fileId: 'file-in-unlocked',
            removed: false,
            file: {
              id: 'file-in-unlocked',
              name: 'unlocked.tex',
              mimeType: 'text/plain',
              parents: [unlockedFolderId],
              trashed: false,
              md5Checksum: 'chk-unlocked',
            },
          },
        ],
        nextPageToken: null,
        newStartPageToken: 'token-busy-2',
      })
      db.googleDriveProjectStates.find.mockImplementation(query => ({
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(busyProjectId),
            userId: new MockObjectId(userId),
            driveFolderId: busyFolderId,
            folderName: 'Busy Project',
            fileMap: {},
          },
          {
            projectId: new MockObjectId(unlockedProjectId),
            userId: new MockObjectId(userId),
            driveFolderId: unlockedFolderId,
            folderName: 'Unlocked Project',
            fileMap: {},
          },
        ].filter(st => !query.lockToken || String(st.projectId) !== busyProjectId)),
      }))
      // Busy project fails lock acquisition; unlocked project succeeds.
      db.googleDriveProjectStates.findOneAndUpdate.mockImplementation(query => {
        if (String(query.projectId) === busyProjectId) {
          return Promise.resolve(null)
        }
        return Promise.resolve({ value: { projectId: query.projectId } })
      })
      db.googleDriveProjectStates.findOne.mockImplementation(query => {
        if (String(query.projectId) === busyProjectId) {
          return Promise.resolve({
            projectId: new MockObjectId(busyProjectId),
            isSyncing: true,
            lockExpiresAt: new Date(Date.now() + 50000),
          })
        }
        return Promise.resolve(null)
      })

      DocstoreManager.promises.getAllDocs.mockResolvedValue([])
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      GoogleDriveClient.downloadFileBuffer.mockResolvedValue(
        Buffer.from('unlocked content', 'utf8')
      )
      EditorController.promises.upsertDocWithPath.mockResolvedValue({
        doc: { _id: docId, rev: 1 },
      })

      const res = await GoogleDriveSyncManager.pollUserChanges(userId)

      expect(res.success).toBe(true)
      expect(res.deferredChanges).toBe(true)
      // Unlocked project was synced
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledTimes(1)
      expect(EditorController.promises.upsertDocWithPath).toHaveBeenCalledWith(
        new MockObjectId(unlockedProjectId),
        '/unlocked.tex',
        ['unlocked content'],
        'google-drive',
        userId, 'new'
      )
      // Page token was NOT advanced because busy project's change was deferred
      expect(db.googleDriveUserCredentials.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({ startPageToken: 'token-busy-2' }),
        })
      )
    })

    describe('database reads', function () {
      const otherId = '60d5ecb8b392d40015b6d5f8'
      let states, owned, lockedElsewhere
      const change = (id, parent) => ({
        fileId: id, removed: false,
        file: { id, name: `${id}.tex`, mimeType: 'text/plain', parents: [parent], trashed: false, md5Checksum: 'new' },
      })
      beforeEach(function () {
        owned = [projectId, otherId]
        lockedElsewhere = []
        states = [[projectId, 'folder-1'], [otherId, 'folder-2']].map(([id, driveFolderId]) => ({
          projectId: new MockObjectId(id), userId: new MockObjectId(userId), driveFolderId,
          folderName: id, fileMap: {}, folderMap: {},
        }))
        db.googleDriveUserCredentials.findOne.mockResolvedValue({ user_id: new MockObjectId(userId), rootFolderId, startPageToken: 'token-1' })
        db.projects.find.mockImplementation(query => ({
          toArray: async () => query._id.$in.filter(id => owned.includes(String(id))).map(_id => ({ _id })),
        }))
        // Applies the filter and an inclusion projection as Mongo does.
        db.googleDriveProjectStates.find.mockImplementation((query, options) => ({
          toArray: async () => states
            .filter(st => !query.lockToken || !lockedElsewhere.includes(String(st.projectId)))
            .map(st => options?.projection
              ? Object.fromEntries(Object.entries(st).filter(([key]) => options.projection[key]))
              : { ...st }),
        }))
        db.googleDriveProjectStates.updateMany.mockResolvedValue({ matchedCount: 2 })
        db.googleDriveProjectStates.findOneAndUpdate.mockImplementation(async query =>
          lockedElsewhere.includes(String(query.projectId)) ? null : { projectId: query.projectId })
        db.googleDriveProjectStates.findOne.mockResolvedValue({ projectId, isSyncing: true })
        GoogleDriveClient.getChanges.mockResolvedValue({ changes: [change('a', 'folder-1'), change('b', 'folder-2')], newStartPageToken: 'token-2' })
        GoogleDriveClient.downloadFileBuffer.mockResolvedValue(Buffer.from('text'))
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({ docs: [], files: [], folders: [] })
        DocstoreManager.promises.getAllDocs.mockResolvedValue([])
        EditorController.promises.upsertDocWithPath.mockResolvedValue({ doc: { _id: docId, rev: 1 } })
      })
      const written = () => EditorController.promises.upsertDocWithPath.mock.calls.map(call => call[1])
      const savedToken = () => db.googleDriveUserCredentials.updateOne.mock.calls.map(([, u]) => u.$set?.startPageToken).find(Boolean)

      it('checks owned projects together and locks them with one write', async function () {
        await GoogleDriveSyncManager.pollUserChanges(userId)

        expect(written()).toEqual(['/a.tex', '/b.tex'])
        expect(savedToken()).toBe('token-2')
        expect(db.projects.find).toHaveBeenCalledTimes(3)
        expect(ProjectGetter.promises.getProject).not.toHaveBeenCalled()
        expect(AuthorizationManager.promises.canUserWriteProjectContent).not.toHaveBeenCalled()
        expect(db.googleDriveProjectStates.findOneAndUpdate).not.toHaveBeenCalled()
        const [[, take], [releaseFilter]] = db.googleDriveProjectStates.updateMany.mock.calls
        expect(db.googleDriveProjectStates.updateMany).toHaveBeenCalledTimes(2)
        expect(new Set(releaseFilter.lockToken.$in)).toEqual(new Set([take.$set.lockToken]))
      })

      it('still checks a project the user does not own, and one that no longer exists', async function () {
        owned = [projectId]
        AuthorizationManager.promises.canUserWriteProjectContent.mockResolvedValue(false)
        await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(written()).toEqual(['/a.tex'])

        EditorController.promises.upsertDocWithPath.mockClear()
        ProjectGetter.promises.getProject.mockResolvedValue(null)
        AuthorizationManager.promises.canUserWriteProjectContent.mockResolvedValue(true)
        await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(written()).toEqual(['/a.tex'])
      })

      it('does not advance the cursor when ownership ends during the poll without access', async function () {
        EditorController.promises.upsertDocWithPath.mockImplementation(async () => {
          owned = [projectId]
          ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: 'blocked-owner' })
          hasGoogleDriveAccess.mockImplementation(async id => String(id) !== 'blocked-owner')
          return { doc: { _id: docId, rev: 1 } }
        })
        const result = await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(result.deferredChanges).toBe(true)
        expect(savedToken()).toBeUndefined()
      })

      it('applies nothing to known files and folders of a blocked project', async function () {
        owned = [projectId]
        ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: 'blocked-owner' })
        hasGoogleDriveAccess.mockImplementation(async id => String(id) !== 'blocked-owner')
        states[1].fileMap = { 'moved.tex': { driveFileId: 'moved' } }
        states[1].folderMap = { 'folder-2-sub': 'sub' }
        GoogleDriveClient.getChanges.mockResolvedValue({
          changes: [change('moved', 'folder-1'), change('nested', 'folder-2-sub'), change('top', 'folder-2'), change('a', 'folder-1')],
          newStartPageToken: 'token-2',
        })
        await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(written()).toEqual(['/a.tex'])
      })

      it('defers the changes of a project locked elsewhere', async function () {
        lockedElsewhere = [otherId]
        db.googleDriveProjectStates.updateMany.mockResolvedValue({ matchedCount: 1 })
        const result = await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(written()).toEqual(['/a.tex'])
        expect(result.deferredChanges).toBe(true)
        expect(savedToken()).toBeUndefined()
        expect(db.googleDriveProjectStates.updateMany.mock.calls.at(-1)[0].projectId.$in.map(String)).toEqual([projectId])
      })

      it('defers the changes of a project unlinked while the locks were taken', async function () {
        db.googleDriveProjectStates.updateMany.mockImplementationOnce(async () => ({ matchedCount: 2 }))
        const find = db.googleDriveProjectStates.find.getMockImplementation()
        db.googleDriveProjectStates.find.mockImplementation((query, options) => {
          if (!options) states = [states[0]]
          return find(query, options)
        })
        const result = await GoogleDriveSyncManager.pollUserChanges(userId)
        expect(written()).toEqual(['/a.tex'])
        expect(result.deferredChanges).toBe(true)
      })
    })
  })

  describe('reconcileExistingDriveProjects', function () {
    beforeEach(function () {
      GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
      db.googleDriveProjectStates.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([]),
      })
    })

    it('reports zero scanned/created when the root folder has no subfolders', async function () {
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [],
        nextPageToken: null,
      })

      const result =
        await GoogleDriveSyncManager.reconcileExistingDriveProjects(userId)

      expect(result).toEqual({
        scannedCount: 0,
        createdCount: 0,
        createdProjects: [],
        syncedCount: 0,
        syncedProjects: [],
      })
      expect(
        ProjectCreationHandler.promises.createBlankProject
      ).not.toHaveBeenCalled()
    })

    it('creates a project for each subfolder with no matching sync state', async function () {
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [
          { id: 'folder-a', name: 'Paper A', trashed: false },
          { id: 'folder-b', name: 'Paper B', trashed: false },
        ],
        nextPageToken: null,
      })
      ProjectCreationHandler.promises.createBlankProject
        .mockResolvedValueOnce({
          _id: new MockObjectId('folder-a-project'),
          name: 'Paper A',
        })
        .mockResolvedValueOnce({
          _id: new MockObjectId('folder-b-project'),
          name: 'Paper B',
        })
      db.googleDriveProjectStates.insertOne.mockResolvedValue({
        insertedId: 'x',
      })
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'Paper A',
        owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue('folder-a')
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])

      const result =
        await GoogleDriveSyncManager.reconcileExistingDriveProjects(userId)

      expect(result.scannedCount).toBe(2)
      expect(result.createdCount).toBe(2)
      expect(result.createdProjects).toEqual([
        { projectId: expect.anything(), name: 'Paper A' },
        { projectId: expect.anything(), name: 'Paper B' },
      ])
      expect(
        ProjectCreationHandler.promises.createBlankProject
      ).toHaveBeenCalledWith(userId, 'Paper A')
      expect(
        ProjectCreationHandler.promises.createBlankProject
      ).toHaveBeenCalledWith(userId, 'Paper B')
    })

    it('skips a subfolder that already has a matching googleDriveProjectStates doc', async function () {
      db.googleDriveProjectStates.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          {
            projectId: new MockObjectId(projectId),
            userId: new MockObjectId(userId),
            driveFolderId: 'folder-a',
            folderName: 'Paper A',
          },
        ]),
      })
      GoogleDriveClient.listFiles.mockResolvedValue({
        files: [{ id: 'folder-a', name: 'Paper A', trashed: false }],
        nextPageToken: null,
      })

      const result =
        await GoogleDriveSyncManager.reconcileExistingDriveProjects(userId)

      expect(result).toEqual({
        scannedCount: 1,
        createdCount: 0,
        createdProjects: [],
        syncedCount: 0,
        syncedProjects: [],
      })
      expect(
        ProjectCreationHandler.promises.createBlankProject
      ).not.toHaveBeenCalled()
    })

    it('follows pagination to scan every page of subfolders', async function () {
      // reconcileExistingDriveProjects's own root-folder scan is paginated
      // here; syncProject (run internally for each newly created project)
      // also calls listFiles to pull the new project's contents, against a
      // different folder id, so branch on the query rather than call order.
      GoogleDriveClient.listFiles.mockImplementation(
        async (_userId, query, _fields, pageToken) => {
          if (query.includes(rootFolderId)) {
            if (!pageToken) {
              return {
                files: [{ id: 'folder-a', name: 'Paper A', trashed: false }],
                nextPageToken: 'page-2',
              }
            }
            return {
              files: [{ id: 'folder-b', name: 'Paper B', trashed: false }],
              nextPageToken: null,
            }
          }
          return { files: [], nextPageToken: null }
        }
      )
      ProjectCreationHandler.promises.createBlankProject
        .mockResolvedValueOnce({
          _id: new MockObjectId('folder-a-project'),
          name: 'Paper A',
        })
        .mockResolvedValueOnce({
          _id: new MockObjectId('folder-b-project'),
          name: 'Paper B',
        })
      db.googleDriveProjectStates.insertOne.mockResolvedValue({
        insertedId: 'x',
      })
      db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
        value: { projectId: new MockObjectId(projectId) },
      })
      ProjectGetter.promises.getProject.mockResolvedValue({
        _id: new MockObjectId(projectId),
        name: 'Paper A',
        owner_ref: new MockObjectId(userId),
      })
      GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue('folder-a')
      ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
        docs: [],
        files: [],
      })
      DocstoreManager.promises.getAllDocs.mockResolvedValue([])

      const result =
        await GoogleDriveSyncManager.reconcileExistingDriveProjects(userId)

      expect(result.scannedCount).toBe(2)
      expect(result.createdCount).toBe(2)
      const rootScanCalls = GoogleDriveClient.listFiles.mock.calls.filter(
        call => call[1].includes(rootFolderId)
      )
      expect(rootScanCalls).toHaveLength(2)
      expect(rootScanCalls[1][3]).toBe('page-2')
    })
  })

  describe('duplicate project name collision handling', function () {
    const rootFolderId = 'gdrive-root-folder-id-111'
    const otherProjectId = '60d5ecb8b392d40015b6d5f9'

    describe('outbound folder name resolution (getOrCreateProjectFolder)', function () {
      it('reuses existing driveFolderId when already valid in Google Drive', async function () {
        db.googleDriveProjectStates.findOne.mockResolvedValue({
          projectId: new MockObjectId(projectId),
          userId: new MockObjectId(userId),
          driveFolderId: 'existing-valid-folder-id',
          folderName: 'My Project',
        })

        GoogleDriveClient.getFileMetadata.mockResolvedValue({
          id: 'existing-valid-folder-id',
          name: 'My Project',
          parents: [rootFolderId],
          trashed: false,
        })

        const folderId = await GoogleDriveSyncManager.getOrCreateProjectFolder(
          userId,
          rootFolderId,
          'My Project',
          projectId
        )

        expect(folderId).toBe('existing-valid-folder-id')
        expect(GoogleDriveClient.getFileMetadata).toHaveBeenCalledWith(
          userId,
          'existing-valid-folder-id',
          'id,name,parents,trashed'
        )
        expect(GoogleDriveClient.listFiles).not.toHaveBeenCalled()
      })

      it('reuses existing folder in Drive when name matches and is not bound to another project', async function () {
        db.googleDriveProjectStates.findOne
          .mockResolvedValueOnce(null) // no existing state for this project
          .mockResolvedValueOnce(null) // findOne for boundToOther -> not bound

        GoogleDriveClient.listFiles.mockResolvedValue({
          files: [
            {
              id: 'unbound-folder-id',
              name: 'My Project',
              mimeType: 'application/vnd.google-apps.folder',
              trashed: false,
            },
          ],
        })

        const folderId = await GoogleDriveSyncManager.getOrCreateProjectFolder(
          userId,
          rootFolderId,
          'My Project',
          projectId
        )

        expect(folderId).toBe('unbound-folder-id')
        expect(db.googleDriveProjectStates.findOne).toHaveBeenCalledWith({
          userId: expect.anything(),
          driveFolderId: 'unbound-folder-id',
          projectId: { $ne: expect.anything() },
        })
      })

      it('appends " 1" on collision when existing folder is bound to another project', async function () {
        db.googleDriveProjectStates.findOne
          .mockResolvedValueOnce(null) // no state for this project
          .mockResolvedValueOnce({
            projectId: new MockObjectId(otherProjectId),
            driveFolderId: 'bound-folder-id',
          }) // 'My Project' is bound to other project

        GoogleDriveClient.listFiles.mockResolvedValue({
          files: [
            {
              id: 'bound-folder-id',
              name: 'My Project',
              mimeType: 'application/vnd.google-apps.folder',
              trashed: false,
            },
          ],
        })

        GoogleDriveClient.getOrCreateSubfolder.mockResolvedValue(
          'folder-suffix-1-id'
        )

        const folderId = await GoogleDriveSyncManager.getOrCreateProjectFolder(
          userId,
          rootFolderId,
          'My Project',
          projectId
        )

        expect(folderId).toBe('folder-suffix-1-id')
        expect(GoogleDriveClient.getOrCreateSubfolder).toHaveBeenCalledWith(
          userId,
          rootFolderId,
          'My Project 1'
        )
        expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
          { projectId: expect.anything() },
          {
            $set: {
              driveFolderId: 'folder-suffix-1-id',
              folderName: 'My Project 1',
            },
          }
        )
      })

      it('appends " 2" on collision when " 1" is also bound to another project', async function () {
        db.googleDriveProjectStates.findOne
          .mockResolvedValueOnce(null) // no state for this project
          .mockResolvedValueOnce({
            projectId: new MockObjectId(otherProjectId),
            driveFolderId: 'bound-0',
          }) // 'My Project' bound
          .mockResolvedValueOnce({
            projectId: new MockObjectId(otherProjectId),
            driveFolderId: 'bound-1',
          }) // 'My Project 1' bound

        GoogleDriveClient.listFiles.mockResolvedValue({
          files: [
            {
              id: 'bound-0',
              name: 'My Project',
              mimeType: 'application/vnd.google-apps.folder',
              trashed: false,
            },
            {
              id: 'bound-1',
              name: 'My Project 1',
              mimeType: 'application/vnd.google-apps.folder',
              trashed: false,
            },
          ],
        })

        GoogleDriveClient.getOrCreateSubfolder.mockResolvedValue(
          'folder-suffix-2-id'
        )

        const folderId = await GoogleDriveSyncManager.getOrCreateProjectFolder(
          userId,
          rootFolderId,
          'My Project',
          projectId
        )

        expect(folderId).toBe('folder-suffix-2-id')
        expect(GoogleDriveClient.getOrCreateSubfolder).toHaveBeenCalledWith(
          userId,
          rootFolderId,
          'My Project 2'
        )
        expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
          { projectId: expect.anything() },
          {
            $set: {
              driveFolderId: 'folder-suffix-2-id',
              folderName: 'My Project 2',
            },
          }
        )
      })

      it('sets syncSuspended and suspendReason when max 100 folder collision attempts are reached', async function () {
        // Mock state: no state initially, and every suffix is bound to another project
        db.googleDriveProjectStates.findOne.mockImplementation(query => {
          if (query.projectId && !query.driveFolderId) {
            return Promise.resolve(null)
          }
          if (query.driveFolderId) {
            return Promise.resolve({
              projectId: new MockObjectId(otherProjectId),
              driveFolderId: query.driveFolderId,
            })
          }
          return Promise.resolve(null)
        })

        // All 1..100 folders exist in Drive
        const files = [
          {
            id: 'folder-base',
            name: 'My Project',
            mimeType: 'application/vnd.google-apps.folder',
            trashed: false,
          },
        ]
        for (let i = 1; i <= 100; i++) {
          files.push({
            id: `folder-${i}`,
            name: `My Project ${i}`,
            mimeType: 'application/vnd.google-apps.folder',
            trashed: false,
          })
        }
        GoogleDriveClient.listFiles.mockResolvedValue({ files })

        let error
        try {
          await GoogleDriveSyncManager.getOrCreateProjectFolder(
            userId,
            rootFolderId,
            'My Project',
            projectId
          )
        } catch (err) {
          error = err
        }

        expect(error).toBeDefined()
        expect(error.message).toMatch(/Cannot resolve unique folder name/i)

        expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
          { projectId: expect.anything() },
          expect.objectContaining({
            $set: expect.objectContaining({
              syncSuspended: true,
              suspendReason: 'duplicate-folder-name',
            }),
          }),
          { upsert: true }
        )
      })
    })

    describe('inbound project creation collision (_createProjectFromDriveFolder)', function () {
      it('creates project with original folder name when no project name collision exists', async function () {
        ProjectGetter.promises.findUsersProjectsByName.mockResolvedValue([])
        ProjectCreationHandler.promises.createBlankProject.mockResolvedValue({
          _id: new MockObjectId(projectId),
          name: 'Remote Folder',
        })
        db.googleDriveProjectStates.insertOne.mockResolvedValue({
          insertedId: projectId,
        })
        db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
          value: { projectId: new MockObjectId(projectId) },
        })
        ProjectGetter.promises.getProject.mockResolvedValue({
          _id: new MockObjectId(projectId),
          name: 'Remote Folder',
          owner_ref: new MockObjectId(userId),
        })
        GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
        GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(
          'remote-folder-id'
        )
        GoogleDriveClient.listFiles.mockResolvedValue({ files: [] })
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
          docs: [],
          files: [],
        })
        DocstoreManager.promises.getAllDocs.mockResolvedValue([])

        const driveFolder = { id: 'remote-folder-id', name: 'Remote Folder' }
        const state =
          await GoogleDriveSyncManager._createProjectFromDriveFolder(
            userId,
            driveFolder
          )

        expect(
          ProjectCreationHandler.promises.createBlankProject
        ).toHaveBeenCalledWith(userId, 'Remote Folder')
        expect(state.folderName).toBe('Remote Folder')
      })

      it('appends " (1)" when project name collides with existing active or trashed project', async function () {
        ProjectGetter.promises.findUsersProjectsByName
          .mockResolvedValueOnce([
            {
              _id: new MockObjectId(otherProjectId),
              name: 'Remote Folder',
              trashed: true,
            },
          ])
          .mockResolvedValueOnce([]) // 'Remote Folder (1)' has no collision

        ProjectCreationHandler.promises.createBlankProject.mockResolvedValue({
          _id: new MockObjectId(projectId),
          name: 'Remote Folder (1)',
        })
        db.googleDriveProjectStates.insertOne.mockResolvedValue({
          insertedId: projectId,
        })
        db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
          value: { projectId: new MockObjectId(projectId) },
        })
        ProjectGetter.promises.getProject.mockResolvedValue({
          _id: new MockObjectId(projectId),
          name: 'Remote Folder (1)',
          owner_ref: new MockObjectId(userId),
        })
        GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
        GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(
          'remote-folder-id'
        )
        GoogleDriveClient.listFiles.mockResolvedValue({ files: [] })
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
          docs: [],
          files: [],
        })
        DocstoreManager.promises.getAllDocs.mockResolvedValue([])

        const driveFolder = { id: 'remote-folder-id', name: 'Remote Folder' }
        await GoogleDriveSyncManager._createProjectFromDriveFolder(
          userId,
          driveFolder
        )

        expect(
          ProjectGetter.promises.findUsersProjectsByName
        ).toHaveBeenCalledWith(userId, 'Remote Folder')
        expect(
          ProjectGetter.promises.findUsersProjectsByName
        ).toHaveBeenCalledWith(userId, 'Remote Folder (1)')
        expect(
          ProjectCreationHandler.promises.createBlankProject
        ).toHaveBeenCalledWith(userId, 'Remote Folder (1)')
      })

      it('appends " (2)" when both base name and " (1)" collide', async function () {
        ProjectGetter.promises.findUsersProjectsByName
          .mockResolvedValueOnce([
            { _id: new MockObjectId('proj-a'), name: 'Remote Folder' },
          ])
          .mockResolvedValueOnce([
            { _id: new MockObjectId('proj-b'), name: 'Remote Folder (1)' },
          ])
          .mockResolvedValueOnce([]) // 'Remote Folder (2)' free

        ProjectCreationHandler.promises.createBlankProject.mockResolvedValue({
          _id: new MockObjectId(projectId),
          name: 'Remote Folder (2)',
        })
        db.googleDriveProjectStates.insertOne.mockResolvedValue({
          insertedId: projectId,
        })
        db.googleDriveProjectStates.findOneAndUpdate.mockResolvedValue({
          value: { projectId: new MockObjectId(projectId) },
        })
        ProjectGetter.promises.getProject.mockResolvedValue({
          _id: new MockObjectId(projectId),
          name: 'Remote Folder (2)',
          owner_ref: new MockObjectId(userId),
        })
        GoogleDriveClient.getOrCreateRootFolder.mockResolvedValue(rootFolderId)
        GoogleDriveClient.getOrCreateProjectFolder.mockResolvedValue(
          'remote-folder-id'
        )
        GoogleDriveClient.listFiles.mockResolvedValue({ files: [] })
        ProjectEntityHandler.promises.getAllEntities.mockResolvedValue({
          docs: [],
          files: [],
        })
        DocstoreManager.promises.getAllDocs.mockResolvedValue([])

        const driveFolder = { id: 'remote-folder-id', name: 'Remote Folder' }
        await GoogleDriveSyncManager._createProjectFromDriveFolder(
          userId,
          driveFolder
        )

        expect(
          ProjectCreationHandler.promises.createBlankProject
        ).toHaveBeenCalledWith(userId, 'Remote Folder (2)')
      })

      it('sets syncSuspended and suspendReason when max 100 project collision attempts are reached', async function () {
        // Base name and all 1..100 suffixes collide
        ProjectGetter.promises.findUsersProjectsByName.mockResolvedValue([
          { _id: new MockObjectId('collision-id'), name: 'Colliding' },
        ])

        const driveFolder = { id: 'remote-folder-id', name: 'Colliding' }
        let error
        try {
          await GoogleDriveSyncManager._createProjectFromDriveFolder(
            userId,
            driveFolder
          )
        } catch (err) {
          error = err
        }

        expect(error).toBeDefined()
        expect(error.message).toMatch(/Cannot resolve unique project name/i)

        expect(db.googleDriveProjectStates.insertOne).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: expect.anything(),
            driveFolderId: 'remote-folder-id',
            syncSuspended: true,
            suspendReason: 'duplicate-project-name',
          })
        )
      })
    })
  })
})
