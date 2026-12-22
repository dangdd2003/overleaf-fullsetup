import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import AccessTokenEncryptor from '@overleaf/access-token-encryptor'

// Runs the real encryptor with the options ModuleSettings builds, so a cipher
// label the library does not accept fails here rather than at link time.
describe('Google Drive token encryptor settings', function () {
  const originalEnv = { ...process.env }
  let mockSettings

  beforeEach(function () {
    mockSettings = {}
    vi.resetModules()
    vi.doMock('@overleaf/settings', () => ({ default: mockSettings }))
  })

  afterEach(function () {
    process.env = { ...originalEnv }
  })

  it('builds options the upstream encryptor accepts and round-trips tokens', async function () {
    process.env.GOOGLE_DRIVE_TOKEN_ENCRYPTION_SECRET = 'generated-secret-0123456789abcdef'
    await import('../../../app/src/ModuleSettings.mjs')

    const encryptor = new AccessTokenEncryptor(mockSettings.googleDriveEncryptorOptions)
    const stored = await encryptor.promises.encryptJson({ accessToken: 'tok' })
    expect(stored.startsWith(`${mockSettings.googleDriveEncryptorOptions.cipherLabel}:`)).toBe(true)
    expect(await encryptor.promises.decryptToJson(stored)).toEqual({
      accessToken: 'tok',
    })
  })

  it('leaves the options unset without a secret', async function () {
    delete process.env.GOOGLE_DRIVE_TOKEN_ENCRYPTION_SECRET
    await import('../../../app/src/ModuleSettings.mjs')
    expect(mockSettings.googleDriveEncryptorOptions).toBeUndefined()
  })
})
