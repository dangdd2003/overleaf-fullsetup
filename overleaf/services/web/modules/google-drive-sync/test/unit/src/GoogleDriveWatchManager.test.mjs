import { describe, it, expect, beforeEach, vi } from 'vitest'

const db = {
  googleDriveUserCredentials: { findOne: vi.fn(), updateOne: vi.fn(async () => ({})) },
}
const drive = {
  startPageToken: vi.fn(async () => 'tok-1'),
  watchChanges: vi.fn(async () => ({ resourceId: 'res-1', expiration: String(Date.now() + 7 * 86400e3) })),
  stopChannel: vi.fn(async () => {}),
}
const Settings = {
  googleDrive: { webhookUrl: 'https://overleaf.example.com/google-drive/webhook', tokenEncryptionSecret: 'secret' },
  security: {},
}

vi.mock('@overleaf/settings', () => ({ default: Settings }))
vi.mock('@overleaf/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db,
  ObjectId: class {
    static isValid() {
      return true
    }

    constructor(id) {
      this.id = id
    }
  },
}))
vi.mock('../../../app/src/GoogleDriveClient.mjs', () => ({
  createDriveClient: () => drive,
}))

const userId = '60d5ecb8b392d40015b6d5a1'

describe('GoogleDriveWatchManager', function () {
  let mod

  beforeEach(async function () {
    vi.clearAllMocks()
    mod = await import('../../../app/src/GoogleDriveWatchManager.mjs')
  })

  it('reuses a channel that is not close to expiry, without any request', async function () {
    db.googleDriveUserCredentials.findOne.mockResolvedValue({
      encryptedRefreshToken: 'enc',
      watchChannelId: 'c1',
      watchExpiresAt: new Date(Date.now() + 6 * 86400e3),
    })
    expect(await mod.ensureChannel(userId)).toEqual({ reused: true })
    expect(drive.startPageToken).not.toHaveBeenCalled()
  })

  it('creates a channel with a token derived from the user id', async function () {
    db.googleDriveUserCredentials.findOne.mockResolvedValue({ encryptedRefreshToken: 'enc' })
    const result = await mod.ensureChannel(userId)
    expect(result.success).toBe(true)
    expect(drive.watchChanges).toHaveBeenCalledWith(
      'tok-1',
      expect.objectContaining({
        address: Settings.googleDrive.webhookUrl,
        token: mod.deriveChannelToken(userId),
      })
    )
    const set = db.googleDriveUserCredentials.updateOne.mock.calls[0][1].$set
    expect(set.watchResourceId).toBe('res-1')
  })

  it('skips without a webhook url', async function () {
    Settings.googleDrive.webhookUrl = ''
    expect(await mod.ensureChannel(userId)).toEqual({ skipped: 'no-webhook-url' })
    Settings.googleDrive.webhookUrl = 'https://overleaf.example.com/google-drive/webhook'
  })
})
