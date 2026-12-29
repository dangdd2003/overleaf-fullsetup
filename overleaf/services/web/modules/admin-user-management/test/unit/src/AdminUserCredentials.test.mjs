import { describe, it, expect, vi, beforeEach } from 'vitest'
import SessionManager from '../../../../../app/src/Features/Authentication/SessionManager.mjs'
import AuthenticationManager from '../../../../../app/src/Features/Authentication/AuthenticationManager.mjs'
import HaveIBeenPwned from '../../../../../app/src/Features/Authentication/HaveIBeenPwned.mjs'
import UserSessionsManager from '../../../../../app/src/Features/User/UserSessionsManager.mjs'
import UserAuditLogHandler from '../../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import OneTimeTokenHandler from '../../../../../app/src/Features/Security/OneTimeTokenHandler.mjs'
import EmailHandler from '../../../../../app/src/Features/Email/EmailHandler.mjs'
import FeaturesUpdater from '../../../../../app/src/Features/Subscription/FeaturesUpdater.mjs'
import UserFeaturesUpdater from '../../../../../app/src/Features/Subscription/UserFeaturesUpdater.mjs'
import AuthorizationMiddleware from '../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import GoogleDriveOAuthManager from '../../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs'
import { db, ObjectId } from '../../../../../app/src/infrastructure/mongodb.mjs'
import AdminUserCredentialsController from '../../../app/src/AdminUserCredentialsController.mjs'
import AdminUserCredentialsRoutes from '../../../app/src/AdminUserCredentialsRoutes.mjs'

const settings = vi.hoisted(() => ({
  siteUrl: 'https://overleaf.example.com',
  enableGoogleDriveSync: false,
  enableGithubSync: false,
  email: undefined,
}))

vi.mock('@overleaf/settings', () => ({ default: settings }))

vi.mock('@overleaf/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => {
  class MockObjectId {
    constructor(id) {
      this.id = id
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
    db: { users: { findOne: vi.fn(), updateOne: vi.fn() }, tokens: { findOne: vi.fn() } },
  }
})

vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: vi.fn() },
}))

vi.mock('../../../../../app/src/Features/Authentication/AuthenticationManager.mjs', () => ({
  default: {
    validatePassword: vi.fn(() => null),
    promises: { hashPassword: vi.fn() },
  },
}))

vi.mock('../../../../../app/src/Features/Authentication/HaveIBeenPwned.mjs', () => ({
  default: { promises: { checkPasswordForReuse: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/User/UserSessionsManager.mjs', () => ({
  default: { promises: { removeSessionsFromRedis: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: { promises: { addEntry: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/Security/OneTimeTokenHandler.mjs', () => ({
  default: {
    MAX_PEEKS: 4,
    promises: {
      getNewToken: vi.fn(),
      expireAllTokensForUser: vi.fn(),
    },
  },
}))

vi.mock('../../../../../app/src/Features/Email/EmailHandler.mjs', () => ({
  default: { promises: { sendEmail: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/Subscription/FeaturesUpdater.mjs', () => ({
  default: { promises: { refreshFeatures: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/Subscription/UserFeaturesUpdater.mjs', () => ({
  default: { promises: { updateFeatures: vi.fn(), createFeaturesOverride: vi.fn() } },
}))

vi.mock('../../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs', () => ({
  default: { ensureUserIsSiteAdmin: vi.fn() },
}))

vi.mock('../../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs', () => ({
  default: { isLinked: vi.fn(), unlinkAccount: vi.fn() },
}))

vi.mock('../../../../github-sync/app/src/GitHubCredentialsManager.mjs', () => ({
  default: { promises: { hasAccess: vi.fn(async () => true) } },
}))


const { deleteCredentials, fireHook } = vi.hoisted(() => ({
  deleteCredentials: vi.fn(),
  fireHook: vi.fn(),
}))
const { providerCredentials } = vi.hoisted(() => ({
  providerCredentials: vi.fn(async () => ({ deleteCredentials })),
}))
vi.mock('../../../app/src/AdminUserProviders.mjs', () => ({ providerCredentials }))
vi.mock('../../../../../app/src/infrastructure/Modules.mjs', () => ({
  default: { promises: { hooks: { fire: fireHook } } },
}))

const USER_ID = '507f1f77bcf86cd799439011'
const ADMIN_ID = '507f1f77bcf86cd799439099'
const ACTIVATION_TTL_S = 7 * 24 * 60 * 60

describe('AdminUserCredentials', () => {
  let req
  let res

  beforeEach(() => {
    vi.clearAllMocks()
    settings.enableGoogleDriveSync = false
    settings.enableGithubSync = false
    settings.email = undefined
    SessionManager.getLoggedInUserId.mockReturnValue(ADMIN_ID)
    req = {
      params: { userId: USER_ID },
      body: {},
      session: {},
      sessionID: 'admin-session',
      ip: '10.0.0.1',
    }
    res = {
      status: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    }
    db.users.findOne.mockResolvedValue(null)
    db.users.updateOne.mockResolvedValue({ matchedCount: 1 })
    OneTimeTokenHandler.promises.getNewToken.mockResolvedValue('tok')
    UserAuditLogHandler.promises.addEntry.mockResolvedValue({})
    FeaturesUpdater.promises.refreshFeatures.mockResolvedValue({})
    GoogleDriveOAuthManager.isLinked.mockResolvedValue({ isLinked: false })
  })

  function userWith(doc) {
    db.users.findOne.mockResolvedValue(doc)
  }

  function sentStatus() {
    return res.status.mock.calls[0]?.[0]
  }

  function sentBody() {
    return res.json.mock.calls[0]?.[0]
  }

  describe('setFeatures', () => {
    it('refuses an invalid user id', async () => {
      req.params.userId = 'nope'
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBe(400)
      expect(sentBody()).toEqual({ error: 'invalid_user_id' })
    })

    it('changes the own account and logs it', async () => {
      req.params.userId = ADMIN_ID
      req.body = { ai: false }
      userWith({ _id: ADMIN_ID })
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentBody().success).toBe(true)
      expect(db.users.updateOne).toHaveBeenCalled()
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.anything(), 'admin-update-features', ADMIN_ID, '10.0.0.1', { ai: false }
      )
    })

    it.each([
      [{ collaborators: 0 }, 'invalid_collaborators'],
      [{ collaborators: 1.5 }, 'invalid_collaborators'],
      [{ collaborators: '5' }, 'invalid_collaborators'],
      [{ compileTimeout: 0 }, 'invalid_compile_timeout'],
      [{ compileTimeout: 601 }, 'invalid_compile_timeout'],
      [{ templateStorage: 0 }, 'invalid_template_storage'],
      [{ templateStorage: 10241 }, 'invalid_template_storage'],
      [{ templateStorage: '50' }, 'invalid_template_storage'],
      [{ trackChanges: 'true' }, 'invalid_features'],
      [{ githubSync: 'false' }, 'invalid_features'],
      [{ unknownKey: true }, 'invalid_features'],
    ])('refuses %j with %s', async (body, error) => {
      req.body = body
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBe(400)
      expect(sentBody()).toEqual({ error })
      expect(db.users.updateOne).not.toHaveBeenCalled()
    })

    it('returns 404 for an unknown user', async () => {
      req.body = { ai: false }
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBe(404)
      expect(sentBody()).toEqual({ error: 'user_not_found' })
    })

    it('saves the override, refreshes features, audits and responds', async () => {
      req.body = { collaborators: -1, gitBridge: null, ai: false }
      db.users.findOne.mockImplementation(async (query, { projection }) => {
        // one read after the write: the features and what the admin set
        if (projection.features && projection.featuresOverrides) {
          return {
            features: { collaborators: -1 },
            featuresOverrides: [
              { note: 'admin-panel', features: { collaborators: -1, ai: false } },
            ],
          }
        }
        return { _id: query._id }
      })

      await AdminUserCredentialsController.setFeatures(req, res)

      expect(db.users.updateOne).toHaveBeenCalledWith(
        { _id: expect.objectContaining({ id: USER_ID }), 'featuresOverrides.note': 'admin-panel' },
        {
          $set: {
            'featuresOverrides.$.features.collaborators': -1,
            'featuresOverrides.$.features.ai': false,
          },
          $unset: { 'featuresOverrides.$.features.gitBridge': '' },
        }
      )
      expect(FeaturesUpdater.promises.refreshFeatures).toHaveBeenCalledWith(
        USER_ID,
        'admin-features-change'
      )
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.objectContaining({ id: USER_ID }),
        'admin-update-features',
        ADMIN_ID,
        '10.0.0.1',
        { collaborators: -1, gitBridge: null, ai: false }
      )
      expect(sentBody()).toEqual({
        success: true,
        features: { collaborators: -1, crossReferences: true, symbolPalette: true, ai: false },
        adminFeatures: { collaborators: -1, ai: false },
      })
      expect(GoogleDriveOAuthManager.unlinkAccount).not.toHaveBeenCalled()
      expect(db.users.findOne).toHaveBeenCalledTimes(2)
      expect(db.users.findOne.mock.invocationCallOrder[1]).toBeGreaterThan(
        FeaturesUpdater.promises.refreshFeatures.mock.invocationCallOrder[0]
      )
    })

    it.each([
      ['gitlabSync', 'enableGitlabSync'], ['giteaSync', 'enableGiteaSync'],
      ['dropboxSync', 'enableDropboxSync'], ['nextcloudSync', 'enableNextcloudSync'],
    ])('gates and saves %s overrides', async (key, flag) => {
      req.body = { [key]: false }
      settings[flag] = false
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBe(400)
      res.status.mockClear()
      res.json.mockClear()
      settings[flag] = true
      try {
        userWith({ _id: 'x', features: {}, featuresOverrides: [{ note: 'admin-panel', features: { [key]: false } }] })
        await AdminUserCredentialsController.setFeatures(req, res)
        expect(sentStatus()).toBeUndefined()
        expect(sentBody().features[key]).toBe(false)
        // turned off: the linked account is unlinked, as the user's unlink does
        expect(deleteCredentials).toHaveBeenCalledWith(USER_ID)
      } finally {
        settings[flag] = false
      }
    })

    it('gates the current page compile override on the site flag and saves it', async () => {
      req.body = { currentPageCompile: false }
      settings.enableCurrentPageCompile = false
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBe(400)
      expect(db.users.updateOne).not.toHaveBeenCalled()
      res.status.mockClear()
      res.json.mockClear()
      settings.enableCurrentPageCompile = true
      try {
        userWith({ _id: USER_ID, features: {}, featuresOverrides: [{ note: 'admin-panel', features: { currentPageCompile: false } }] })
        await AdminUserCredentialsController.setFeatures(req, res)
        expect(sentStatus()).toBeUndefined()
        expect(sentBody().features.currentPageCompile).toBe(false)
        expect(db.users.updateOne.mock.calls[0][1].$set).toEqual({
          'featuresOverrides.$.features.currentPageCompile': false,
        })
      } finally {
        settings.enableCurrentPageCompile = false
      }
    })

    it('saves the cross-references override, which has no site flag', async () => {
      req.body = { crossReferences: false }
      userWith({ _id: USER_ID, features: {}, featuresOverrides: [{ note: 'admin-panel', features: { crossReferences: false } }] })
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBeUndefined()
      expect(sentBody().features.crossReferences).toBe(false)
      expect(db.users.updateOne.mock.calls[0][1].$set).toEqual({
        'featuresOverrides.$.features.crossReferences': false,
      })
    })

    it('gates the PhiTeX override on the site setting', async () => {
      req.body = { phitex: true }
      const original = settings.safeCompilers
      settings.safeCompilers = ['pdflatex']
      try {
        await AdminUserCredentialsController.setFeatures(req, res)
        expect(sentStatus()).toBe(400)
        expect(db.users.updateOne).not.toHaveBeenCalled()
        res.status.mockClear()
        res.json.mockClear()
        settings.safeCompilers = ['pdflatex', 'phitex']
        userWith({ _id: USER_ID, features: {}, featuresOverrides: [{ note: 'admin-panel', features: { phitex: true } }] })
        await AdminUserCredentialsController.setFeatures(req, res)
        expect(sentStatus()).toBeUndefined()
        expect(sentBody().features.phitex).toBe(true)
      } finally {
        settings.safeCompilers = original
      }
    })

    it('gates the Typst override on the site setting', async () => {
      req.body = { typst: false }
      const original = settings.safeCompilers
      settings.safeCompilers = ['pdflatex']
      try {
        await AdminUserCredentialsController.setFeatures(req, res)
        expect(sentStatus()).toBe(400)
        expect(db.users.updateOne).not.toHaveBeenCalled()
        res.status.mockClear()
        res.json.mockClear()
        settings.safeCompilers = ['pdflatex', 'typst']
        userWith({ _id: USER_ID, features: {}, featuresOverrides: [{ note: 'admin-panel', features: { typst: false } }] })
        await AdminUserCredentialsController.setFeatures(req, res)
        expect(sentStatus()).toBeUndefined()
        expect(sentBody().features.typst).toBe(false)
      } finally {
        settings.safeCompilers = original
      }
    })

    it.each([false, true])('answers with the offline editing switch %s, not the stored value', async offlineMode => {
      req.body = { offlineMode }
      userWith({
        _id: USER_ID,
        features: { offlineMode: !offlineMode },
        featuresOverrides: [{ note: 'admin-panel', features: { offlineMode } }],
      })
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBeUndefined()
      expect(sentBody().features.offlineMode).toBe(offlineMode)
    })

    it('fires core removeGithub when GitHub Sync is turned off', async () => {
      settings.enableGithubSync = true
      req.body = { githubSync: false }
      userWith({ _id: USER_ID, features: {}, featuresOverrides: [] })
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(fireHook).toHaveBeenCalledWith('removeGithub', USER_ID)
    })

    it('gates the MCP override on the site flag and returns effective access', async () => {
      req.body = { mcp: false }
      settings.enableMcp = false
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBe(400)
      res.status.mockClear()
      res.json.mockClear()
      settings.enableMcp = true
      settings.enableGitBridge = true
      try {
        userWith({ _id: USER_ID, features: {}, featuresOverrides: [] })
        await AdminUserCredentialsController.setFeatures(req, res)
        expect(sentStatus()).toBeUndefined()
        expect(sentBody().features).toMatchObject({ mcp: true, gitBridge: true })
      } finally {
        settings.enableMcp = false
        settings.enableGitBridge = false
      }
    })

    it('rejects a GitHub override when the module is disabled', async () => {
      req.body = { githubSync: true }
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBe(400)
      expect(db.users.updateOne).not.toHaveBeenCalled()
    })

    it.each([true, false, null])('persists GitHub override %s and returns effective access', async value => {
      settings.enableGithubSync = true
      req.body = { githubSync: value }
      userWith({ _id: USER_ID, features: {}, featuresOverrides: [] })
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentBody().features.githubSync).toBe(true)
      const update = db.users.updateOne.mock.calls[0][1]
      expect(value === null ? update.$unset : update.$set).toEqual({
        'featuresOverrides.$.features.githubSync': value === null ? '' : value,
      })
    })

    it('unlinks Google Drive through its provider when it is turned off', async () => {
      settings.enableGoogleDriveSync = true
      req.body = { googleDrive: false }
      userWith({ _id: 'x', features: {}, featuresOverrides: [] })

      await AdminUserCredentialsController.setFeatures(req, res)

      expect(providerCredentials).toHaveBeenCalledWith('googleDrive')
      expect(deleteCredentials).toHaveBeenCalledWith(USER_ID)
      expect(sentStatus()).toBeUndefined()
    })

    it('refuses a Google Drive change when the module is off', async () => {
      req.body = { googleDrive: false }
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBe(400)
      expect(sentBody()).toEqual({ error: 'invalid_features' })
      expect(deleteCredentials).not.toHaveBeenCalled()
    })

    it('returns 500 when the save fails', async () => {
      userWith({ _id: new ObjectId(USER_ID) })
      req.body = { ai: true }
      db.users.updateOne.mockRejectedValue(new Error('db down'))
      await AdminUserCredentialsController.setFeatures(req, res)
      expect(sentStatus()).toBe(500)
      expect(sentBody()).toEqual({ error: 'failed_to_update_features' })
    })
  })

  describe('setPassword', () => {
    beforeEach(() => {
      userWith({ _id: new ObjectId(USER_ID), email: 'a@example.com', hashedPassword: 'old' })
      AuthenticationManager.promises.hashPassword.mockResolvedValue('new-hash')
      HaveIBeenPwned.promises.checkPasswordForReuse.mockResolvedValue(false)
    })

    it('refuses a non-string password', async () => {
      req.body = { password: 123 }
      await AdminUserCredentialsController.setPassword(req, res)
      expect(sentStatus()).toBe(400)
      expect(sentBody()).toEqual({ error: 'invalid_password' })
    })

    it('returns 404 for an unknown user', async () => {
      userWith(null)
      req.body = { password: 'correct horse battery' }
      await AdminUserCredentialsController.setPassword(req, res)
      expect(sentStatus()).toBe(404)
    })

    it('refuses an SSO-only account', async () => {
      userWith({ _id: USER_ID, email: 'a@example.com' })
      req.body = { password: 'correct horse battery' }
      await AdminUserCredentialsController.setPassword(req, res)
      expect(sentBody()).toEqual({ error: 'sso_only_account' })
    })

    it('maps a validation failure to password_<code>', async () => {
      AuthenticationManager.validatePassword.mockReturnValueOnce({
        info: { code: 'too_short' },
      })
      req.body = { password: 'short' }
      await AdminUserCredentialsController.setPassword(req, res)
      expect(sentStatus()).toBe(400)
      expect(sentBody()).toEqual({ error: 'password_too_short' })
      expect(db.users.updateOne).not.toHaveBeenCalled()
    })

    it('refuses a password found in breaches', async () => {
      HaveIBeenPwned.promises.checkPasswordForReuse.mockResolvedValue(true)
      req.body = { password: 'password12345' }
      await AdminUserCredentialsController.setPassword(req, res)
      expect(sentBody()).toEqual({ error: 'password_too_common' })
      expect(db.users.updateOne).not.toHaveBeenCalled()
    })

    it('continues when the breach lookup fails', async () => {
      HaveIBeenPwned.promises.checkPasswordForReuse.mockRejectedValue(
        new Error('offline')
      )
      req.body = { password: 'correct horse battery' }
      await AdminUserCredentialsController.setPassword(req, res)
      expect(sentBody()).toEqual({ success: true })
    })

    it('sets the hash, signs the user out everywhere, expires reset tokens, audits', async () => {
      req.body = { password: 'correct horse battery' }
      await AdminUserCredentialsController.setPassword(req, res)

      expect(AuthenticationManager.promises.hashPassword).toHaveBeenCalledWith(
        'correct horse battery'
      )
      expect(db.users.updateOne).toHaveBeenCalledWith(
        { _id: expect.objectContaining({ id: USER_ID }) },
        { $set: { hashedPassword: 'new-hash' }, $unset: { password: '' } }
      )
      expect(UserSessionsManager.promises.removeSessionsFromRedis).toHaveBeenCalledWith(
        { _id: expect.objectContaining({ id: USER_ID }) },
        undefined
      )
      expect(OneTimeTokenHandler.promises.expireAllTokensForUser).toHaveBeenCalledWith(
        USER_ID,
        'password'
      )
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.objectContaining({ id: USER_ID }),
        'admin-set-password',
        ADMIN_ID,
        '10.0.0.1',
        { isSelf: false }
      )
      expect(sentBody()).toEqual({ success: true })
    })

    it('keeps the admin own session when changing their own password', async () => {
      req.params.userId = ADMIN_ID
      userWith({ _id: new ObjectId(ADMIN_ID), email: 'admin@example.com', hashedPassword: 'h' })
      req.body = { password: 'correct horse battery' }
      await AdminUserCredentialsController.setPassword(req, res)
      expect(UserSessionsManager.promises.removeSessionsFromRedis).toHaveBeenCalledWith(
        { _id: expect.objectContaining({ id: ADMIN_ID }) },
        'admin-session'
      )
    })
  })

  describe('sendActivation', () => {
    const waiting = {
      _id: new ObjectId(USER_ID),
      email: 'new@example.com',
      loginCount: 0,
      hashedPassword: 'h',
    }

    it('refuses to send activation to the caller', async () => {
      req.params.userId = ADMIN_ID
      await AdminUserCredentialsController.sendActivation(req, res)
      expect(sentStatus()).toBe(400)
      expect(sentBody()).toEqual({ error: 'cannot_change_own_account' })
      expect(OneTimeTokenHandler.promises.getNewToken).not.toHaveBeenCalled()
    })

    it('refuses a non-local account', async () => {
      userWith({ ...waiting, hashedPassword: undefined })
      await AdminUserCredentialsController.sendActivation(req, res)
      expect(sentBody()).toEqual({ error: 'not_awaiting_activation' })
    })

    it('refuses an account that is not awaiting activation', async () => {
      userWith({ ...waiting, loginCount: 2 })
      await AdminUserCredentialsController.sendActivation(req, res)
      expect(sentStatus()).toBe(400)
      expect(sentBody()).toEqual({ error: 'not_awaiting_activation' })
    })

    it('refuses a suspended account', async () => {
      userWith({ ...waiting, suspended: true })
      await AdminUserCredentialsController.sendActivation(req, res)
      expect(sentBody()).toEqual({ error: 'not_awaiting_activation' })
    })

    it('returns the link with emailSent false when mail is not configured', async () => {
      userWith(waiting)
      await AdminUserCredentialsController.sendActivation(req, res)

      expect(OneTimeTokenHandler.promises.getNewToken).toHaveBeenCalledWith(
        'password',
        { user_id: USER_ID, email: 'new@example.com', purpose: 'admin-activation' },
        { expiresIn: ACTIVATION_TTL_S }
      )
      expect(EmailHandler.promises.sendEmail).not.toHaveBeenCalled()
      expect(sentBody()).toEqual({
        success: true,
        emailSent: false,
        link: `https://overleaf.example.com/user/activate?token=tok&user_id=${USER_ID}`,
        expiresAt: expect.any(String),
      })
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(
        expect.objectContaining({ id: USER_ID }),
        'admin-send-activation',
        ADMIN_ID,
        '10.0.0.1',
        { emailSent: false }
      )
    })

    it('emails the registered template when mail is configured', async () => {
      settings.email = { parameters: {} }
      userWith(waiting)
      await AdminUserCredentialsController.sendActivation(req, res)

      expect(EmailHandler.promises.sendEmail).toHaveBeenCalledWith('registered', {
        to: 'new@example.com',
        setNewPasswordUrl: `https://overleaf.example.com/user/activate?token=tok&user_id=${USER_ID}`,
      })
      expect(sentBody().emailSent).toBe(true)
    })

    it('reports emailSent false when the email fails, and still returns the link', async () => {
      settings.email = { parameters: {} }
      EmailHandler.promises.sendEmail.mockRejectedValue(new Error('smtp'))
      userWith(waiting)
      await AdminUserCredentialsController.sendActivation(req, res)
      expect(sentStatus()).toBeUndefined()
      expect(sentBody().emailSent).toBe(false)
      expect(sentBody().link).toContain('/user/activate?token=tok')
    })
  })

  describe('getActivationLink', () => {
    const waiting = { _id: new ObjectId(USER_ID), email: 'new@example.com', loginCount: 0, hashedPassword: 'h' }

    it('retrieves only a valid marked token for the exact account without issuing a token', async () => {
      userWith(waiting)
      const expiresAt = new Date('2030-01-01T00:00:00Z')
      db.tokens.findOne.mockResolvedValueOnce({ token: 'existing', expiresAt })
      await AdminUserCredentialsController.getActivationLink(req, res)
      expect(db.tokens.findOne).toHaveBeenCalledWith({
        use: 'password', 'data.user_id': USER_ID, 'data.email': waiting.email,
        'data.purpose': 'admin-activation', expiresAt: { $gt: expect.any(Date) },
        usedAt: { $exists: false }, peekCount: { $not: { $gte: 4 } },
      }, expect.objectContaining({ sort: { createdAt: -1 } }))
      expect(sentBody()).toEqual({ link: `https://overleaf.example.com/user/activate?token=existing&user_id=${USER_ID}`, expiresAt: expiresAt.toISOString() })
      expect(OneTimeTokenHandler.promises.getNewToken).not.toHaveBeenCalled()
      expect(UserAuditLogHandler.promises.addEntry).toHaveBeenCalledWith(waiting._id, 'admin-view-activation-link', ADMIN_ID, '10.0.0.1', {})
      expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store')
    })

    it('does not expose a legacy or otherwise unavailable token', async () => {
      userWith(waiting)
      db.tokens.findOne.mockResolvedValueOnce(null)
      await AdminUserCredentialsController.getActivationLink(req, res)
      expect(sentStatus()).toBe(404)
      expect(sentBody()).toEqual({ error: 'activation_link_not_found' })
    })

    it.each([{ ...waiting, loginCount: 1 }, { ...waiting, suspended: true }, { ...waiting, hashedPassword: null }])('rejects ineligible accounts', async user => {
      userWith(user)
      await AdminUserCredentialsController.getActivationLink(req, res)
      expect(sentBody()).toEqual({ error: 'not_awaiting_activation' })
      expect(db.tokens.findOne).not.toHaveBeenCalled()
    })

    it('rejects the caller', async () => {
      req.params.userId = ADMIN_ID
      await AdminUserCredentialsController.getActivationLink(req, res)
      expect(sentBody()).toEqual({ error: 'cannot_change_own_account' })
      expect(db.tokens.findOne).not.toHaveBeenCalled()
    })
  })

  describe('sendPasswordReset', () => {
    const active = {
      _id: new ObjectId(USER_ID),
      email: 'user@example.com',
      loginCount: 4,
      hashedPassword: 'h',
    }

    it('refuses the own account', async () => {
      req.params.userId = ADMIN_ID
      await AdminUserCredentialsController.sendPasswordReset(req, res)
      expect(sentBody()).toEqual({ error: 'cannot_reset_own_password' })
    })

    it('refuses an account that has never logged in', async () => {
      userWith({ ...active, loginCount: 0 })
      await AdminUserCredentialsController.sendPasswordReset(req, res)
      expect(sentStatus()).toBe(400)
      expect(sentBody()).toEqual({ error: 'not_eligible_for_reset' })
    })

    it('makes a one-hour reset link and emails the reset template', async () => {
      settings.email = { parameters: {} }
      userWith(active)
      await AdminUserCredentialsController.sendPasswordReset(req, res)

      expect(OneTimeTokenHandler.promises.getNewToken).toHaveBeenCalledWith(
        'password',
        { user_id: USER_ID, email: 'user@example.com' },
        { expiresIn: 60 * 60 }
      )
      const link =
        'https://overleaf.example.com/user/password/set?passwordResetToken=tok&email=user%40example.com'
      expect(EmailHandler.promises.sendEmail).toHaveBeenCalledWith(
        'passwordResetRequested',
        { to: 'user@example.com', setNewPasswordUrl: link }
      )
      expect(sentBody()).toEqual({
        success: true,
        emailSent: true,
        link,
        expiresAt: expect.any(String),
      })
    })
  })

  describe('batchSendActivation', () => {
    const OTHER_ID = '507f1f77bcf86cd799439012'
    const THIRD_ID = '507f1f77bcf86cd799439013'

    beforeEach(() => {
      settings.email = { parameters: {} }
      db.users.findOne.mockImplementation(async (query) => {
        const id = query._id.toString()
        if (id === USER_ID) {
          return { _id: USER_ID, email: 'a@example.com', loginCount: 0, hashedPassword: 'h' }
        }
        if (id === OTHER_ID) {
          return { _id: OTHER_ID, email: 'b@example.com', loginCount: 3, hashedPassword: 'h' }
        }
        return null
      })
    })

    it('refuses a missing or empty list', async () => {
      req.body = { userIds: [] }
      await AdminUserCredentialsController.batchSendActivation(req, res)
      expect(sentBody()).toEqual({ error: 'invalid_user_ids' })
    })

    it('rejects the caller in a batch', async () => {
      req.body = { userIds: [ADMIN_ID] }
      await AdminUserCredentialsController.batchSendActivation(req, res)
      expect(sentBody().failed).toEqual([{ userId: ADMIN_ID, reason: 'cannot_change_own_account' }])
      expect(OneTimeTokenHandler.promises.getNewToken).not.toHaveBeenCalled()
    })

    it('refuses more than 500 users', async () => {
      req.body = { userIds: new Array(501).fill(USER_ID) }
      await AdminUserCredentialsController.batchSendActivation(req, res)
      expect(sentBody()).toEqual({ error: 'too_many_users' })
    })

    it('sends to the eligible users and reports the rest with a reason', async () => {
      req.body = { userIds: [USER_ID, 'bad-id', THIRD_ID, OTHER_ID] }
      await AdminUserCredentialsController.batchSendActivation(req, res)

      expect(sentBody()).toEqual({
        success: true,
        sentCount: 1,
        links: [],
        failed: [
          { userId: 'bad-id', reason: 'invalid_user_id' },
          { userId: THIRD_ID, reason: 'user_not_found' },
          { userId: OTHER_ID, reason: 'not_awaiting_activation' },
        ],
      })
    })

    it('returns the activation link when mail is not configured', async () => {
      settings.email = undefined
      req.body = { userIds: [USER_ID] }
      await AdminUserCredentialsController.batchSendActivation(req, res)
      // no email went out, so the link is handed back rather than counted as failed
      expect(sentBody()).toEqual({
        success: true,
        sentCount: 0,
        links: [
          {
            userId: USER_ID,
            link: expect.stringContaining('/user/activate?token='),
            expiresAt: expect.any(String),
          },
        ],
        failed: [],
      })
    })
  })

  describe('routes', () => {
    it('registers the POST routes behind the rate limit and the site admin guard', () => {
      const original = UserFeaturesUpdater.promises.updateFeatures
      const webRouter = { post: vi.fn() }
      const rateLimit = vi.fn()

      AdminUserCredentialsRoutes.apply(webRouter, { rateLimit })

      const paths = webRouter.post.mock.calls.map(call => call[0])
      expect(paths).toEqual([
        '/admin/users/api/users/:userId/features',
        '/admin/users/api/users/:userId/password',
        '/admin/users/api/users/:userId/send-activation',
        '/admin/users/api/users/:userId/activation-link',
        '/admin/users/api/users/:userId/send-password-reset',
        '/admin/users/api/users/batch-send-activation',
      ])
      for (const call of webRouter.post.mock.calls) {
        expect(call[1]).toBe(rateLimit)
        expect(call[2]).toBe(AuthorizationMiddleware.ensureUserIsSiteAdmin)
      }
      // The refresh wrapper is installed on apply
      expect(UserFeaturesUpdater.promises.updateFeatures).not.toBe(original)
    })
  })
})
