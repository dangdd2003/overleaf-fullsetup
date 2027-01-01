import { describe, it, beforeEach, afterEach, vi } from 'vitest'
import { expect } from 'chai'
import Settings from '@overleaf/settings'
import OAuth2KeyManager from '../../../../app/src/OAuth2/OAuth2KeyManager.mjs'
import { store, useSecret } from '../helpers/signingKeyStore.mjs'

// The signing key is stored in a fake collection
vi.mock(
  '../../../../../../app/src/infrastructure/mongodb.mjs',
  async importOriginal => ({
    ...(await importOriginal()),
    getCollectionInternal: (await import('../helpers/signingKeyStore.mjs'))
      .getCollectionInternal,
  })
)

const SECRET = 'generated-secret-0123456789abcdef'

// What another process, or this one after a restart, gets
async function loadedKey() {
  OAuth2KeyManager._clearCache()
  return (await OAuth2KeyManager.getJwks()).keys[0]
}

// Every access token carries an exp, so test payloads do too.
const farFutureExp = () => Math.floor(Date.now() / 1000) + 3600

describe('OAuth2KeyManager', () => {
  beforeEach(() => {
    useSecret(SECRET)
    store.doc = null
    OAuth2KeyManager._clearCache()
  })

  afterEach(() => {
    useSecret(SECRET)
    OAuth2KeyManager._clearCache()
  })

  it('generates a valid RS256 keypair and produces JWKS format', async () => {
    const jwks = await OAuth2KeyManager.getJwks()
    expect(jwks).to.have.property('keys').that.is.an('array').with.lengthOf(1)
    expect(jwks.keys[0]).to.include({
      kty: 'RSA',
      use: 'sig',
      alg: 'RS256',
    })
    expect(jwks.keys[0]).to.have.property('kid').that.is.a('string')
    expect(jwks.keys[0]).to.have.property('n').that.is.a('string')
    expect(jwks.keys[0]).to.have.property('e').that.is.a('string')
  })

  it('derives the kid from the public key so a replaced key gets a new kid', async () => {
    const first = await loadedKey()
    // RFC 7638 thumbprint: base64url SHA-256, 43 characters
    expect(first.kid).to.match(/^[A-Za-z0-9_-]{43}$/)
    store.doc = null
    expect((await loadedKey()).kid).to.not.equal(first.kid)
  })

  it('keeps the key in MongoDB, encrypted, across restarts', async () => {
    const first = await loadedKey()
    expect(store.doc.encryptedKey).to.match(/^2027\.1-v3:/)
    expect(store.doc.encryptedKey).to.not.include('PRIVATE KEY')
    expect(await loadedKey()).to.deep.equal(first)
  })

  it('gives processes that start at once the same key', async () => {
    const [first, second] = await Promise.all([loadedKey(), loadedKey()])
    expect(first).to.deep.equal(second)
  })

  it('replaces a key that the secret does not open', async () => {
    const first = await loadedKey()
    useSecret('another-secret-0123456789abcdef')
    const replaced = await loadedKey()
    expect(replaced.kid).to.not.equal(first.kid)
    expect(await loadedKey()).to.deep.equal(replaced)
  })

  it('refuses to work without a secret, and stores nothing', async () => {
    useSecret(undefined)
    let err
    try {
      await loadedKey()
    } catch (e) {
      err = e
    }
    expect(err?.message).to.match(/secret is not configured/)
    expect(store.doc).to.be.null
  })

  it('signs and verifies a JWT payload', async () => {
    const payload = {
      sub: 'user_123',
      iss: 'http://localhost:3000',
      aud: 'http://localhost:3050/mcp',
      scope: 'mcp',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }
    const token = await OAuth2KeyManager.signJwt(payload)
    expect(token).to.be.a('string')
    const parts = token.split('.')
    expect(parts).to.have.lengthOf(3)

    const verified = await OAuth2KeyManager.verifyJwt(token)
    expect(verified.sub).to.equal('user_123')
    expect(verified.aud).to.equal('http://localhost:3050/mcp')
    expect(verified.scope).to.equal('mcp')
  })

  it('rejects an expired or tampered JWT', async () => {
    const expiredPayload = {
      sub: 'user_123',
      exp: Math.floor(Date.now() / 1000) - 10,
    }
    const token = await OAuth2KeyManager.signJwt(expiredPayload)
    let err
    try {
      await OAuth2KeyManager.verifyJwt(token)
    } catch (e) {
      err = e
    }
    expect(err).to.exist
    expect(err.message).to.match(/expired/i)

    // Tampered signature
    const validPayload = {
      sub: 'user_123',
      exp: Math.floor(Date.now() / 1000) + 3600,
    }
    const validToken = await OAuth2KeyManager.signJwt(validPayload)
    const [h, p, s] = validToken.split('.')
    const tamperedToken = `${h}.${p}.${s.slice(0, -4)}XXXX`
    let tamperErr
    try {
      await OAuth2KeyManager.verifyJwt(tamperedToken)
    } catch (e) {
      tamperErr = e
    }
    expect(tamperErr).to.exist
    expect(tamperErr.message).to.match(/Invalid JWT signature/i)
  })

  it('rejects a token with no exp claim, since every access token expires', async () => {
    const token = await OAuth2KeyManager.signJwt({ sub: 'user_123' })
    let err
    try {
      await OAuth2KeyManager.verifyJwt(token)
    } catch (e) {
      err = e
    }
    expect(err).to.exist
    expect(err.message).to.match(/exp/)
  })

  it('rejects token with non-numeric exp claim', async () => {
    const payloadWithInvalidExp = {
      sub: 'user_123',
      exp: 'not-a-number',
    }
    const token = await OAuth2KeyManager.signJwt(payloadWithInvalidExp)
    let err
    try {
      await OAuth2KeyManager.verifyJwt(token)
    } catch (e) {
      err = e
    }
    expect(err).to.exist
    expect(err.message).to.match(/not a number/)
  })

  it('allows expired JWT when ignoreExpiration is true while still checking signature and issuer', async () => {
    const origSiteUrl = Settings.siteUrl
    Settings.siteUrl = undefined
    try {
      const expiredPayload = {
        sub: 'user_123',
        iss: 'http://localhost:3000',
        aud: 'http://localhost:3000/mcp',
        grant_id: 'grant_1',
        exp: Math.floor(Date.now() / 1000) - 60,
      }
      const token = await OAuth2KeyManager.signJwt(expiredPayload)
      const req = {
        protocol: 'http',
        get: h => (h === 'host' ? 'localhost:3000' : ''),
      }

      const verified = await OAuth2KeyManager.verifyJwt(token, req, {
        ignoreExpiration: true,
      })
      expect(verified.grant_id).to.equal('grant_1')

      const [h, p, s] = token.split('.')
      const tampered = `${h}.${p}.${s.slice(0, -4)}XXXX`
      let sigErr
      try {
        await OAuth2KeyManager.verifyJwt(tampered, req, { ignoreExpiration: true })
      } catch (e) {
        sigErr = e
      }
      expect(sigErr?.message).to.match(/Invalid JWT signature/i)

      const wrongHostReq = {
        protocol: 'https',
        get: h => (h === 'host' ? 'other.example.com' : ''),
      }
      let issErr
      try {
        await OAuth2KeyManager.verifyJwt(token, wrongHostReq, {
          ignoreExpiration: true,
        })
      } catch (e) {
        issErr = e
      }
      expect(issErr?.message).to.match(/Invalid JWT issuer/i)
    } finally {
      Settings.siteUrl = origSiteUrl
    }
  })
})
