import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import UserFeaturesUpdater from '../../../../../app/src/Features/Subscription/UserFeaturesUpdater.mjs'
import Settings from '@overleaf/settings'
import {
  effectiveImportExport,
  effectiveSyncFeatures,
  getAdminOverride,
  saveAdminOverride,
  installAdminFeaturesOnRefresh,
} from '../../../app/src/AdminUserFeatures.mjs'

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
    db: {
      users: {
        findOne: vi.fn(),
        updateOne: vi.fn(),
      },
    },
  }
})

vi.mock('../../../../../app/src/Features/Subscription/UserFeaturesUpdater.mjs', () => ({
  default: {
    promises: {
      updateFeatures: vi.fn(),
    },
  },
}))

const USER_ID = '507f1f77bcf86cd799439011'

describe('AdminUserFeatures', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('effectiveSyncFeatures', () => {
    it.each(['googleDrive', 'gitlabSync', 'giteaSync', 'dropboxSync', 'nextcloudSync'])(
      'honours site flag and override, on by default, for %s', async key => {
        const flags = { googleDrive: 'enableGoogleDriveSync', gitlabSync: 'enableGitlabSync', giteaSync: 'enableGiteaSync', dropboxSync: 'enableDropboxSync', nextcloudSync: 'enableNextcloudSync' }
        const flag = flags[key]
        const previous = Settings[flag]
        try {
          Settings[flag] = false
          expect((await effectiveSyncFeatures(USER_ID))[key]).toBeUndefined()
          Settings[flag] = true
          for (const value of [true, false]) {
            db.users.findOne.mockResolvedValue({ featuresOverrides: [{ note: 'admin-panel', features: { [key]: value } }] })
            expect((await effectiveSyncFeatures(USER_ID))[key]).toBe(value)
          }
          db.users.findOne.mockResolvedValue({ featuresOverrides: [] })
          expect((await effectiveSyncFeatures(USER_ID))[key]).toBe(true)
        } finally {
          Settings[flag] = previous
        }
      }
    )
  })

  describe('getAdminOverride', () => {
    it('reads the admin-panel entry of a user id', async () => {
      db.users.findOne.mockResolvedValue({
        featuresOverrides: [
          { note: 'other', features: { collaborators: 99 } },
          { note: 'admin-panel', features: { collaborators: 5, ai: false } },
        ],
      })

      expect(await getAdminOverride(USER_ID)).toEqual({
        collaborators: 5,
        ai: false,
      })
      expect(db.users.findOne).toHaveBeenCalledTimes(1)
    })

    it('reads a user document without querying', async () => {
      const override = await getAdminOverride({
        featuresOverrides: [
          { note: 'admin-panel', features: { googleDrive: false } },
        ],
      })

      expect(override).toEqual({ googleDrive: false })
      expect(db.users.findOne).not.toHaveBeenCalled()
    })

    it('returns an empty object when the account has no admin override', async () => {
      db.users.findOne.mockResolvedValue({ featuresOverrides: [] })

      expect(await getAdminOverride(USER_ID)).toEqual({})
    })
  })

  describe('saveAdminOverride', () => {
    it('sets the given keys and removes the null ones on the admin entry', async () => {
      db.users.updateOne.mockResolvedValue({ matchedCount: 1 })

      await saveAdminOverride(USER_ID, { collaborators: 5, googleDrive: null })

      expect(db.users.updateOne).toHaveBeenCalledTimes(1)
      expect(db.users.updateOne).toHaveBeenCalledWith(
        { _id: expect.objectContaining({ id: USER_ID }), 'featuresOverrides.note': 'admin-panel' },
        {
          $set: { 'featuresOverrides.$.features.collaborators': 5 },
          $unset: { 'featuresOverrides.$.features.googleDrive': '' },
        }
      )
    })

    it('pushes a new admin entry when the account has none yet', async () => {
      db.users.updateOne
        .mockResolvedValueOnce({ matchedCount: 0 })
        .mockResolvedValueOnce({ matchedCount: 1 })

      await saveAdminOverride(USER_ID, { ai: false })

      expect(db.users.updateOne).toHaveBeenLastCalledWith(
        { _id: expect.objectContaining({ id: USER_ID }) },
        {
          $push: {
            featuresOverrides: {
              createdAt: expect.any(Date),
              note: 'admin-panel',
              features: { ai: false },
            },
          },
        }
      )
    })

    it('writes nothing when only removals are asked for and there is no entry', async () => {
      db.users.updateOne.mockResolvedValue({ matchedCount: 0 })

      await saveAdminOverride(USER_ID, { trackChanges: null })

      expect(db.users.updateOne).toHaveBeenCalledTimes(1)
    })
  })

  describe('effectiveImportExport', () => {
    const original = {
      enablePandocConversions: Settings.enablePandocConversions,
      enableBulkImport: Settings.enableBulkImport,
      enablePythonRunner: Settings.enablePythonRunner,
    }
    afterEach(() => Object.assign(Settings, original))

    it('reports only the features that are on site-wide', async () => {
      db.users.findOne.mockResolvedValue({ featuresOverrides: [] })
      Settings.enablePandocConversions = false
      Settings.enableBulkImport = false
      Settings.enablePythonRunner = false
      expect(await effectiveImportExport(USER_ID)).toEqual({})

      Settings.enablePandocConversions = true
      Settings.enableBulkImport = true
      Settings.enablePythonRunner = true
      expect(await effectiveImportExport(USER_ID)).toEqual({
        pandocConversions: true,
        bulkImport: true,
        pythonRunner: true,
      })
    })

    it('follows the admin override', async () => {
      Settings.enablePandocConversions = true
      Settings.enableBulkImport = true
      Settings.enablePythonRunner = true
      db.users.findOne.mockResolvedValue({
        featuresOverrides: [
          {
            note: 'admin-panel',
            features: {
              pandocConversions: false,
              bulkImport: false,
              pythonRunner: false,
            },
          },
        ],
      })
      expect(await effectiveImportExport(USER_ID)).toEqual({
        pandocConversions: false,
        bulkImport: false,
        pythonRunner: false,
      })
    })
  })

  describe('installAdminFeaturesOnRefresh', () => {
    it('applies the admin core values last and passes every other argument on', async () => {
      const original = UserFeaturesUpdater.promises.updateFeatures
      original.mockResolvedValue({ features: {}, featuresChanged: true })
      db.users.findOne.mockResolvedValue({
        featuresOverrides: [
          {
            note: 'admin-panel',
            features: { collaborators: 3, ai: true, googleDrive: false },
          },
        ],
      })

      installAdminFeaturesOnRefresh()
      installAdminFeaturesOnRefresh()
      await UserFeaturesUpdater.promises.updateFeatures(
        USER_ID,
        { collaborators: 10, trackChanges: true },
        { extra: 'x' }
      )

      // Installed once: one override read for one call
      expect(db.users.findOne).toHaveBeenCalledTimes(1)
      expect(original).toHaveBeenCalledWith(
        USER_ID,
        { collaborators: 3, trackChanges: true },
        { extra: 'x' }
      )
    })
  })
})
