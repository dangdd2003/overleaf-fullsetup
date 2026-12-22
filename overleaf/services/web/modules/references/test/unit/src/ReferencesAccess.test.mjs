import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'
import { getAdminOverride } from '../../../../admin-user-management/app/src/AdminUserFeatures.mjs'
import {
  getAccess,
  isProviderConfigured,
} from '../../../app/src/ReferencesAccess.mjs'

vi.mock(
  '../../../../admin-user-management/app/src/AdminUserFeatures.mjs',
  () => ({
    REFERENCES_KEYS: [
      'accountLinking',
      'library',
      'librarySync',
      'linkedBibFiles',
      'citeAutocomplete',
      'referencePicker',
      'liveReferenceSearch',
      'visualBibEditor',
    ],
    getAdminOverride: vi.fn(),
  })
)

const USER_ID = '507f1f77bcf86cd799439011'
const MB = 1024 * 1024

describe('ReferencesAccess', () => {
  const original = {
    enableReferences: Settings.enableReferences,
    references: Settings.references,
  }

  beforeEach(() => {
    Settings.enableReferences = true
    Settings.references = {
      zotero: { clientKey: 'key', clientSecret: 'secret' },
      mendeley: { clientId: '', clientSecret: '' },
    }
    getAdminOverride.mockResolvedValue({})
  })

  afterEach(() => Object.assign(Settings, original))

  it('hides a provider that has no keys', async () => {
    expect(isProviderConfigured('zotero')).toBe(true)
    expect(isProviderConfigured('mendeley')).toBe(false)
    expect((await getAccess(USER_ID)).providers).toEqual({
      zotero: true,
      mendeley: false,
    })
  })

  it('gives every account everything, without a Library limit', async () => {
    expect(await getAccess(USER_ID)).toMatchObject({
      accountLinking: true,
      library: true,
      librarySync: true,
      linkedBibFiles: true,
      citeAutocomplete: true,
      referencePicker: true,
      liveReferenceSearch: true,
      visualBibEditor: true,
      librarySizeBytes: Infinity,
    })
  })

  it('applies the site-wide Library limit', async () => {
    Settings.references.librarySizeBytes = 5 * MB
    expect((await getAccess(USER_ID)).librarySizeBytes).toBe(5 * MB)
  })

  it('lets the admin switch a feature off for one account', async () => {
    getAdminOverride.mockResolvedValue({
      liveReferenceSearch: true,
      visualBibEditor: false,
    })
    const access = await getAccess(USER_ID)
    expect(access.liveReferenceSearch).toBe(true)
    expect(access.visualBibEditor).toBe(false)
  })

  it('turns off what needs a linked account along with account linking', async () => {
    getAdminOverride.mockResolvedValue({ accountLinking: false })
    expect(await getAccess(USER_ID)).toMatchObject({
      linkedBibFiles: false,
      librarySync: false,
      liveReferenceSearch: false,
      library: true,
      providers: { zotero: false, mendeley: false },
    })
  })

  it('is off for guests and when disabled site-wide', async () => {
    expect((await getAccess(null)).library).toBeFalsy()
    Settings.enableReferences = false
    expect((await getAccess(USER_ID)).library).toBeFalsy()
  })
})
