import crypto from 'node:crypto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Settings from '@overleaf/settings'
import { getAdminOverride } from '../../../../../modules/admin-user-management/app/src/AdminUserFeatures.mjs'
import { DropboxSyncUserCredentials } from '../../../app/src/models/DropboxSyncModels.mjs'
import { projects } from '../../../app/src/DropboxProjects.mjs'
import DropboxCredentialsManager, {
  encryptToken,
  decryptToken,
} from '../../../app/src/DropboxCredentialsManager.mjs'

// Captures the rejection so the assertion can use plain vitest matchers
async function rejectionOf(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected the promise to reject')
}


vi.mock('../../../../../modules/admin-user-management/app/src/AdminUserFeatures.mjs', () => ({
  getAdminOverride: vi.fn(),
}))
vi.mock('../../../app/src/DropboxProjects.mjs', () => ({
  projects: { accountUnlinked: vi.fn(async () => {}) },
}))
vi.mock('../../../app/src/models/DropboxSyncModels.mjs', () => ({
  DropboxSyncUserCredentials: {
    findOne: vi.fn(),
    updateOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    deleteOne: vi.fn(),
  },
}))

const userId = '64b000000000000000000001'
const SECRET = 'test-dropbox-encryption-secret'

// The format used before @overleaf/access-token-encryptor
function legacyToken(plaintext, secret = SECRET) {
  const key = Buffer.from(
    crypto.hkdfSync('sha256', secret, 'dropbox-sync', 'token-encryption', 32)
  )
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return ['v1', iv, cipher.getAuthTag(), data].map(part =>
    typeof part === 'string' ? part : part.toString('hex')
  ).join(':')
}

function encryptorOptions(secret) {
  return {
    cipherLabel: '2026.12-v3',
    cipherPasswords: { '2026.12-v3': secret },
  }
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('DropboxCredentialsManager', function () {
  beforeEach(function () {
    Settings.enableDropboxSync = true
    Settings.dropboxSync = {
      ...Settings.dropboxSync,
      tokenEncryptionSecret: SECRET,
      clientId: 'app-key',
      clientSecret: 'app-secret',
      apiBase: 'https://api.dropboxapi.com',
      oauthAuthorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
      redirectUri: 'https://overleaf.example/oauth/dropbox/callback',
      scopes: ['files.content.read'],
    }
    Settings.dropboxSyncEncryptorOptions = encryptorOptions(SECRET)
    vi.clearAllMocks()
    getAdminOverride.mockResolvedValue({})
  })
  afterEach(function () {
    vi.unstubAllGlobals()
  })

  describe('token encryption', function () {
    it('round-trips in the upstream access-token-encryptor format and never stores plaintext', async function () {
      const stored = await encryptToken('sl.secret-token')
      expect(stored.startsWith('2026.12-v3:')).to.equal(true)
      expect(stored).not.to.contain('sl.secret-token')
      expect(await decryptToken(stored)).to.equal('sl.secret-token')
    })

    it('uses a fresh salt and IV per token', async function () {
      expect(await encryptToken('same')).not.to.equal(await encryptToken('same'))
    })

    it('cannot read a token encrypted with another secret', async function () {
      const stored = await encryptToken('token')
      Settings.dropboxSyncEncryptorOptions = encryptorOptions('another-dropbox-secret')
      expect(await rejectionOf(decryptToken(stored))).to.be.instanceOf(Error)
    })

    it('refuses to store tokens when no secret is configured', async function () {
      delete Settings.dropboxSyncEncryptorOptions
      expect(await rejectionOf(encryptToken('token'))).toMatchObject({
        code: 'dropbox_not_configured',
        status: 503,
      })
    })
  })

  describe('access gate', function () {
    it('denies everything when the site flag is off', async function () {
      Settings.enableDropboxSync = false
      expect(await DropboxCredentialsManager.hasAccess(userId)).to.equal(false)
    })

    it('lets an admin grant override', async function () {
      getAdminOverride.mockResolvedValue({ dropboxSync: true })
      expect(await DropboxCredentialsManager.hasAccess(userId)).to.equal(true)
    })

    it('lets an admin deny override', async function () {
      getAdminOverride.mockResolvedValue({ dropboxSync: false })
      expect(await DropboxCredentialsManager.hasAccess(userId)).to.equal(false)
    })

    it('allows the account without an override', async function () {
      expect(await DropboxCredentialsManager.hasAccess(userId)).to.equal(true)
    })

    it('requireAccess throws disabled_by_admin with status 403', async function () {
      getAdminOverride.mockResolvedValue({ dropboxSync: false })
      expect(await rejectionOf(DropboxCredentialsManager.requireAccess(userId))).toMatchObject({
        code: 'disabled_by_admin',
        status: 403,
      })
    })
  })

  describe('getAccessToken', function () {
    async function storedDoc(overrides = {}) {
      return {
        encryptedRefreshToken: await encryptToken('refresh-1'),
        encryptedAccessToken: await encryptToken('access-1'),
        accessTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        reconnectRequired: false,
        ...overrides,
      }
    }

    it('returns the stored token while it is not near expiry', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(await storedDoc())
      const fetch = vi.fn()
      vi.stubGlobal('fetch', fetch)
      expect(await DropboxCredentialsManager.getAccessToken(userId)).to.equal('access-1')
      expect(fetch).not.toHaveBeenCalled()
    })

    it('refreshes early, stores the new access token and keeps the refresh token', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(
        await storedDoc({ accessTokenExpiresAt: new Date(Date.now() + 60 * 1000) })
      )
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, { access_token: 'access-2', expires_in: 14400 })))
      expect(await DropboxCredentialsManager.getAccessToken(userId)).to.equal('access-2')
      const update = DropboxSyncUserCredentials.updateOne.mock.calls[0][1].$set
      expect(await decryptToken(update.encryptedAccessToken)).to.equal('access-2')
      expect(update.encryptedRefreshToken).to.equal(undefined)
    })

    it('stores a rotated refresh token when Dropbox returns one', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(
        await storedDoc({ accessTokenExpiresAt: new Date(0) })
      )
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, { access_token: 'a3', refresh_token: 'refresh-3', expires_in: 100 })))
      await DropboxCredentialsManager.getAccessToken(userId)
      const update = DropboxSyncUserCredentials.updateOne.mock.calls[0][1].$set
      expect(await decryptToken(update.encryptedRefreshToken)).to.equal('refresh-3')
    })

    it('reads tokens stored in the legacy format', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(
        await storedDoc({ encryptedAccessToken: legacyToken('access-old') })
      )
      vi.stubGlobal('fetch', vi.fn())
      expect(await DropboxCredentialsManager.getAccessToken(userId)).to.equal('access-old')
    })

    it('stores a legacy refresh token again in the current format on refresh', async function () {
      const legacy = legacyToken('refresh-old')
      DropboxSyncUserCredentials.findOne.mockResolvedValue(
        await storedDoc({ encryptedRefreshToken: legacy, accessTokenExpiresAt: new Date(0) })
      )
      const fetch = vi.fn(async () => jsonResponse(200, { access_token: 'a4', expires_in: 100 }))
      vi.stubGlobal('fetch', fetch)
      expect(await DropboxCredentialsManager.getAccessToken(userId)).to.equal('a4')
      expect(String(fetch.mock.calls[0][1].body)).to.contain('refresh-old')
      const [filter, { $set }] = DropboxSyncUserCredentials.updateOne.mock.calls[0]
      expect(filter.encryptedRefreshToken).to.equal(legacy)
      expect($set.encryptedRefreshToken.startsWith('2026.12-v3:')).to.equal(true)
      expect(await decryptToken($set.encryptedRefreshToken)).to.equal('refresh-old')
    })

    it('replaces an unreadable access token from the refresh token', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(
        await storedDoc({ encryptedAccessToken: legacyToken('x', 'another-secret-entirely') })
      )
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, { access_token: 'a5', expires_in: 100 })))
      expect(await DropboxCredentialsManager.getAccessToken(userId)).to.equal('a5')
    })

    it('does not lock the account when the secret is missing', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(
        await storedDoc({ accessTokenExpiresAt: new Date(0) })
      )
      delete Settings.dropboxSyncEncryptorOptions
      Settings.dropboxSync.tokenEncryptionSecret = ''
      const err = await rejectionOf(DropboxCredentialsManager.getAccessToken(userId))
      expect(err.code).to.equal('dropbox_not_configured')
      expect(DropboxSyncUserCredentials.updateOne).not.toHaveBeenCalled()
    })

    it('marks reconnectRequired only when Dropbox says the grant is invalid', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(await storedDoc({ accessTokenExpiresAt: new Date(0) }))
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(400, { error: 'invalid_grant' })))
      expect(await rejectionOf(DropboxCredentialsManager.getAccessToken(userId))).toMatchObject({
        code: 'reconnect_required',
        status: 401,
      })
      expect(DropboxSyncUserCredentials.updateOne).toHaveBeenCalledWith(
        { user_id: userId },
        { $set: expect.objectContaining({ reconnectRequired: true }) }
      )
    })

    it('does not lock the account on a transient outage', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(await storedDoc({ accessTokenExpiresAt: new Date(0) }))
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(503, {})))
      expect(await rejectionOf(DropboxCredentialsManager.getAccessToken(userId))).toMatchObject({
        code: 'provider_unavailable',
      })
      expect(DropboxSyncUserCredentials.updateOne).not.toHaveBeenCalled()
    })

    it('shares one refresh between concurrent callers', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(await storedDoc({ accessTokenExpiresAt: new Date(0) }))
      const fetch = vi.fn(async () => jsonResponse(200, { access_token: 'shared', expires_in: 100 }))
      vi.stubGlobal('fetch', fetch)
      const results = await Promise.all([
        DropboxCredentialsManager.getAccessToken(userId),
        DropboxCredentialsManager.getAccessToken(userId),
      ])
      expect(results).to.deep.equal(['shared', 'shared'])
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('asks to reconnect when a reconnect is already flagged', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(await storedDoc({ reconnectRequired: true }))
      expect(await rejectionOf(DropboxCredentialsManager.getAccessToken(userId))).toMatchObject({
        code: 'reconnect_required',
      })
    })

    it('revokes the grant on unlink, through a refreshed token once the stored one expired', async function () {
      const fetch = vi.fn(async url =>
        url.endsWith('/oauth2/token') ? jsonResponse(200, { access_token: 'renewed' }) : jsonResponse(200, {})
      )
      vi.stubGlobal('fetch', fetch)
      const revokedWith = () =>
        fetch.mock.calls.filter(([url]) => url.endsWith('/revoke')).map(([, { headers }]) => headers.Authorization)
      const doc = await storedDoc({ encryptedAccessToken: await encryptToken('current') })
      DropboxSyncUserCredentials.findOne.mockResolvedValue({ ...doc, accessTokenExpiresAt: new Date(Date.now() + 1000) })
      await DropboxCredentialsManager.deleteCredentials(userId)
      expect(revokedWith()).to.deep.equal(['Bearer current'])
      DropboxSyncUserCredentials.findOne.mockResolvedValue({ ...doc, accessTokenExpiresAt: new Date(0) })
      await DropboxCredentialsManager.deleteCredentials(userId)
      expect(revokedWith()).to.deep.equal(['Bearer current', 'Bearer renewed'])
      expect(DropboxSyncUserCredentials.deleteOne).toHaveBeenCalledTimes(2)
    })

    it('stops the account checks and drops the cursor before the credentials go', async function () {
      DropboxSyncUserCredentials.findOne.mockResolvedValue(await storedDoc())
      await DropboxCredentialsManager.deleteCredentials(userId)
      expect(projects.accountUnlinked).toHaveBeenCalledTimes(1)
      expect(projects.accountUnlinked).toHaveBeenCalledWith(userId)
      expect(projects.accountUnlinked.mock.invocationCallOrder[0]).toBeLessThan(
        DropboxSyncUserCredentials.deleteOne.mock.invocationCallOrder[0]
      )
    })

    it('revokes the old grant when the account is linked again', async function () {
      const fetch = vi.fn(async () => jsonResponse(200, {}))
      vi.stubGlobal('fetch', fetch)
      DropboxSyncUserCredentials.findOne.mockResolvedValue(
        await storedDoc({
          encryptedAccessToken: await encryptToken('previous'),
          accessTokenExpiresAt: new Date(Date.now() + 1000),
        })
      )
      await DropboxCredentialsManager.storeCredentials(userId, { accountId: 'a', accessToken: 'new', refreshToken: 'r' })
      expect(fetch.mock.calls.map(([, { headers }]) => headers.Authorization)).to.deep.equal(['Bearer previous'])
    })
  })
})
