import { beforeEach, describe, expect, it, vi } from 'vitest'

const settings = vi.hoisted(() => ({
  enableGoogleDriveSync: false,
  enableDropboxSync: false,
  enableNextcloudSync: false,
}))
vi.mock('@overleaf/settings', () => ({ default: settings }))

const drive = vi.hoisted(() => ({
  isLinked: vi.fn(),
  unlinkAccount: vi.fn(),
}))
vi.mock('../../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs', () => ({
  default: drive,
}))
const dropbox = vi.hoisted(() => ({ getCredentials: vi.fn(), deleteCredentials: vi.fn() }))
vi.mock('../../../../dropbox-sync/app/src/DropboxCredentialsManager.mjs', () => ({
  default: dropbox,
}))
const nextcloud = vi.hoisted(() => ({
  NextcloudCredentials: { findOne: vi.fn() },
  unlink: vi.fn(),
}))
vi.mock('../../../../nextcloud-sync/app/src/models/NextcloudSyncModels.mjs', () => ({
  NextcloudCredentials: nextcloud.NextcloudCredentials,
}))
vi.mock('../../../../nextcloud-sync/app/src/NextcloudAccount.mjs', () => ({
  default: { unlink: nextcloud.unlink },
}))

import { providerCredentials } from '../../../app/src/AdminUserProviders.mjs'

describe('providerCredentials', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(settings, {
      enableGoogleDriveSync: false,
      enableDropboxSync: false,
      enableNextcloudSync: false,
    })
  })

  it('gives Google Drive the same unlink as the user’s own unlink', async () => {
    settings.enableGoogleDriveSync = true
    const credentials = await providerCredentials('googleDrive')
    expect(credentials.deleteCredentials).toBe(drive.unlinkAccount)
    drive.isLinked.mockResolvedValue({ isLinked: true })
    expect(await credentials.getCredentials('u1')).toBe(true)
    drive.isLinked.mockResolvedValue({ isLinked: false, needsReauth: true })
    expect(await credentials.getCredentials('u1')).toBe(false)
  })

  it('returns nothing for Google Drive, Dropbox or Nextcloud while each is off', async () => {
    expect(await providerCredentials('googleDrive')).toBeUndefined()
    expect(await providerCredentials('dropbox')).toBeUndefined()
    expect(await providerCredentials('nextcloud')).toBeUndefined()
  })

  it('gives Dropbox its credentials manager when on', async () => {
    settings.enableDropboxSync = true
    expect(await providerCredentials('dropbox')).toBe(dropbox)
  })

  it('gives Nextcloud an unlink through the account, as the user’s own unlink', async () => {
    settings.enableNextcloudSync = true
    const credentials = await providerCredentials('nextcloud')
    expect(credentials.deleteCredentials).toBe(nextcloud.unlink)
    expect(nextcloud.NextcloudCredentials.findOne).not.toHaveBeenCalled()
    await credentials.getCredentials('u1')
    expect(nextcloud.NextcloudCredentials.findOne).toHaveBeenCalledWith({ user_id: 'u1' })
  })
})
