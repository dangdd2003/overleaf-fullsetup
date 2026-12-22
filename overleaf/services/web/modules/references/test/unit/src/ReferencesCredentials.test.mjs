import crypto from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const settings = vi.hoisted(() => ({}))
const db = vi.hoisted(() => ({ users: {} }))
vi.mock('@overleaf/settings', () => ({ default: settings }))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  ObjectId: class {
    constructor(id) {
      this.id = id
    }
  },
  db,
}))

const { encryptJson, decryptJson, getCredentials } = await import(
  '../../../app/src/ReferencesCredentials.mjs'
)

// Format used before the switch to @overleaf/access-token-encryptor
function legacyEncrypt(value, secret) {
  const key = crypto.createHash('sha256').update(`references:${secret}`).digest()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
  ])
  return [iv, cipher.getAuthTag(), data].map(b => b.toString('hex')).join(':')
}

const TOKENS = { accessToken: 'a' }

function optionsFor(secret) {
  return {
    cipherLabel: '2026.12-v3',
    cipherPasswords: { '2026.12-v3': secret },
  }
}

describe('ReferencesCredentials', () => {
  beforeEach(() => {
    settings.references = { tokenEncryptionSecret: 'persistent-secret-1234' }
    settings.referencesEncryptorOptions = optionsFor('persistent-secret-1234')
    settings.security = { sessionSecret: 'session-1' }
    db.users.findOne = vi.fn()
    db.users.updateOne = vi.fn(async () => ({ matchedCount: 1 }))
  })

  it('stores tokens in the upstream access-token-encryptor format', async () => {
    const stored = await encryptJson(TOKENS)
    expect(stored.startsWith('2026.12-v3:')).toBe(true)
    expect(stored).not.toContain('"accessToken"')
    expect(await decryptJson(stored)).toEqual(TOKENS)
  })

  it('reads tokens after the session secret changed', async () => {
    const stored = await encryptJson(TOKENS)
    settings.security = { sessionSecret: 'session-2' }
    expect(await decryptJson(stored)).toEqual(TOKENS)
  })

  it('asks to link again when the secret does not fit', async () => {
    const stored = await encryptJson(TOKENS)
    settings.referencesEncryptorOptions = optionsFor('another-secret-12345')
    expect((await decryptJson(stored).catch(err => err)).message).toContain('stored tokens cannot be decrypted')
  })

  it('refuses to store tokens without its own secret', async () => {
    delete settings.referencesEncryptorOptions
    expect((await encryptJson(TOKENS).catch(err => err)).message).toContain('no secret to encrypt reference manager tokens')
  })

  describe('tokens stored in the earlier format', () => {
    it('reads tokens encrypted with the module secret', async () => {
      const legacy = legacyEncrypt(TOKENS, 'persistent-secret-1234')
      expect(await decryptJson(legacy)).toEqual(TOKENS)
    })

    it('reads tokens encrypted with a session secret before the module had one', async () => {
      const legacy = legacyEncrypt(TOKENS, 'session-1')
      expect(await decryptJson(legacy)).toEqual(TOKENS)
    })

    it('asks to link again when no known secret fits', async () => {
      const legacy = legacyEncrypt(TOKENS, 'lost-session-secret')
      const err = await decryptJson(legacy).catch(e => e)
      expect(err).toMatchObject({ code: 'relink' })
    })

    it('rewrites them in the current format on use, without relinking', async () => {
      const legacy = legacyEncrypt(TOKENS, 'persistent-secret-1234')
      db.users.findOne.mockResolvedValue({
        refProviders: { zotero: { accountId: '42', secret: legacy } },
      })

      expect(await getCredentials('u1', 'zotero')).toEqual({
        accountId: '42',
        tokens: TOKENS,
      })
      expect(db.users.updateOne).toHaveBeenCalledTimes(1)
      const [filter, update] = db.users.updateOne.mock.calls[0]
      // Only replaces the value it read
      expect(filter['refProviders.zotero.secret']).toBe(legacy)
      const upgraded = update.$set['refProviders.zotero.secret']
      expect(upgraded.startsWith('2026.12-v3:')).toBe(true)
      expect(await decryptJson(upgraded)).toEqual(TOKENS)
    })

    it('does not rewrite tokens already in the current format', async () => {
      db.users.findOne.mockResolvedValue({
        refProviders: { zotero: { accountId: '42', secret: await encryptJson(TOKENS) } },
      })
      expect((await getCredentials('u1', 'zotero')).tokens).toEqual(TOKENS)
      expect(db.users.updateOne).not.toHaveBeenCalled()
    })

    it('still returns the tokens when the rewrite fails', async () => {
      const legacy = legacyEncrypt(TOKENS, 'persistent-secret-1234')
      db.users.findOne.mockResolvedValue({
        refProviders: { mendeley: { accountId: '7', secret: legacy } },
      })
      db.users.updateOne.mockRejectedValue(new Error('mongo down'))
      expect((await getCredentials('u1', 'mendeley')).tokens).toEqual(TOKENS)
    })
  })
})
