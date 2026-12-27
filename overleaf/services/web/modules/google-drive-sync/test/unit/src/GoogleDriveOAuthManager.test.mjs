import crypto from 'node:crypto'
import { describe, it, expect, beforeEach, vi } from 'vitest'

const fetchJson = vi.fn()
const fetchNothing = vi.fn()
const db = {
  googleDriveUserCredentials: {
    findOne: vi.fn(),
    updateOne: vi.fn(async () => ({})),
    deleteOne: vi.fn(async () => ({})),
  },
}
const Settings = {
  security: { sessionSecret: 'test-session-secret-at-least-32-chars-long-123456' },
  googleDrive: { clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://x/cb' },
  googleDriveEncryptorOptions: {},
}

vi.mock('@overleaf/settings', () => ({ default: Settings }))
vi.mock('@overleaf/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('@overleaf/fetch-utils', () => ({ fetchJson, fetchNothing }))
vi.mock('@overleaf/access-token-encryptor', () => ({
  default: class {
    constructor() {
      this.promises = {
        encryptJson: async ({ token }) => `enc:${token}`,
        decryptToJson: async stored => ({ token: stored.slice(4) }),
      }
    }
  },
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
vi.mock('../../../app/src/GoogleDriveAccess.mjs', () => ({
  hasGoogleDriveAccess: async () => true,
  getGoogleDriveAdminOverride: async () => undefined,
}))
vi.mock('../../../app/src/GoogleDriveWatchManager.mjs', () => ({
  default: { ensureChannel: vi.fn(), stopChannel: vi.fn() },
}))
vi.mock('../../../app/src/GoogleDriveProjects.mjs', () => ({
  projects: { accountUnlinked: vi.fn(async () => {}) },
}))

const userId = '60d5ecb8b392d40015b6d5a1'

describe('GoogleDriveOAuthManager', function () {
  let mod

  beforeEach(async function () {
    vi.clearAllMocks()
    mod = await import('../../../app/src/GoogleDriveOAuthManager.mjs')
  })

  it('accepts its own state and rejects another user or a tampered state', function () {
    const state = mod.createOAuthState(userId)
    expect(mod.validateOAuthState(userId, state)).toBe(true)
    expect(mod.validateOAuthState('someone-else', state)).toBe(false)
    expect(mod.validateOAuthState(userId, state.replace(/.$/, 'x'))).toBe(false)
  })

  it('shares one token refresh between concurrent callers', async function () {
    db.googleDriveUserCredentials.findOne.mockResolvedValue({
      encryptedRefreshToken: 'enc:rt',
      encryptedAccessToken: 'enc:old',
      tokenExpiry: new Date(0),
    })
    fetchJson.mockResolvedValue({ access_token: 'new', expires_in: 3600 })
    const [a, b] = await Promise.all([
      mod.refreshAccessToken(userId),
      mod.refreshAccessToken(userId),
    ])
    expect(a).toBe('new')
    expect(b).toBe('new')
    expect(fetchJson).toHaveBeenCalledTimes(1)
  })

  it('marks the account for reconnection when Google rejects the grant', async function () {
    db.googleDriveUserCredentials.findOne.mockResolvedValue({
      encryptedRefreshToken: 'enc:rt',
      reconnectRequired: false,
    })
    fetchJson.mockRejectedValue(
      Object.assign(new Error('400'), {
        body: JSON.stringify({ error: 'invalid_grant' }),
      })
    )
    const err = await mod.refreshAccessToken(userId).catch(e => e)
    expect(err.code).toBe('reconnect_required')
    expect(err.status).toBe(401)
    expect(db.googleDriveUserCredentials.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $set: expect.objectContaining({ reconnectRequired: true }) }
    )
  })

  it('reports an account without a refresh token as not linked', async function () {
    db.googleDriveUserCredentials.findOne.mockResolvedValue(null)
    const status = await mod.isLinked(userId)
    expect(status.isLinked).toBe(false)
  })

  it('unlinks: stops the channel, revokes, deletes and cancels sync state', async function () {
    db.googleDriveUserCredentials.findOne.mockResolvedValue({
      encryptedRefreshToken: 'enc:rt',
    })
    fetchNothing.mockResolvedValue({})
    await mod.unlinkAccount(userId)
    expect(db.googleDriveUserCredentials.deleteOne).toHaveBeenCalled()
    const { projects } = await import('../../../app/src/GoogleDriveProjects.mjs')
    expect(projects.accountUnlinked).toHaveBeenCalledWith(userId)
  })

  describe('legacy token format', function () {
    const driveSecret = 'test-drive-token-encryption-secret-123'

    // Format used before the switch to @overleaf/access-token-encryptor
    function legacyEncrypt(text, secret) {
      const key = crypto.createHash('sha256').update(secret).digest()
      const iv = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
      const encrypted = Buffer.concat([
        cipher.update(text, 'utf8'),
        cipher.final(),
      ])
      return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`
    }

    beforeEach(function () {
      Settings.googleDrive.tokenEncryptionSecret = driveSecret
    })

    it('still reads legacy tokens encrypted with the Drive secret', async function () {
      const legacy = legacyEncrypt('legacy-drive-token', driveSecret)
      expect(await mod.decryptToken(legacy)).toBe('legacy-drive-token')
    })

    it('still reads legacy tokens encrypted with a session secret', async function () {
      const oldSecret = 'old-session-secret-that-was-rotated-123'
      Settings.security.sessionSecretFallback = oldSecret
      try {
        const legacy = legacyEncrypt('token-under-old-secret', oldSecret)
        expect(await mod.decryptToken(legacy)).toBe('token-under-old-secret')
      } finally {
        delete Settings.security.sessionSecretFallback
      }
    })

    it('rejects a tampered legacy token', async function () {
      const parts = legacyEncrypt('valid-token', driveSecret).split(':')
      const replacement = parts[2].startsWith('ff') ? '00' : 'ff'
      const tampered = `${parts[0]}:${parts[1]}:${replacement}${parts[2].slice(2)}`
      const err = await mod.decryptToken(tampered).catch(e => e)
      expect(err).toMatchObject({ code: 'token_decryption_failed' })
    })

    it('re-encrypts a legacy refresh token in the current format on refresh', async function () {
      const legacyRefresh = legacyEncrypt('1//legacy-refresh', driveSecret)
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: legacyEncrypt('ya29.expired', driveSecret),
        encryptedRefreshToken: legacyRefresh,
        tokenExpiry: new Date(Date.now() - 1000),
      })
      fetchJson.mockResolvedValue({ access_token: 'ya29.fresh', expires_in: 3600 })

      const token = await mod.getValidAccessToken(userId)

      expect(token).toBe('ya29.fresh')
      expect(fetchJson).toHaveBeenCalledTimes(1)
      // The upgrade only applies to the value it read, so a concurrent refresh is not undone
      const upgrade = db.googleDriveUserCredentials.updateOne.mock.calls.find(
        ([filter]) => filter.encryptedRefreshToken === legacyRefresh
      )
      expect(upgrade).toBeDefined()
      expect(upgrade[1].$set.encryptedRefreshToken).toBe('enc:1//legacy-refresh')
    })
  })
})
