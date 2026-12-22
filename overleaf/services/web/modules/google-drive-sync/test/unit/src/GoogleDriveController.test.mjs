import { describe, it, beforeEach, vi, expect } from 'vitest'

const modulePath =
  '../../../app/src/GoogleDriveController.mjs'

describe('GoogleDriveController', () => {
  let GoogleDriveController
  let req, res

  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }

  const SessionManager = {
    getLoggedInUserId: vi.fn(),
    getSessionUser: vi.fn(),
  }

  const GoogleDriveOAuthManager = {
    getAuthorizationUrl: vi.fn(),
    handleOAuthCallback: vi.fn(),
    unlinkAccount: vi.fn(),
    isLinked: vi.fn(),
  }

  const GoogleDriveSyncManager = {
    getProjectStatus: vi.fn(),
    syncProject: vi.fn(),
    enforceManualSyncCooldown: vi.fn(),
    assertUserMayManageProjectSync: vi.fn(),
    reconcileExistingDriveProjects: vi.fn(),
  }

  class InvalidBulkSyncRequestError extends Error {}
  class BulkSyncAlreadyRunningError extends Error {}

  const GoogleDriveBulkSyncManager = {
    InvalidBulkSyncRequestError,
    BulkSyncAlreadyRunningError,
    listSyncableProjects: vi.fn(),
    createJob: vi.fn(),
    getLatestJob: vi.fn(),
    cancelActiveJobs: vi.fn(),
    serializeJob: vi.fn(job => (job ? { id: job._id } : null)),
  }

  const GoogleDriveBulkSyncWorker = {
    kick: vi.fn(),
  }

  class InvalidImportRequestError extends Error {}
  class ImportJobAlreadyRunningError extends Error {}

  const GoogleDriveImportManager = {
    InvalidImportRequestError,
    ImportJobAlreadyRunningError,
    listImportableFolders: vi.fn(),
    createImportJob: vi.fn(),
    createScanJob: vi.fn(),
    getLatestJob: vi.fn(),
    cancelActiveJobs: vi.fn(),
    serializeJob: vi.fn(job => (job ? { id: job._id } : null)),
  }

  const GoogleDriveImportWorker = {
    kick: vi.fn(),
  }

  const db = {
    googleDriveProjectStates: {
      updateOne: vi.fn(),
    },
  }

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

  const hasGoogleDriveAccess = vi.fn().mockResolvedValue(true)
  vi.doMock('../../../app/src/GoogleDriveAccess.mjs', () => ({
    hasGoogleDriveAccess,
    getGoogleDriveAdminOverride: async () => undefined,
  }))

  vi.doMock('@overleaf/logger', () => ({ default: logger }))
  vi.doMock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
    db,
    ObjectId: MockObjectId,
  }))
  vi.doMock(
    '../../../../../app/src/Features/Authentication/SessionManager.mjs',
    () => ({
      default: SessionManager,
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
    '../../../app/src/GoogleDriveSyncManager.mjs',
    () => ({
      default: GoogleDriveSyncManager,
      ...GoogleDriveSyncManager,
    })
  )

  vi.doMock(
    '../../../app/src/GoogleDriveBulkSyncManager.mjs',
    () => ({
      default: GoogleDriveBulkSyncManager,
      ...GoogleDriveBulkSyncManager,
    })
  )
  vi.doMock(
    '../../../app/src/GoogleDriveBulkSyncWorker.mjs',
    () => ({
      default: GoogleDriveBulkSyncWorker,
      ...GoogleDriveBulkSyncWorker,
    })
  )
  vi.doMock(
    '../../../app/src/GoogleDriveImportManager.mjs',
    () => ({
      default: GoogleDriveImportManager,
      ...GoogleDriveImportManager,
    })
  )
  vi.doMock(
    '../../../app/src/GoogleDriveImportWorker.mjs',
    () => ({
      default: GoogleDriveImportWorker,
      ...GoogleDriveImportWorker,
    })
  )

  beforeEach(async () => {
    vi.clearAllMocks()
    hasGoogleDriveAccess.mockResolvedValue(true)

    req = {
      session: { user: { _id: 'user-123' } },
      body: {},
      params: {},
      query: {},
    }
    res = {
      json: vi.fn(),
      redirect: vi.fn(),
      sendStatus: vi.fn(),
      status: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      removeHeader: vi.fn(),
      send: vi.fn(),
    }

    SessionManager.getLoggedInUserId.mockReturnValue('user-123')
    db.googleDriveProjectStates.updateOne.mockResolvedValue({})
    GoogleDriveSyncManager.enforceManualSyncCooldown.mockResolvedValue({
      allowed: true,
    })
    GoogleDriveSyncManager.reconcileExistingDriveProjects.mockResolvedValue({
      scannedCount: 0,
      createdCount: 0,
      createdProjects: [],
    })

    const mod = await import(modulePath)
    GoogleDriveController = mod.default || mod.GoogleDriveController
  })

  describe('startOAuth', () => {
    it('answers a user without access with the popup error page, not plain text', async () => {
      hasGoogleDriveAccess.mockResolvedValueOnce(false)

      await GoogleDriveController.startOAuth(req, res)

      expect(GoogleDriveOAuthManager.getAuthorizationUrl).not.toHaveBeenCalled()
      expect(res.redirect).not.toHaveBeenCalled()
      const html = res.send.mock.calls[0][0]
      expect(html).toContain('"type":"google-drive:oauth-error"')
      expect(html).toContain('"error":"disabled_by_admin"')
    })

    it('redirects to the authorization URL from GoogleDriveOAuthManager', async () => {
      const authUrl =
        'https://accounts.google.com/o/oauth2/v2/auth?client_id=client-123&state=state-xyz'
      GoogleDriveOAuthManager.getAuthorizationUrl.mockResolvedValue({
        url: authUrl,
        state: 'state-xyz',
      })

      await GoogleDriveController.startOAuth(req, res)

      expect(GoogleDriveOAuthManager.getAuthorizationUrl).toHaveBeenCalledWith(
        'user-123'
      )
      expect(res.redirect).toHaveBeenCalledWith(authUrl)
    })

    it('handles string return from getAuthorizationUrl', async () => {
      const authUrl =
        'https://accounts.google.com/o/oauth2/v2/auth?client_id=client-123'
      GoogleDriveOAuthManager.getAuthorizationUrl.mockResolvedValue(authUrl)

      await GoogleDriveController.startOAuth(req, res)

      expect(res.redirect).toHaveBeenCalledWith(authUrl)
    })

    it('redirects to login if user is not authenticated', async () => {
      req.session = {}
      SessionManager.getLoggedInUserId.mockReturnValue(null)

      await GoogleDriveController.startOAuth(req, res)

      expect(res.redirect).toHaveBeenCalledWith('/login')
    })

    it('redirects to user settings with error when getAuthorizationUrl throws', async () => {
      GoogleDriveOAuthManager.getAuthorizationUrl.mockRejectedValue(
        new Error('Config missing')
      )

      await GoogleDriveController.startOAuth(req, res)

      expect(res.redirect).toHaveBeenCalledWith(
        '/user/settings?error=google_drive_oauth_failed#project-sync'
      )
    })
  })

  describe('oauthCallback', () => {
    beforeEach(() => {
      // The state this browser session started the flow with.
      req.session = { ...(req.session || {}), googleDriveOAuthState: 'state-xyz' }
    })

    it('rejects a state that does not match the one stored in this session', async () => {
      req.query = { code: 'auth-code-123', state: 'attacker-state' }

      await GoogleDriveController.oauthCallback(req, res)

      expect(GoogleDriveOAuthManager.handleOAuthCallback).not.toHaveBeenCalled()
      expect(res.redirect).toHaveBeenCalledWith(
        '/user/settings?error=google_drive_oauth_invalid#project-sync'
      )
    })

    it('consumes the session state so it cannot be replayed', async () => {
      req.query = { code: 'auth-code-123', state: 'state-xyz' }
      GoogleDriveOAuthManager.handleOAuthCallback.mockResolvedValue({})

      await GoogleDriveController.oauthCallback(req, res)

      expect(req.session.googleDriveOAuthState).toBeUndefined()
    })

    it('redirects to settings with error when query parameter contains error', async () => {
      req.query = { error: 'access_denied' }

      await GoogleDriveController.oauthCallback(req, res)

      expect(res.redirect).toHaveBeenCalledWith(
        '/user/settings?error=google_drive_oauth_denied#project-sync'
      )
    })

    it('redirects to settings with invalid error when code or state is missing', async () => {
      req.query = { code: 'auth-code-123' } // missing state

      await GoogleDriveController.oauthCallback(req, res)

      expect(res.redirect).toHaveBeenCalledWith(
        '/user/settings?error=google_drive_oauth_invalid#project-sync'
      )
    })

    it('redirects to login if user session is missing during callback', async () => {
      req.session = {}
      req.query = { code: 'auth-code-123', state: 'state-xyz' }
      SessionManager.getLoggedInUserId.mockReturnValue(null)

      await GoogleDriveController.oauthCallback(req, res)

      expect(res.redirect).toHaveBeenCalledWith('/login')
    })

    it('successfully handles callback and redirects to user settings project-sync tab', async () => {
      req.query = { code: 'auth-code-123', state: 'state-xyz' }
      GoogleDriveOAuthManager.handleOAuthCallback.mockResolvedValue({
        googleEmail: 'test@example.com',
      })

      await GoogleDriveController.oauthCallback(req, res)

      expect(GoogleDriveOAuthManager.handleOAuthCallback).toHaveBeenCalledWith(
        'user-123',
        'auth-code-123',
        'state-xyz'
      )
      expect(res.redirect).toHaveBeenCalledWith('/user/settings#project-sync')
    })

    it('scans for pre-existing Drive projects right after a successful link', async () => {
      req.query = { code: 'auth-code-123', state: 'state-xyz' }
      GoogleDriveOAuthManager.handleOAuthCallback.mockResolvedValue({
        googleEmail: 'test@example.com',
      })

      await GoogleDriveController.oauthCallback(req, res)

      expect(GoogleDriveImportManager.createScanJob).toHaveBeenCalledWith(
        'user-123'
      )
      expect(GoogleDriveImportWorker.kick).toHaveBeenCalled()
      expect(
        GoogleDriveSyncManager.reconcileExistingDriveProjects
      ).not.toHaveBeenCalled()
    })

    it('returns without waiting for the scan to finish', async () => {
      req.query = { code: 'auth-code-123', state: 'state-xyz' }
      GoogleDriveOAuthManager.handleOAuthCallback.mockResolvedValue({
        googleEmail: 'test@example.com',
      })
      GoogleDriveImportManager.createScanJob.mockReturnValue(
        new Promise(() => {})
      )

      await GoogleDriveController.oauthCallback(req, res)

      expect(res.redirect).toHaveBeenCalledWith('/user/settings#project-sync')
    })

    it('still redirects to settings when the post-link scan fails', async () => {
      req.query = { code: 'auth-code-123', state: 'state-xyz' }
      GoogleDriveOAuthManager.handleOAuthCallback.mockResolvedValue({
        googleEmail: 'test@example.com',
      })
      GoogleDriveImportManager.createScanJob.mockRejectedValue(
        new Error('Drive API error')
      )

      await GoogleDriveController.oauthCallback(req, res)
      await new Promise(resolve => setImmediate(resolve))

      expect(res.redirect).toHaveBeenCalledWith('/user/settings#project-sync')
      expect(GoogleDriveImportWorker.kick).not.toHaveBeenCalled()
    })

    it('redirects to user settings with error when handleOAuthCallback throws', async () => {
      req.query = { code: 'auth-code-123', state: 'state-xyz' }
      GoogleDriveOAuthManager.handleOAuthCallback.mockRejectedValue(
        new Error('Invalid state')
      )

      await GoogleDriveController.oauthCallback(req, res)

      expect(res.redirect).toHaveBeenCalledWith(
        '/user/settings?error=google_drive_oauth_failed#project-sync'
      )
    })

    it('renders popup callback html with postMessage on success when popup query param is true', async () => {
      req.query = { code: 'auth-code-123', state: 'state-xyz', popup: 'true' }
      GoogleDriveOAuthManager.handleOAuthCallback.mockResolvedValue({
        googleEmail: 'test@example.com',
      })

      await GoogleDriveController.oauthCallback(req, res)

      expect(res.set).toHaveBeenCalledWith(
        'Content-Type',
        'text/html; charset=utf-8'
      )
      expect(res.send).toHaveBeenCalledTimes(1)
      const html = res.send.mock.calls[0][0]
      expect(html).toContain('google-drive:oauth-success')
      expect(html).toContain('window.opener.postMessage')
      expect(html).toContain('window.close()')
      expect(res.redirect).not.toHaveBeenCalled()
    })

    it('renders popup callback html with error postMessage when popup query param is true and oauth fails', async () => {
      req.query = { error: 'access_denied', popup: 'true' }

      await GoogleDriveController.oauthCallback(req, res)

      expect(res.set).toHaveBeenCalledWith(
        'Content-Type',
        'text/html; charset=utf-8'
      )
      expect(res.send).toHaveBeenCalledTimes(1)
      const html = res.send.mock.calls[0][0]
      expect(html).toContain('google-drive:oauth-error')
      expect(html).toContain('google_drive_oauth_denied')
      expect(html).toContain('window.close()')
      expect(res.redirect).not.toHaveBeenCalled()
    })

    it('serves the popup page under a CSP that allows its own inline script', async () => {
      req.query = { code: 'auth-code-123', state: 'state-xyz', popup: 'true' }
      GoogleDriveOAuthManager.handleOAuthCallback.mockResolvedValue({
        googleEmail: 'test@example.com',
      })

      await GoogleDriveController.oauthCallback(req, res)

      // The inherited policy is default-src 'none', which would block the
      // script that closes the popup
      expect(res.removeHeader).toHaveBeenCalledWith('Content-Security-Policy')
      expect(res.removeHeader).toHaveBeenCalledWith(
        'Content-Security-Policy-Report-Only'
      )

      const cspCall = res.set.mock.calls.find(
        call => call[0] === 'Content-Security-Policy'
      )
      expect(cspCall).toBeDefined()
      const policy = cspCall[1]
      const nonce = policy.match(/script-src 'nonce-([^']+)'/)?.[1]
      expect(nonce).toBeTruthy()
      expect(policy).toContain(`style-src 'nonce-${nonce}'`)

      const html = res.send.mock.calls[0][0]
      expect(html).toContain(`<script nonce="${nonce}">`)
      expect(html).toContain(`<style nonce="${nonce}">`)
    })
  })

  describe('unlink', () => {
    it('unlinks Google Drive account and returns success', async () => {
      GoogleDriveOAuthManager.unlinkAccount.mockResolvedValue({
        success: true,
      })

      await GoogleDriveController.unlink(req, res)

      expect(GoogleDriveOAuthManager.unlinkAccount).toHaveBeenCalledWith(
        'user-123'
      )
      expect(res.json).toHaveBeenCalledWith({ success: true })
    })

    it('returns 401 when user is not authenticated', async () => {
      req.session = {}
      SessionManager.getLoggedInUserId.mockReturnValue(null)

      await GoogleDriveController.unlink(req, res)

      expect(res.status).toHaveBeenCalledWith(401)
      expect(res.json).toHaveBeenCalledWith({
        code: 'unauthorized',
        message: 'User not logged in',
      })
    })

    it('returns 500 when unlinkAccount fails', async () => {
      GoogleDriveOAuthManager.unlinkAccount.mockRejectedValue(
        new Error('Database error')
      )

      await GoogleDriveController.unlink(req, res)

      expect(res.status).toHaveBeenCalledWith(500)
      expect(res.json).toHaveBeenCalledWith({
        code: 'error',
        message: 'Database error',
      })
    })
  })

  describe('getProjectStatus', () => {
    it('returns project sync status for valid project ID', async () => {
      req.params.Project_id = 'proj-456'
      const statusData = {
        linked: true,
        driveFolderId: 'folder-123',
        folderName: 'My Paper',
        syncStatus: 'synced',
        lastSyncedAt: new Date(),
        lastError: null,
        isSyncing: false,
        fileCount: 4,
      }
      GoogleDriveSyncManager.getProjectStatus.mockResolvedValue(statusData)

      await GoogleDriveController.getProjectStatus(req, res)

      expect(GoogleDriveSyncManager.getProjectStatus).toHaveBeenCalledWith(
        'proj-456',
        'user-123'
      )
      expect(res.json).toHaveBeenCalledWith(statusData)
    })

    it('supports req.params.project_id casing', async () => {
      req.params.project_id = 'proj-789'
      GoogleDriveSyncManager.getProjectStatus.mockResolvedValue({
        linked: false,
      })

      await GoogleDriveController.getProjectStatus(req, res)

      expect(GoogleDriveSyncManager.getProjectStatus).toHaveBeenCalledWith(
        'proj-789',
        'user-123'
      )
      expect(res.json).toHaveBeenCalledWith({ linked: false })
    })

    it('returns 400 if project ID is missing', async () => {
      req.params = {}

      await GoogleDriveController.getProjectStatus(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({
        code: 'bad_request',
        message: 'Missing project id',
      })
    })

    it('returns 500 when getProjectStatus throws an error', async () => {
      req.params.Project_id = 'proj-456'
      GoogleDriveSyncManager.getProjectStatus.mockRejectedValue(
        new Error('DB read failure')
      )

      await GoogleDriveController.getProjectStatus(req, res)

      expect(res.status).toHaveBeenCalledWith(500)
      expect(res.json).toHaveBeenCalledWith({
        code: 'error',
        message: 'DB read failure',
      })
    })
  })

  describe('syncProjectNow', () => {
    it('triggers syncProject and returns result', async () => {
      req.params.Project_id = 'proj-456'
      const syncResult = {
        inboundApplied: 2,
        outboundUploaded: 1,
        conflicts: 0,
      }
      GoogleDriveSyncManager.syncProject.mockResolvedValue(syncResult)

      await GoogleDriveController.syncProjectNow(req, res)

      expect(GoogleDriveSyncManager.syncProject).toHaveBeenCalledWith(
        'proj-456',
        'user-123'
      )
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        result: syncResult,
      })
    })

    it('returns 400 when project ID is missing', async () => {
      req.params = {}

      await GoogleDriveController.syncProjectNow(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({
        code: 'bad_request',
        message: 'Missing project id',
      })
    })

    it('returns 500 when syncProject throws an error', async () => {
      req.params.Project_id = 'proj-456'
      GoogleDriveSyncManager.syncProject.mockRejectedValue(
        new Error('Sync failed: lock busy')
      )

      await GoogleDriveController.syncProjectNow(req, res)

      expect(res.status).toHaveBeenCalledWith(500)
      expect(res.json).toHaveBeenCalledWith({
        code: 'error',
        message: 'Sync failed: lock busy',
      })
    })

    it('checks the manual sync cooldown before triggering a sync', async () => {
      req.params.Project_id = 'proj-456'
      GoogleDriveSyncManager.syncProject.mockResolvedValue({ success: true })

      await GoogleDriveController.syncProjectNow(req, res)

      expect(
        GoogleDriveSyncManager.enforceManualSyncCooldown
      ).toHaveBeenCalledWith('proj-456')
      expect(GoogleDriveSyncManager.syncProject).toHaveBeenCalledWith(
        'proj-456',
        'user-123'
      )
    })

    it.each(['forbidden', 'disabled_by_admin'])('refuses %s with 403 before spending the cooldown', async code => {
      req.params.Project_id = 'proj-456'
      GoogleDriveSyncManager.assertUserMayManageProjectSync.mockRejectedValueOnce(
        Object.assign(new Error('no'), { code })
      )

      await GoogleDriveController.syncProjectNow(req, res)

      expect(res.status).toHaveBeenCalledWith(403)
      expect(res.json).toHaveBeenCalledWith({ code, message: 'no' })
      expect(GoogleDriveSyncManager.enforceManualSyncCooldown).not.toHaveBeenCalled()
      expect(GoogleDriveSyncManager.syncProject).not.toHaveBeenCalled()
    })

    it('returns 429 without syncing when the cooldown is still active', async () => {
      req.params.Project_id = 'proj-456'
      GoogleDriveSyncManager.enforceManualSyncCooldown.mockResolvedValue({
        allowed: false,
        retryAfterSeconds: 42,
      })

      await GoogleDriveController.syncProjectNow(req, res)

      expect(res.status).toHaveBeenCalledWith(429)
      expect(res.json).toHaveBeenCalledWith({
        code: 'rate_limited',
        message: expect.any(String),
        retryAfterSeconds: 42,
      })
      expect(GoogleDriveSyncManager.syncProject).not.toHaveBeenCalled()
    })

    it('clears the pending queue after a successful full sync', async () => {
      req.params.Project_id = 'proj-456'
      GoogleDriveSyncManager.enforceManualSyncCooldown.mockResolvedValue({
        allowed: true,
      })
      GoogleDriveSyncManager.syncProject.mockResolvedValue({ success: true })

      await GoogleDriveController.syncProjectNow(req, res)

      expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: expect.anything() }),
        expect.objectContaining({
          $set: { pendingChanges: {} },
          $unset: { outboundDirtyAt: '' },
        })
      )
    })

    it('leaves the pending queue alone when the sync fails', async () => {
      req.params.Project_id = 'proj-456'
      GoogleDriveSyncManager.enforceManualSyncCooldown.mockResolvedValue({
        allowed: true,
      })
      GoogleDriveSyncManager.syncProject.mockRejectedValue(new Error('nope'))

      await GoogleDriveController.syncProjectNow(req, res)

      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('guards pending queue clear against edits made after syncProject started', async () => {
      req.params.Project_id = 'proj-456'
      GoogleDriveSyncManager.enforceManualSyncCooldown.mockResolvedValue({
        allowed: true,
      })
      let duringSyncTime
      GoogleDriveSyncManager.syncProject.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
        duringSyncTime = new Date()
        return { success: true }
      })

      await GoogleDriveController.syncProjectNow(req, res)

      const [filter] = db.googleDriveProjectStates.updateOne.mock.calls[0]
      expect(filter.$or).toEqual([
        { outboundDirtyAt: { $lte: expect.any(Date) } },
        { outboundDirtyAt: null },
        { outboundDirtyAt: { $exists: false } },
      ])
      expect(filter.$or[0].outboundDirtyAt.$lte.getTime()).toBeLessThanOrEqual(
        duringSyncTime.getTime()
      )
    })
  })

  describe('scanExistingProjects', () => {
    it('queues a background scan job and answers 202 with the job', async () => {
      const job = { _id: 'job-1' }
      GoogleDriveImportManager.createScanJob.mockResolvedValue(job)

      await GoogleDriveController.scanExistingProjects(req, res)

      expect(GoogleDriveImportManager.createScanJob).toHaveBeenCalledWith(
        'user-123'
      )
      expect(GoogleDriveImportWorker.kick).toHaveBeenCalled()
      expect(res.status).toHaveBeenCalledWith(202)
      expect(res.json).toHaveBeenCalledWith({ job: { id: 'job-1' } })
    })

    it('returns 409 when an import is already running', async () => {
      GoogleDriveImportManager.createScanJob.mockRejectedValue(
        new GoogleDriveImportManager.ImportJobAlreadyRunningError('running')
      )

      await GoogleDriveController.scanExistingProjects(req, res)

      expect(res.status).toHaveBeenCalledWith(409)
      expect(res.json).toHaveBeenCalledWith({
        code: 'already_running',
        message: 'running',
      })
    })

    it('returns 500 when queueing the scan fails', async () => {
      GoogleDriveImportManager.createScanJob.mockRejectedValue(
        new Error('Drive API error')
      )

      await GoogleDriveController.scanExistingProjects(req, res)

      expect(res.status).toHaveBeenCalledWith(500)
      expect(res.json).toHaveBeenCalledWith({
        code: 'error',
        message: 'Drive API error',
      })
    })

    it('returns 403 when the user has no Drive access', async () => {
      GoogleDriveImportManager.createScanJob.mockRejectedValue(
        Object.assign(new Error('denied'), { code: 'disabled_by_admin' })
      )

      await GoogleDriveController.scanExistingProjects(req, res)

      expect(res.status).toHaveBeenCalledWith(403)
      expect(res.json).toHaveBeenCalledWith({
        code: 'disabled_by_admin',
        message: 'denied',
      })
    })
  })

  describe('listImportableFolders', () => {
    it('returns 200 with folders array', async () => {
      GoogleDriveImportManager.listImportableFolders.mockResolvedValue([
        { folderId: 'f-1', name: 'Folder 1' },
      ])

      await GoogleDriveController.listImportableFolders(req, res)

      expect(res.json).toHaveBeenCalledWith({
        folders: [{ folderId: 'f-1', name: 'Folder 1' }],
      })
    })

    it('returns 500 on manager failure', async () => {
      GoogleDriveImportManager.listImportableFolders.mockRejectedValue(
        new Error('Drive unavailable')
      )

      await GoogleDriveController.listImportableFolders(req, res)

      expect(res.status).toHaveBeenCalledWith(500)
    })

    it('returns 403 when the user has no Drive access', async () => {
      GoogleDriveImportManager.listImportableFolders.mockRejectedValue(
        Object.assign(new Error('denied'), { code: 'disabled_by_admin' })
      )

      await GoogleDriveController.listImportableFolders(req, res)

      expect(res.status).toHaveBeenCalledWith(403)
      expect(res.json).toHaveBeenCalledWith({
        code: 'disabled_by_admin',
        message: 'denied',
      })
    })
  })

  describe('getImportJob', () => {
    it('returns serialized latest job', async () => {
      const job = { _id: 'job-1' }
      GoogleDriveImportManager.getLatestJob.mockResolvedValue(job)

      await GoogleDriveController.getImportJob(req, res)

      expect(res.json).toHaveBeenCalledWith({ job: { id: 'job-1' } })
    })
  })

  describe('startImportJob', () => {
    it('queues import job, kicks worker, and returns 202', async () => {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: true })
      const job = { _id: 'job-1' }
      GoogleDriveImportManager.createImportJob.mockResolvedValue(job)
      req.body = { folderIds: ['f-1'] }

      await GoogleDriveController.startImportJob(req, res)

      expect(GoogleDriveImportManager.createImportJob).toHaveBeenCalledWith(
        'user-123',
        ['f-1']
      )
      expect(GoogleDriveImportWorker.kick).toHaveBeenCalled()
      expect(res.status).toHaveBeenCalledWith(202)
      expect(res.json).toHaveBeenCalledWith({ job: { id: 'job-1' } })
    })

    it('returns 400 if user is not linked', async () => {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: false })

      await GoogleDriveController.startImportJob(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
    })

    it('returns 409 if import job is already running', async () => {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: true })
      GoogleDriveImportManager.createImportJob.mockRejectedValue(
        new GoogleDriveImportManager.ImportJobAlreadyRunningError('running')
      )
      req.body = { folderIds: ['f-1'] }

      await GoogleDriveController.startImportJob(req, res)

      expect(res.status).toHaveBeenCalledWith(409)
    })

    it('returns 403 when Drive sync is disabled by an administrator', async () => {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: true })
      GoogleDriveImportManager.createImportJob.mockRejectedValue(
        Object.assign(new Error('disabled'), { code: 'disabled_by_admin' })
      )
      req.body = { folderIds: ['f-1'] }

      await GoogleDriveController.startImportJob(req, res)

      expect(res.status).toHaveBeenCalledWith(403)
    })
  })

  describe('cancelImportJob', () => {
    it('cancels active job and returns updated status', async () => {
      const job = { _id: 'job-1', status: 'cancelled' }
      GoogleDriveImportManager.getLatestJob.mockResolvedValue(job)

      await GoogleDriveController.cancelImportJob(req, res)

      expect(GoogleDriveImportManager.cancelActiveJobs).toHaveBeenCalledWith('user-123')
      expect(res.json).toHaveBeenCalledWith({ job: { id: 'job-1' } })
    })
  })

  describe('dismissConflicts', () => {
    it('lets only the linked owner clear the conflicts', async () => {
      req.params.Project_id = 'proj-456'
      GoogleDriveSyncManager.assertUserMayManageProjectSync.mockRejectedValueOnce(
        Object.assign(new Error('Only the project owner can link this project to Google Drive'), { code: 'forbidden' })
      )

      await GoogleDriveController.dismissConflicts(req, res)

      expect(GoogleDriveSyncManager.assertUserMayManageProjectSync).toHaveBeenCalledWith('proj-456', 'user-123')
      expect(res.status).toHaveBeenCalledWith(403)
      expect(db.googleDriveProjectStates.updateOne).not.toHaveBeenCalled()
    })

    it('clears conflicts on googleDriveProjectStates and returns updated status', async () => {
      req.params.Project_id = 'proj-456'
      const updatedStatus = {
        linked: true,
        driveFolderId: 'folder-123',
        folderName: 'My Paper',
        syncStatus: 'idle',
        lastSyncedAt: new Date(),
        lastError: null,
        isSyncing: false,
        fileCount: 4,
        conflicts: [],
      }
      GoogleDriveSyncManager.getProjectStatus.mockResolvedValue(updatedStatus)

      await GoogleDriveController.dismissConflicts(req, res)

      expect(db.googleDriveProjectStates.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: expect.anything() }),
        { $set: { conflicts: [] } }
      )
      expect(GoogleDriveSyncManager.getProjectStatus).toHaveBeenCalledWith(
        'proj-456',
        'user-123'
      )
      expect(res.json).toHaveBeenCalledWith({
        success: true,
        ...updatedStatus,
      })
    })

    it('returns 400 when project id is missing', async () => {
      req.params = {}

      await GoogleDriveController.dismissConflicts(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({
        code: 'bad_request',
        message: 'Missing project id',
      })
    })

    it('returns 500 when db update throws an error', async () => {
      req.params.Project_id = 'proj-456'
      db.googleDriveProjectStates.updateOne.mockRejectedValue(
        new Error('Database write failure')
      )

      await GoogleDriveController.dismissConflicts(req, res)

      expect(res.status).toHaveBeenCalledWith(500)
      expect(res.json).toHaveBeenCalledWith({
        code: 'error',
        message: 'Database write failure',
      })
    })
  })

  describe('listSyncableProjects', () => {
    it('returns the projects from GoogleDriveBulkSyncManager', async () => {
      const projects = [{ id: 'p1', name: 'Thesis' }]
      GoogleDriveBulkSyncManager.listSyncableProjects.mockResolvedValue(
        projects
      )

      await GoogleDriveController.listSyncableProjects(req, res)

      expect(
        GoogleDriveBulkSyncManager.listSyncableProjects
      ).toHaveBeenCalledWith('user-123')
      expect(res.json).toHaveBeenCalledWith({ projects })
    })
  })

  describe('startBulkSync', () => {
    beforeEach(() => {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: true })
      req.body = { projectIds: ['p1', 'p2'] }
    })

    it('does not enqueue or kick without access', async () => {
      hasGoogleDriveAccess.mockResolvedValue(false)
      await GoogleDriveController.startBulkSync(req, res)
      expect(res.status).toHaveBeenCalledWith(403)
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'disabled_by_admin' })
      )
      expect(GoogleDriveBulkSyncManager.createJob).not.toHaveBeenCalled()
      expect(GoogleDriveBulkSyncWorker.kick).not.toHaveBeenCalled()
    })

    it('does not enqueue when the access lookup fails', async () => {
      hasGoogleDriveAccess.mockRejectedValue(new Error('unavailable'))
      await GoogleDriveController.startBulkSync(req, res)
      expect(res.status).toHaveBeenCalledWith(500)
      expect(GoogleDriveBulkSyncManager.createJob).not.toHaveBeenCalled()
    })

    it('queues a job, kicks the worker and responds 202', async () => {
      GoogleDriveBulkSyncManager.createJob.mockResolvedValue({ _id: 'job-1' })

      await GoogleDriveController.startBulkSync(req, res)

      expect(GoogleDriveBulkSyncManager.createJob).toHaveBeenCalledWith(
        'user-123',
        ['p1', 'p2']
      )
      expect(GoogleDriveBulkSyncWorker.kick).toHaveBeenCalledTimes(1)
      expect(res.status).toHaveBeenCalledWith(202)
      expect(res.json).toHaveBeenCalledWith({ job: { id: 'job-1' } })
    })

    it('responds 400 when the account is not linked', async () => {
      GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: false })

      await GoogleDriveController.startBulkSync(req, res)

      expect(GoogleDriveBulkSyncManager.createJob).not.toHaveBeenCalled()
      expect(res.status).toHaveBeenCalledWith(400)
    })

    it('responds 400 for an invalid selection', async () => {
      GoogleDriveBulkSyncManager.createJob.mockRejectedValue(
        new InvalidBulkSyncRequestError('No projects selected')
      )

      await GoogleDriveController.startBulkSync(req, res)

      expect(GoogleDriveBulkSyncWorker.kick).not.toHaveBeenCalled()
      expect(res.status).toHaveBeenCalledWith(400)
      expect(res.json).toHaveBeenCalledWith({
        code: 'bad_request',
        message: 'No projects selected',
      })
    })

    it('responds 409 when a sync is already running', async () => {
      GoogleDriveBulkSyncManager.createJob.mockRejectedValue(
        new BulkSyncAlreadyRunningError('already running')
      )

      await GoogleDriveController.startBulkSync(req, res)

      expect(res.status).toHaveBeenCalledWith(409)
    })
  })

  describe('getBulkSync', () => {
    it('returns the latest job', async () => {
      GoogleDriveBulkSyncManager.getLatestJob.mockResolvedValue({
        _id: 'job-1',
      })

      await GoogleDriveController.getBulkSync(req, res)

      expect(res.json).toHaveBeenCalledWith({ job: { id: 'job-1' } })
    })

    it('returns null when the user has never run one', async () => {
      GoogleDriveBulkSyncManager.getLatestJob.mockResolvedValue(null)

      await GoogleDriveController.getBulkSync(req, res)

      expect(res.json).toHaveBeenCalledWith({ job: null })
    })
  })

  describe('cancelBulkSync', () => {
    it('cancels active jobs and returns the updated job', async () => {
      GoogleDriveBulkSyncManager.getLatestJob.mockResolvedValue({
        _id: 'job-1',
      })

      await GoogleDriveController.cancelBulkSync(req, res)

      expect(GoogleDriveBulkSyncManager.cancelActiveJobs).toHaveBeenCalledWith(
        'user-123'
      )
      expect(res.json).toHaveBeenCalledWith({ job: { id: 'job-1' } })
    })
  })
})
