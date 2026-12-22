import crypto from 'node:crypto'
import { describe, it, beforeEach, vi, expect } from 'vitest'

const modulePath =
  '../../../app/src/GoogleDriveOAuthManager.mjs'

describe('GoogleDriveOAuthManager', function () {
  let GoogleDriveOAuthManager

  const userId = '60d5ecb8b392d40015b6d5a1'
  const sessionSecret = 'test-session-secret-at-least-32-chars-long-123456'
  const clientId = 'test-google-client-id.apps.googleusercontent.com'
  const clientSecret = 'test-google-client-secret-xyz'
  const redirectUri = 'https://overleaf.example.com/user/google-drive/callback'
  const driveSecret = 'test-drive-token-encryption-secret-123'

  function encryptorOptions(secret) {
    return {
      cipherLabel: '2026.12-v3',
      cipherPasswords: { '2026.12-v3': secret },
    }
  }

  // Format used before the switch to @overleaf/access-token-encryptor
  function legacyEncrypt(text, secret) {
    const key = crypto.createHash('sha256').update(secret).digest()
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`
  }

  const Settings = {
    security: {
      sessionSecret,
    },
    googleDrive: {
      clientId,
      clientSecret,
      redirectUri,
      folderName: 'Overleaf',
    },
  }

  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }

  const db = {
    googleDriveImportJobs: {
      updateMany: vi.fn().mockResolvedValue({}),
    },
    googleDriveProjectStates: {
      deleteMany: vi.fn().mockResolvedValue({}),
    },
    googleDriveUserCredentials: {
      findOne: vi.fn(),
      updateOne: vi.fn(),
      deleteOne: vi.fn(),
    },
    users: {
      findOne: vi.fn(),
    },
  }

  const fetchUtils = {
    fetchJson: vi.fn(),
    fetchNothing: vi.fn(),
  }

  const GoogleDriveWatchManager = {
    ensureChannel: vi.fn(),
    stopChannel: vi.fn(),
  }

  const GoogleDriveBulkSyncManager = {
    cancelActiveJobs: vi.fn(),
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

  vi.doMock(
    '../../../app/src/GoogleDriveBulkSyncManager.mjs',
    () => ({
      default: GoogleDriveBulkSyncManager,
      ...GoogleDriveBulkSyncManager,
    })
  )
  vi.doMock('@overleaf/settings', () => ({ default: Settings }))
  vi.doMock('../../../../../app/src/infrastructure/Features.mjs', () => ({
    default: { hasFeature: () => true },
  }))
  vi.doMock('@overleaf/logger', () => ({ default: logger }))
  vi.doMock('@overleaf/fetch-utils', () => fetchUtils)
  vi.doMock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
    db,
    ObjectId: MockObjectId,
  }))
  vi.doMock(
    '../../../app/src/GoogleDriveWatchManager.mjs',
    () => ({
      default: GoogleDriveWatchManager,
      GoogleDriveWatchManager,
    })
  )

  beforeEach(async function () {
    Settings.security = {
      sessionSecret,
    }
    Settings.googleDrive = {
      clientId,
      clientSecret,
      redirectUri,
      folderName: 'Overleaf',
      tokenEncryptionSecret: driveSecret,
    }
    Settings.googleDriveEncryptorOptions = encryptorOptions(driveSecret)

    vi.clearAllMocks()
    db.googleDriveUserCredentials.findOne.mockReset()
    db.googleDriveUserCredentials.updateOne.mockReset()
    db.googleDriveUserCredentials.deleteOne.mockReset()
    db.users.findOne.mockReset()
    db.users.findOne.mockResolvedValue({ featuresOverrides: [] })
    fetchUtils.fetchJson.mockReset()
    fetchUtils.fetchNothing.mockReset()
    GoogleDriveWatchManager.ensureChannel.mockReset()
    GoogleDriveWatchManager.stopChannel.mockReset()
    GoogleDriveWatchManager.ensureChannel.mockResolvedValue({ success: true })
    GoogleDriveWatchManager.stopChannel.mockResolvedValue({ success: true })

    GoogleDriveOAuthManager = (await import(modulePath)).default
  })

  it('reaches the credentials lookup for an account an administrator granted access', async () => {
    db.users.findOne.mockResolvedValue({
      featuresOverrides: [
        { note: 'admin-panel', features: { googleDrive: true } },
      ],
    })
    db.googleDriveUserCredentials.findOne.mockResolvedValue(null)
    let error
    try {
      await GoogleDriveOAuthManager.getValidAccessToken(userId)
    } catch (err) {
      error = err
    }
    expect(error?.code).not.toBe('disabled_by_admin')
    expect(db.googleDriveUserCredentials.findOne).toHaveBeenCalled()
  })

  it('denies token use when an administrator disabled Google Drive for the account', async () => {
    db.users.findOne.mockResolvedValue({
      featuresOverrides: [
        { note: 'admin-panel', features: { googleDrive: false } },
      ],
    })
    let error
    try {
      await GoogleDriveOAuthManager.getValidAccessToken(userId)
    } catch (err) {
      error = err
    }
    expect(error).toMatchObject({ code: 'disabled_by_admin' })
    expect(db.googleDriveUserCredentials.findOne).not.toHaveBeenCalled()
    expect(db.googleDriveUserCredentials.deleteOne).not.toHaveBeenCalled()
  })

  describe('Token Encryption & Decryption', function () {
    it('encrypts in the upstream access-token-encryptor format and decrypts', async function () {
      const plaintext = 'ya29.a0AfH6SMD_SampleGoogleAccessToken_123456789'
      const encrypted = await GoogleDriveOAuthManager.encryptToken(plaintext)

      expect(encrypted.startsWith('2026.12-v3:')).toBe(true)
      expect(encrypted.split(':').length).toBe(4) // label:salt:ciphertext:iv
      expect(encrypted).not.toContain(plaintext)
      expect(await GoogleDriveOAuthManager.decryptToken(encrypted)).toBe(plaintext)
    })

    it('generates different ciphertexts for the same plaintext', async function () {
      const plaintext = 'refresh_token_secret_value'
      const enc1 = await GoogleDriveOAuthManager.encryptToken(plaintext)
      const enc2 = await GoogleDriveOAuthManager.encryptToken(plaintext)

      expect(enc1).not.toBe(enc2)
      expect(await GoogleDriveOAuthManager.decryptToken(enc1)).toBe(plaintext)
      expect(await GoogleDriveOAuthManager.decryptToken(enc2)).toBe(plaintext)
    })

    it('fails with token_decryption_failed under another secret', async function () {
      const encrypted = await GoogleDriveOAuthManager.encryptToken('super-secret-token')
      Settings.googleDriveEncryptorOptions = encryptorOptions(
        'another-drive-secret-987654321'
      )
      expect(await GoogleDriveOAuthManager.decryptToken(encrypted).catch(err => err)).toMatchObject({ code: 'token_decryption_failed' })
    })

    it('still reads legacy tokens encrypted with the Drive secret', async function () {
      const legacy = legacyEncrypt('legacy-drive-token', driveSecret)
      expect(await GoogleDriveOAuthManager.decryptToken(legacy)).toBe(
        'legacy-drive-token'
      )
    })

    it('still reads legacy tokens encrypted with a session secret', async function () {
      const oldSecret = 'old-session-secret-that-was-rotated-123'
      Settings.security.sessionSecretFallback = oldSecret
      const legacy = legacyEncrypt('token-encrypted-under-old-secret', oldSecret)
      expect(await GoogleDriveOAuthManager.decryptToken(legacy)).toBe(
        'token-encrypted-under-old-secret'
      )
    })

    it('rejects a tampered legacy token', async function () {
      const parts = legacyEncrypt('valid-token', driveSecret).split(':')
      const replacement = parts[2].startsWith('ff') ? '00' : 'ff'
      const tampered = `${parts[0]}:${parts[1]}:${replacement}${parts[2].slice(2)}`
      expect(await GoogleDriveOAuthManager.decryptToken(tampered).catch(err => err)).toMatchObject({ code: 'token_decryption_failed' })
    })

    it('rejects a malformed encrypted string', async function () {
      expect(await GoogleDriveOAuthManager.decryptToken('invalid-format-without-colons').catch(err => err)).toBeInstanceOf(Error)
    })

    it('returns null when encrypting or decrypting null/empty value', async function () {
      expect(await GoogleDriveOAuthManager.encryptToken(null)).toBeNull()
      expect(await GoogleDriveOAuthManager.encryptToken('')).toBeNull()
      expect(await GoogleDriveOAuthManager.decryptToken(null)).toBeNull()
      expect(await GoogleDriveOAuthManager.decryptToken('')).toBeNull()
    })

    it('refuses to encrypt without the Drive secret, even with a session secret', async function () {
      delete Settings.googleDriveEncryptorOptions
      const err = await GoogleDriveOAuthManager.encryptToken('some-token').catch(e => e)
      expect(err.message).toMatch(/GOOGLE_DRIVE_TOKEN_ENCRYPTION_SECRET/)
    })
  })

  describe('OAuth State Generation & Validation', function () {
    it('creates a signed state that can be validated for the same userId', function () {
      const state = GoogleDriveOAuthManager.createOAuthState(userId)
      expect(typeof state).toBe('string')
      expect(state).toContain('.')

      const isValid = GoogleDriveOAuthManager.validateOAuthState(userId, state)
      expect(isValid).toBe(true)
    })

    it('fails validation if state userId does not match', function () {
      const state = GoogleDriveOAuthManager.createOAuthState(userId)
      const isValid = GoogleDriveOAuthManager.validateOAuthState(
        'different-user-id',
        state
      )
      expect(isValid).toBe(false)
    })

    it('fails validation if signature is tampered with', function () {
      const state = GoogleDriveOAuthManager.createOAuthState(userId)
      const parts = state.split('.')
      const tamperedState = `${parts[0]}.badsignature`
      const isValid = GoogleDriveOAuthManager.validateOAuthState(
        userId,
        tamperedState
      )
      expect(isValid).toBe(false)
    })

    it('fails validation if state is expired', function () {
      const state = GoogleDriveOAuthManager.createOAuthState(userId)
      // Validate with negative maxAge to simulate expiration
      const isValid = GoogleDriveOAuthManager.validateOAuthState(
        userId,
        state,
        -1000
      )
      expect(isValid).toBe(false)
    })

    it('fails validation when sessionSecret is missing', function () {
      const state = GoogleDriveOAuthManager.createOAuthState(userId)
      Settings.security = {}
      const isValid = GoogleDriveOAuthManager.validateOAuthState(userId, state)
      expect(isValid).toBe(false)
    })
  })

  describe('getAuthorizationUrl', function () {
    it('returns authorization URL and state with correct scopes and parameters', function () {
      const result = GoogleDriveOAuthManager.getAuthorizationUrl(userId)

      expect(result).toHaveProperty('url')
      expect(result).toHaveProperty('state')

      const parsedUrl = new URL(result.url)
      expect(parsedUrl.origin + parsedUrl.pathname).toBe(
        'https://accounts.google.com/o/oauth2/v2/auth'
      )
      expect(parsedUrl.searchParams.get('client_id')).toBe(clientId)
      expect(parsedUrl.searchParams.get('redirect_uri')).toBe(redirectUri)
      expect(parsedUrl.searchParams.get('response_type')).toBe('code')
      expect(parsedUrl.searchParams.get('access_type')).toBe('offline')
      expect(parsedUrl.searchParams.get('prompt')).toBe('consent')
      expect(parsedUrl.searchParams.get('state')).toBe(result.state)

      const scope = parsedUrl.searchParams.get('scope')
      expect(scope).toContain('https://www.googleapis.com/auth/drive')
      expect(scope).toContain('https://www.googleapis.com/auth/userinfo.email')
    })

    it('throws error if clientId is not configured', function () {
      Settings.googleDrive.clientId = ''
      expect(() => {
        GoogleDriveOAuthManager.getAuthorizationUrl(userId)
      }).toThrow(/clientId/)
    })
  })

  describe('handleOAuthCallback', function () {
    it('validates state, exchanges code for tokens, encrypts, and saves to DB', async function () {
      const state = GoogleDriveOAuthManager.createOAuthState(userId)
      const code = 'auth-code-12345'
      const mockAccessToken = 'mock-access-token-abc'
      const mockRefreshToken = 'mock-refresh-token-xyz'
      const googleEmail = 'author@example.com'
      const googleUserId = 'google-user-id-999'

      fetchUtils.fetchJson.mockImplementation(async (url, opts) => {
        if (url === 'https://oauth2.googleapis.com/token') {
          return {
            access_token: mockAccessToken,
            refresh_token: mockRefreshToken,
            expires_in: 3600,
            token_type: 'Bearer',
          }
        }
        if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
          return {
            id: googleUserId,
            email: googleEmail,
            verified_email: true,
          }
        }
        throw new Error(`Unexpected url: ${url}`)
      })

      db.googleDriveUserCredentials.findOne.mockResolvedValue(null)
      db.googleDriveUserCredentials.updateOne.mockResolvedValue({
        acknowledged: true,
      })

      const result = await GoogleDriveOAuthManager.handleOAuthCallback(
        userId,
        code,
        state
      )

      expect(result).toEqual({
        googleEmail,
        googleUserId,
      })

      // Verify token exchange call
      expect(fetchUtils.fetchJson).toHaveBeenCalledTimes(2)
      const tokenCallArgs = fetchUtils.fetchJson.mock.calls[0]
      expect(tokenCallArgs[0]).toBe('https://oauth2.googleapis.com/token')
      expect(tokenCallArgs[1].method).toBe('POST')
      expect(tokenCallArgs[1].body).toContain(`code=${code}`)
      expect(tokenCallArgs[1].body).toContain('grant_type=authorization_code')

      // Verify user info call
      const userInfoCallArgs = fetchUtils.fetchJson.mock.calls[1]
      expect(userInfoCallArgs[0]).toBe(
        'https://www.googleapis.com/oauth2/v2/userinfo'
      )
      expect(userInfoCallArgs[1].headers.Authorization).toBe(
        `Bearer ${mockAccessToken}`
      )

      // Verify DB update
      expect(db.googleDriveUserCredentials.updateOne).toHaveBeenCalledTimes(1)
      const [query, update, opts] =
        db.googleDriveUserCredentials.updateOne.mock.calls[0]
      expect(query.user_id.toString()).toBe(userId)
      expect(opts.upsert).toBe(true)
      expect(update.$set.googleEmail).toBe(googleEmail)
      expect(update.$set.googleUserId).toBe(googleUserId)
      expect(update.$set.encryptedAccessToken).toBeDefined()
      expect(update.$set.encryptedRefreshToken).toBeDefined()

      // Verify encrypted tokens decrypt properly
      const decryptedAccess = await GoogleDriveOAuthManager.decryptToken(
        update.$set.encryptedAccessToken
      )
      const decryptedRefresh = await GoogleDriveOAuthManager.decryptToken(
        update.$set.encryptedRefreshToken
      )
      expect(decryptedAccess).toBe(mockAccessToken)
      expect(decryptedRefresh).toBe(mockRefreshToken)

      // Verify ensureChannel was called for push notifications
      expect(GoogleDriveWatchManager.ensureChannel).toHaveBeenCalledTimes(1)
      expect(GoogleDriveWatchManager.ensureChannel).toHaveBeenCalledWith(userId)
    })

    it('completes link successfully even if GoogleDriveWatchManager.ensureChannel fails (best-effort)', async function () {
      const state = GoogleDriveOAuthManager.createOAuthState(userId)
      const code = 'auth-code-chan-fail'
      const mockAccessToken = 'mock-access-token-abc'
      const mockRefreshToken = 'mock-refresh-token-xyz'
      const googleEmail = 'author@example.com'
      const googleUserId = 'google-user-id-999'

      fetchUtils.fetchJson.mockImplementation(async (url, opts) => {
        if (url === 'https://oauth2.googleapis.com/token') {
          return {
            access_token: mockAccessToken,
            refresh_token: mockRefreshToken,
            expires_in: 3600,
            token_type: 'Bearer',
          }
        }
        if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
          return {
            id: googleUserId,
            email: googleEmail,
            verified_email: true,
          }
        }
        throw new Error(`Unexpected url: ${url}`)
      })

      db.googleDriveUserCredentials.findOne.mockResolvedValue(null)
      db.googleDriveUserCredentials.updateOne.mockResolvedValue({
        acknowledged: true,
      })
      GoogleDriveWatchManager.ensureChannel.mockRejectedValue(
        new Error('Drive watch error')
      )

      const result = await GoogleDriveOAuthManager.handleOAuthCallback(
        userId,
        code,
        state
      )

      expect(result).toEqual({
        googleEmail,
        googleUserId,
      })
      expect(GoogleDriveWatchManager.ensureChannel).toHaveBeenCalledWith(userId)
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ userId }),
        'failed to establish initial push notification channel during link'
      )
    })

    it('preserves existing refresh token if Google does not return a new refresh token', async function () {
      const state = GoogleDriveOAuthManager.createOAuthState(userId)
      const code = 'auth-code-no-refresh'
      const existingRefreshToken = 'existing-refresh-token-123'
      const encryptedExistingRefresh =
        await GoogleDriveOAuthManager.encryptToken(existingRefreshToken)

      fetchUtils.fetchJson.mockImplementation(async (url, opts) => {
        if (url === 'https://oauth2.googleapis.com/token') {
          return {
            access_token: 'new-access-token',
            expires_in: 3600,
          }
        }
        if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
          return {
            id: 'google-user-id-999',
            email: 'author@example.com',
          }
        }
        throw new Error(`Unexpected url: ${url}`)
      })

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedRefreshToken: encryptedExistingRefresh,
      })
      db.googleDriveUserCredentials.updateOne.mockResolvedValue({
        acknowledged: true,
      })

      await GoogleDriveOAuthManager.handleOAuthCallback(userId, code, state)

      const update = db.googleDriveUserCredentials.updateOne.mock.calls[0][1]
      expect(update.$set.encryptedRefreshToken).toBe(encryptedExistingRefresh)
    })

    it('rejects with error if state is invalid', async function () {
      let error
      try {
        await GoogleDriveOAuthManager.handleOAuthCallback(
          userId,
          'code-123',
          'invalid-state'
        )
      } catch (err) {
        error = err
      }
      expect(error).toBeDefined()
      expect(error.message).toMatch(/state/i)
    })

    it('rejects with error if code is missing', async function () {
      const state = GoogleDriveOAuthManager.createOAuthState(userId)
      let error
      try {
        await GoogleDriveOAuthManager.handleOAuthCallback(userId, null, state)
      } catch (err) {
        error = err
      }
      expect(error).toBeDefined()
      expect(error.message).toMatch(/code/i)
    })
  })

  describe('getValidAccessToken', function () {
    it('returns decrypted access token directly if token is valid and not expiring soon', async function () {
      const validAccessToken = 'ya29.valid-access-token-123'
      const encryptedAccessToken =
        await GoogleDriveOAuthManager.encryptToken(validAccessToken)
      const tokenExpiry = new Date(Date.now() + 30 * 60 * 1000) // 30 minutes in future

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken,
        tokenExpiry,
      })

      const token = await GoogleDriveOAuthManager.getValidAccessToken(userId)

      expect(token).toBe(validAccessToken)
      expect(fetchUtils.fetchJson).not.toHaveBeenCalled()
      expect(db.googleDriveUserCredentials.updateOne).not.toHaveBeenCalled()
    })

    it('re-encrypts legacy tokens in the current format on use, without relinking', async function () {
      const legacyAccess = legacyEncrypt('ya29.legacy-access', driveSecret)
      const legacyRefresh = legacyEncrypt('1//legacy-refresh', sessionSecret)
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: legacyAccess,
        encryptedRefreshToken: legacyRefresh,
        tokenExpiry: new Date(Date.now() + 30 * 60 * 1000),
      })

      const token = await GoogleDriveOAuthManager.getValidAccessToken(userId)

      expect(token).toBe('ya29.legacy-access')
      expect(fetchUtils.fetchJson).not.toHaveBeenCalled()
      const calls = db.googleDriveUserCredentials.updateOne.mock.calls
      expect(calls).toHaveLength(2)
      const [accessFilter, accessUpdate] = calls[0]
      const [refreshFilter, refreshUpdate] = calls[1]
      // Only replaces the value it read, so a concurrent refresh is not undone
      expect(accessFilter.encryptedAccessToken).toBe(legacyAccess)
      expect(refreshFilter.encryptedRefreshToken).toBe(legacyRefresh)
      const newAccess = accessUpdate.$set.encryptedAccessToken
      const newRefresh = refreshUpdate.$set.encryptedRefreshToken
      expect(newAccess.startsWith('2026.12-v3:')).toBe(true)
      expect(newRefresh.startsWith('2026.12-v3:')).toBe(true)
      expect(await GoogleDriveOAuthManager.decryptToken(newAccess)).toBe(
        'ya29.legacy-access'
      )
      expect(await GoogleDriveOAuthManager.decryptToken(newRefresh)).toBe(
        '1//legacy-refresh'
      )
    })

    it('refreshes with a legacy refresh token and stores both tokens in the current format', async function () {
      const legacyRefresh = legacyEncrypt('1//legacy-refresh', driveSecret)
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: legacyEncrypt('ya29.expired', driveSecret),
        encryptedRefreshToken: legacyRefresh,
        tokenExpiry: new Date(Date.now() - 60 * 1000),
      })
      fetchUtils.fetchJson.mockResolvedValue({
        access_token: 'ya29.fresh',
        expires_in: 3600,
      })

      expect(await GoogleDriveOAuthManager.getValidAccessToken(userId)).toBe(
        'ya29.fresh'
      )
      expect(fetchUtils.fetchJson.mock.calls[0][1].body).toContain(
        `refresh_token=${encodeURIComponent('1//legacy-refresh')}`
      )
      const sets = db.googleDriveUserCredentials.updateOne.mock.calls.map(
        call => call[1].$set
      )
      const storedRefresh = sets.find(set => set.encryptedRefreshToken)
      expect(storedRefresh.encryptedRefreshToken.startsWith('2026.12-v3:')).toBe(
        true
      )
      const lastAccess = sets.filter(set => set.encryptedAccessToken).at(-1)
      expect(
        await GoogleDriveOAuthManager.decryptToken(lastAccess.encryptedAccessToken)
      ).toBe('ya29.fresh')
    })

    it('leaves an unreadable legacy token in place and reports it as undecryptable', async function () {
      const foreign = legacyEncrypt('ya29.foreign', 'unknown-secret-1234567890')
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: foreign,
        tokenExpiry: new Date(Date.now() + 30 * 60 * 1000),
      })

      expect(await GoogleDriveOAuthManager.getValidAccessToken(userId).catch(err => err)).toMatchObject({ code: 'token_decryption_failed' })
      expect(db.googleDriveUserCredentials.updateOne).not.toHaveBeenCalled()
    })

    it('refreshes token automatically when tokenExpiry is within 5 minutes', async function () {
      const oldAccessToken = 'ya29.old-access-token'
      const refreshToken = '1//refresh-token-xyz'
      const newAccessToken = 'ya29.new-refreshed-access-token-456'
      const encryptedAccessToken =
        await GoogleDriveOAuthManager.encryptToken(oldAccessToken)
      const encryptedRefreshToken =
        await GoogleDriveOAuthManager.encryptToken(refreshToken)
      const tokenExpiry = new Date(Date.now() + 2 * 60 * 1000) // 2 minutes (within 5 min buffer)

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiry,
      })

      fetchUtils.fetchJson.mockResolvedValue({
        access_token: newAccessToken,
        expires_in: 3600,
      })

      db.googleDriveUserCredentials.updateOne.mockResolvedValue({
        acknowledged: true,
      })

      const token = await GoogleDriveOAuthManager.getValidAccessToken(userId)

      expect(token).toBe(newAccessToken)
      expect(fetchUtils.fetchJson).toHaveBeenCalledTimes(1)

      const refreshArgs = fetchUtils.fetchJson.mock.calls[0]
      expect(refreshArgs[0]).toBe('https://oauth2.googleapis.com/token')
      expect(refreshArgs[1].body).toContain('grant_type=refresh_token')
      expect(refreshArgs[1].body).toContain(
        `refresh_token=${encodeURIComponent(refreshToken)}`
      )

      expect(db.googleDriveUserCredentials.updateOne).toHaveBeenCalledTimes(1)
      const update = db.googleDriveUserCredentials.updateOne.mock.calls[0][1]
      const decryptedNew = await GoogleDriveOAuthManager.decryptToken(
        update.$set.encryptedAccessToken
      )
      expect(decryptedNew).toBe(newAccessToken)
    })

    it('refreshes token automatically when token is expired (past expiry)', async function () {
      const refreshToken = '1//refresh-token-xyz'
      const newAccessToken = 'ya29.fresh-token'
      const encryptedRefreshToken =
        await GoogleDriveOAuthManager.encryptToken(refreshToken)
      const tokenExpiry = new Date(Date.now() - 10 * 60 * 1000) // 10 minutes in the past

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: 'expired-enc-token',
        encryptedRefreshToken,
        tokenExpiry,
      })

      fetchUtils.fetchJson.mockResolvedValue({
        access_token: newAccessToken,
        expires_in: 3600,
      })
      db.googleDriveUserCredentials.updateOne.mockResolvedValue({
        acknowledged: true,
      })

      const token = await GoogleDriveOAuthManager.getValidAccessToken(userId)
      expect(token).toBe(newAccessToken)
    })

    it('throws error if user has no Google Drive credentials', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue(null)
      let error
      try {
        await GoogleDriveOAuthManager.getValidAccessToken(userId)
      } catch (err) {
        error = err
      }
      expect(error).toBeDefined()
      expect(error.message).toMatch(/not linked/i)
    })

    it('throws error if token is expired and no refresh token is present', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: 'token-without-refresh',
        tokenExpiry: new Date(Date.now() - 1000),
        encryptedRefreshToken: null,
      })

      let error
      try {
        await GoogleDriveOAuthManager.getValidAccessToken(userId)
      } catch (err) {
        error = err
      }
      expect(error).toBeDefined()
      expect(error.message).toMatch(/refresh token/i)
    })

    it('coalesces concurrent token refreshes for the same user and passes timeout signal', async function () {
      const refreshToken = '1//refresh-token-concurrent'
      const newAccessToken = 'ya29.coalesced-token'
      const encryptedRefreshToken =
        await GoogleDriveOAuthManager.encryptToken(refreshToken)
      const tokenExpiry = new Date(Date.now() - 10 * 60 * 1000)

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: 'expired-token',
        encryptedRefreshToken,
        tokenExpiry,
      })

      let resolveFetch
      fetchUtils.fetchJson.mockImplementation(
        () =>
          new Promise(resolve => {
            resolveFetch = resolve
          })
      )
      db.googleDriveUserCredentials.updateOne.mockResolvedValue({
        acknowledged: true,
      })

      const p1 = GoogleDriveOAuthManager.getValidAccessToken(userId)
      const p2 = GoogleDriveOAuthManager.getValidAccessToken(
        new MockObjectId(userId)
      )

      await vi.waitFor(() => {
        expect(fetchUtils.fetchJson).toHaveBeenCalledTimes(1)
      })
      expect(fetchUtils.fetchJson.mock.calls[0][1].signal).toBeInstanceOf(
        AbortSignal
      )

      resolveFetch({ access_token: newAccessToken, expires_in: 3600 })
      const [t1, t2] = await Promise.all([p1, p2])

      expect(t1).toBe(newAccessToken)
      expect(t2).toBe(newAccessToken)
      expect(fetchUtils.fetchJson).toHaveBeenCalledTimes(1)
    })
  })

  describe('unlinkAccount', function () {
    it('revokes token and deletes credentials from database and stops watch channel', async function () {
      const accessToken = 'ya29.token-to-revoke'
      const encryptedAccessToken =
        await GoogleDriveOAuthManager.encryptToken(accessToken)

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken,
      })
      fetchUtils.fetchNothing.mockResolvedValue({})
      db.googleDriveUserCredentials.deleteOne.mockResolvedValue({
        deletedCount: 1,
      })

      const result = await GoogleDriveOAuthManager.unlinkAccount(userId)

      expect(result).toEqual({ success: true })
      expect(fetchUtils.fetchNothing).toHaveBeenCalledTimes(1)
      const [revokeUrl, revokeOpts] = fetchUtils.fetchNothing.mock.calls[0]
      expect(revokeUrl).toBe('https://oauth2.googleapis.com/revoke')
      // The token travels in the form body, never in the URL.
      expect(revokeOpts.body).toBe(
        new URLSearchParams({ token: accessToken }).toString()
      )
      expect(revokeOpts.signal).toBeInstanceOf(AbortSignal)

      expect(GoogleDriveWatchManager.stopChannel.mock.invocationCallOrder[0]).toBeLessThan(
        fetchUtils.fetchNothing.mock.invocationCallOrder[0]
      )
      expect(GoogleDriveWatchManager.stopChannel).toHaveBeenCalledTimes(1)
      expect(GoogleDriveWatchManager.stopChannel).toHaveBeenCalledWith(userId)

      expect(db.googleDriveUserCredentials.deleteOne).toHaveBeenCalledTimes(1)
      const deleteQuery =
        db.googleDriveUserCredentials.deleteOne.mock.calls[0][0]
      expect(deleteQuery.user_id.toString()).toBe(userId)

      expect(db.googleDriveProjectStates.deleteMany).toHaveBeenCalledTimes(1)
      const stateDeleteQuery =
        db.googleDriveProjectStates.deleteMany.mock.calls[0][0]
      expect(stateDeleteQuery.userId.toString()).toBe(userId)

      expect(GoogleDriveBulkSyncManager.cancelActiveJobs).toHaveBeenCalledTimes(
        1
      )
      expect(
        GoogleDriveBulkSyncManager.cancelActiveJobs.mock.calls[0][0].toString()
      ).toBe(userId)
    })

    it('completes unlink even if GoogleDriveWatchManager.stopChannel fails', async function () {
      const accessToken = 'ya29.token-to-revoke'
      const encryptedAccessToken =
        await GoogleDriveOAuthManager.encryptToken(accessToken)

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken,
      })
      fetchUtils.fetchNothing.mockResolvedValue({})
      db.googleDriveUserCredentials.deleteOne.mockResolvedValue({
        deletedCount: 1,
      })
      GoogleDriveWatchManager.stopChannel.mockRejectedValue(
        new Error('Stop channel failure')
      )

      const result = await GoogleDriveOAuthManager.unlinkAccount(userId)

      expect(result).toEqual({ success: true })
      expect(GoogleDriveWatchManager.stopChannel).toHaveBeenCalledWith(userId)
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ userId }),
        'failed to stop push notification channel during unlink'
      )
      expect(db.googleDriveUserCredentials.deleteOne).toHaveBeenCalledTimes(1)
    })

    it('completes database deletion even if token revocation call fails', async function () {
      const accessToken = 'ya29.token-revoke-fail'
      const encryptedAccessToken =
        await GoogleDriveOAuthManager.encryptToken(accessToken)

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken,
      })
      fetchUtils.fetchNothing.mockRejectedValue(
        new Error('Network error on revoke')
      )
      db.googleDriveUserCredentials.deleteOne.mockResolvedValue({
        deletedCount: 1,
      })

      const result = await GoogleDriveOAuthManager.unlinkAccount(userId)

      expect(result).toEqual({ success: true })
      expect(db.googleDriveUserCredentials.deleteOne).toHaveBeenCalledTimes(1)
    })

    it('succeeds gracefully if account was not linked', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue(null)
      db.googleDriveUserCredentials.deleteOne.mockResolvedValue({
        deletedCount: 0,
      })

      const result = await GoogleDriveOAuthManager.unlinkAccount(userId)

      expect(result).toEqual({ success: true })
      expect(fetchUtils.fetchNothing).not.toHaveBeenCalled()
      expect(db.googleDriveUserCredentials.deleteOne).toHaveBeenCalledTimes(1)
    })
  })

  describe('isLinked', function () {
    it('returns isLinked: true with email and linkedAt when user has credentials', async function () {
      const linkedAt = new Date('2026-08-30T10:00:00Z')
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        googleEmail: 'user@example.com',
        googleUserId: 'google-uid-123',
        encryptedAccessToken: await GoogleDriveOAuthManager.encryptToken('valid-token'),
        linkedAt,
      })

      const status = await GoogleDriveOAuthManager.isLinked(userId)

      expect(status).toEqual({
        isLinked: true,
        turnedOff: false,
        googleEmail: 'user@example.com',
        googleUserId: 'google-uid-123',
        linkedAt,
      })
    })

    it('returns isLinked: false when user has no credentials in DB', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue(null)

      const status = await GoogleDriveOAuthManager.isLinked(userId)

      expect(status).toEqual({
        isLinked: false,
        turnedOff: false,
      })
    })

    it('returns isLinked: false when credentials exist but encryptedAccessToken is missing', async function () {
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: null,
      })

      const status = await GoogleDriveOAuthManager.isLinked(userId)

      expect(status).toEqual({
        isLinked: false,
        turnedOff: false,
      })
    })

    it('works correctly when userId is passed as MockObjectId instance', async function () {
      const objId = new MockObjectId(userId)
      const linkedAt = new Date('2026-08-30T10:00:00Z')
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: objId,
        googleEmail: 'user@example.com',
        googleUserId: 'google-uid-123',
        encryptedAccessToken: await GoogleDriveOAuthManager.encryptToken('valid-token'),
        linkedAt,
      })

      const status = await GoogleDriveOAuthManager.isLinked(objId)

      expect(status).toEqual({
        isLinked: true,
        turnedOff: false,
        googleEmail: 'user@example.com',
        googleUserId: 'google-uid-123',
        linkedAt,
      })
    })

    it('returns isLinked: false and needsReauth: true when token cannot be decrypted', async function () {
      const linkedAt = new Date('2026-08-30T10:00:00Z')
      // Token encrypted with a different secret that is not configured
      const foreignEncryptedToken = legacyEncrypt(
        'some-token',
        'completely-different-unknown-secret-123456'
      )
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        googleEmail: 'user@example.com',
        googleUserId: 'google-uid-123',
        encryptedAccessToken: foreignEncryptedToken,
        linkedAt,
      })

      const status = await GoogleDriveOAuthManager.isLinked(userId)

      expect(status).toEqual({
        isLinked: false,
        turnedOff: false,
        needsReauth: true,
        error: 'token_decryption_failed',
        googleEmail: 'user@example.com',
        googleUserId: 'google-uid-123',
        linkedAt,
      })
    })

  })

  describe('Additional Edge Cases', function () {
    it('encrypts and decrypts complex unicode, JSON strings, and long tokens', async function () {
      const complexString = JSON.stringify({
        sub: '1234567890',
        name: 'Đặng Đình Đô',
        special: '🔑 🔐 🛡️ 🚀 \n \t \r \\ " \' !@#$%^&*()_+',
        nested: { array: [1, 2, 3, 'hello'], bool: true },
      })
      const encrypted = await GoogleDriveOAuthManager.encryptToken(complexString)
      const decrypted = await GoogleDriveOAuthManager.decryptToken(encrypted)
      expect(decrypted).toBe(complexString)
    })

    it('updates encryptedRefreshToken if refresh_token endpoint returns a new refresh token during refresh', async function () {
      const oldRefreshToken = 'old-refresh-token'
      const newRefreshToken = 'new-refresh-token-from-google'
      const newAccessToken = 'new-access-token'
      const encryptedOldRefresh =
        await GoogleDriveOAuthManager.encryptToken(oldRefreshToken)

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: 'expired-access-token',
        encryptedRefreshToken: encryptedOldRefresh,
        tokenExpiry: new Date(Date.now() - 10000),
      })

      fetchUtils.fetchJson.mockResolvedValue({
        access_token: newAccessToken,
        refresh_token: newRefreshToken,
        expires_in: 7200,
      })
      db.googleDriveUserCredentials.updateOne.mockResolvedValue({
        acknowledged: true,
      })

      const token = await GoogleDriveOAuthManager.getValidAccessToken(userId)

      expect(token).toBe(newAccessToken)
      const update = db.googleDriveUserCredentials.updateOne.mock.calls[0][1]
      expect(update.$set.encryptedRefreshToken).toBeDefined()
      const decryptedNewRefresh = await GoogleDriveOAuthManager.decryptToken(
        update.$set.encryptedRefreshToken
      )
      expect(decryptedNewRefresh).toBe(newRefreshToken)
    })

    it('unlinks account revoking refreshToken if accessToken is missing', async function () {
      const refreshToken = '1//refresh-token-alone'
      const encryptedRefreshToken =
        await GoogleDriveOAuthManager.encryptToken(refreshToken)

      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: null,
        encryptedRefreshToken,
      })
      fetchUtils.fetchNothing.mockResolvedValue({})
      db.googleDriveUserCredentials.deleteOne.mockResolvedValue({
        deletedCount: 1,
      })

      const result = await GoogleDriveOAuthManager.unlinkAccount(userId)

      expect(result).toEqual({ success: true })
      expect(fetchUtils.fetchNothing).toHaveBeenCalledTimes(1)
      const [revokeUrl, revokeOpts] = fetchUtils.fetchNothing.mock.calls[0]
      expect(revokeUrl).toBe('https://oauth2.googleapis.com/revoke')
      expect(revokeOpts.body).toBe(
        new URLSearchParams({ token: refreshToken }).toString()
      )
      expect(db.googleDriveUserCredentials.deleteOne).toHaveBeenCalledTimes(1)
    })

    it('revokes the refresh token rather than the access token when both exist, since that revokes the whole grant', async function () {
      const accessToken = 'ya29.access'
      const refreshToken = '1//refresh'
      db.googleDriveUserCredentials.findOne.mockResolvedValue({
        user_id: userId,
        encryptedAccessToken: await GoogleDriveOAuthManager.encryptToken(accessToken),
        encryptedRefreshToken:
          await GoogleDriveOAuthManager.encryptToken(refreshToken),
      })
      fetchUtils.fetchNothing.mockResolvedValue({})
      db.googleDriveUserCredentials.deleteOne.mockResolvedValue({
        deletedCount: 1,
      })

      await GoogleDriveOAuthManager.unlinkAccount(userId)

      expect(fetchUtils.fetchNothing).toHaveBeenCalledTimes(1)
      const [, revokeOpts] = fetchUtils.fetchNothing.mock.calls[0]
      expect(revokeOpts.body).toBe(
        new URLSearchParams({ token: refreshToken }).toString()
      )
    })

    it('handles network error during token exchange in handleOAuthCallback', async function () {
      const state = GoogleDriveOAuthManager.createOAuthState(userId)
      const code = 'code-network-fail'

      fetchUtils.fetchJson.mockRejectedValue(
        new Error('Network error calling Google token endpoint')
      )

      let error
      try {
        await GoogleDriveOAuthManager.handleOAuthCallback(userId, code, state)
      } catch (err) {
        error = err
      }
      expect(error).toBeDefined()
      expect(error.message).toMatch(
        /Network error calling Google token endpoint/i
      )
    })
  })
})
