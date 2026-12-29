import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'
import {
  effectiveFeatures,
  getAdminOverride,
} from '../../../app/src/AdminUserFeatures.mjs'
import { TOOL_GROUP_KEYS } from '../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'
import { hasAccess as hasPandocAccess } from '../../../../pandoc-conversions/app/src/PandocAccess.mjs'
import { hasAccess as hasBulkImportAccess } from '../../../../bulk-import/app/src/BulkImportAccess.mjs'
import { hasAccess as hasPythonAccess } from '../../../../python-runner/app/src/PythonRunnerAccess.mjs'
import { hasAccess as hasCrossReferences } from '../../../../cross-references/app/src/CrossReferencesAccess.mjs'
import { hasCurrentPageCompileAccess } from '../../../../../app/src/Features/Compile/CurrentPageCompileAccess.mjs'
import { hasPhitexAccess } from '../../../../../app/src/Features/Compile/PhitexAccess.mjs'
import { getAccess as getReferencesAccess } from '../../../../references/app/src/ReferencesAccess.mjs'

const findUser = vi.hoisted(() => vi.fn())

vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  ObjectId: class {
    constructor(id) {
      this.id = id
    }
  },
  db: { users: { findOne: findUser } },
}))
vi.mock(
  '../../../../../app/src/Features/Subscription/UserFeaturesUpdater.mjs',
  () => ({ default: { promises: { updateFeatures: vi.fn() } } })
)

const USER_ID = '507f1f77bcf86cd799439011'
const FLAGS = [
  'enableGithubSync',
  'enableGoogleDriveSync',
  'enableGitlabSync',
  'enableGiteaSync',
  'enableDropboxSync',
  'enableNextcloudSync',
  'enablePandocConversions',
  'enableBulkImport',
  'enablePythonRunner',
  'enableCurrentPageCompile',
  'enableReferences',
  'enableGitBridge',
  'enableMcp',
  'enableCollaboration',
  'enableTemplateGallery',
]
const KEYS = [
  'githubSync',
  'googleDrive',
  'gitlabSync',
  'giteaSync',
  'dropboxSync',
  'nextcloudSync',
  'pandocConversions',
  'bulkImport',
  'pythonRunner',
  'crossReferences',
  'currentPageCompile',
  'phitex',
  'typst',
  'gitBridge',
  'mcp',
  ...TOOL_GROUP_KEYS,
  'symbolPalette',
  'ai',
  'templatePublishing',
  'accountLinking',
  'library',
]

describe('effectiveFeatures', () => {
  const original = Object.fromEntries(
    [...FLAGS, 'references', 'aiAssist', 'safeCompilers'].map(k => [k, Settings[k]])
  )
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => Object.assign(Settings, original))

  function setUp({ override, siteWide = true } = {}) {
    for (const flag of FLAGS) Settings[flag] = siteWide
    Settings.aiAssist = { enabled: siteWide, webToolsEnabled: siteWide }
    Settings.safeCompilers = siteWide ? ['pdflatex', 'phitex', 'typst'] : ['pdflatex']
    Settings.references = { zotero: { clientKey: 'k', clientSecret: 's' } }
    const user = {
      featuresOverrides:
        override === undefined
          ? []
          : [
              {
                note: 'admin-panel',
                features: Object.fromEntries(KEYS.map(key => [key, override])),
              },
            ],
    }
    findUser.mockResolvedValue(user)
    return user
  }

  it.each([undefined, null, true, false])(
    'agrees with the gates for admin switch %s',
    async override => {
      const user = setUp({ override })
      const on = override !== false
      const { accountLinking, library } = await getReferencesAccess(USER_ID)

      const features = await effectiveFeatures(
        USER_ID,
        await getAdminOverride(user)
      )

      expect(features).toMatchObject({
        githubSync: on,
        googleDrive: on,
        gitlabSync: on,
        giteaSync: on,
        dropboxSync: on,
        nextcloudSync: on,
        pandocConversions: await hasPandocAccess(USER_ID),
        bulkImport: await hasBulkImportAccess(USER_ID),
        pythonRunner: await hasPythonAccess(USER_ID),
        crossReferences: await hasCrossReferences(USER_ID),
        currentPageCompile: await hasCurrentPageCompileAccess(USER_ID),
        phitex: await hasPhitexAccess(USER_ID),
        typst: on,
        gitBridge: on,
        mcp: on,
        ...Object.fromEntries(TOOL_GROUP_KEYS.map(key => [key, on])),
        symbolPalette: on,
        ai: on,
        templatePublishing: on,
        accountLinking,
        library,
      })
    }
  )

  it('has no template storage limit unless an admin set one', async () => {
    setUp()
    expect((await effectiveFeatures(USER_ID, {})).templateStorage).toBe(undefined)
    expect(
      (await effectiveFeatures(USER_ID, { templateStorage: 50 })).templateStorage
    ).toBe(50)
    Settings.enableTemplateGallery = false
    expect(
      (await effectiveFeatures(USER_ID, { templateStorage: 50 })).templateStorage
    ).toBe(undefined)
  })

  it('reports only the tool groups the site offers', async () => {
    setUp()
    Settings.enableMcp = false
    Settings.aiAssist = { enabled: true, webToolsEnabled: false }
    let features = await effectiveFeatures(USER_ID, {})
    expect(TOOL_GROUP_KEYS.filter(key => features[key] === undefined)).toEqual([
      'webTools', 'projectTools', 'tagTools',
    ])
    Settings.enableMcp = true
    Settings.aiAssist = undefined
    features = await effectiveFeatures(USER_ID, {})
    expect(TOOL_GROUP_KEYS.filter(key => features[key] === undefined)).toEqual([
      'webTools', 'connectorTools',
    ])
  })

  it('reports a tool group as off when nothing the account may use offers it', async () => {
    setUp()
    const off = async overrides => {
      const features = await effectiveFeatures(USER_ID, overrides)
      return TOOL_GROUP_KEYS.filter(key => features[key] === false)
    }
    expect(await off({})).toEqual([])
    expect(await off({ ai: false })).toEqual(['webTools', 'connectorTools'])
    expect(await off({ mcp: false })).toEqual(['projectTools', 'tagTools'])
    expect(await off({ ai: false, mcp: false })).toEqual(TOOL_GROUP_KEYS)
    Settings.enableMcp = false
    expect(await off({ ai: false })).toEqual(
      TOOL_GROUP_KEYS.filter(key => !['projectTools', 'tagTools'].includes(key))
    )
  })

  it('reports offline editing only when an admin switched it', async () => {
    setUp()
    expect(await effectiveFeatures(USER_ID, {})).not.toHaveProperty('offlineMode')
    for (const offlineMode of [true, false]) {
      expect(await effectiveFeatures(USER_ID, { offlineMode })).toMatchObject({ offlineMode })
    }
  })

  it('reports only what is on site-wide', async () => {
    setUp({ override: true, siteWide: false })
    expect(await effectiveFeatures(USER_ID, {})).toEqual({
      crossReferences: true,
      symbolPalette: true,
      ai: true,
    })
  })

  it('reads the override only for References', async () => {
    setUp()
    await effectiveFeatures(USER_ID, {})
    expect(findUser).toHaveBeenCalledTimes(1)
  })
})
