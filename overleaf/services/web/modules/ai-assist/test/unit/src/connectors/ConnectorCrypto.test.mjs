import { describe, it, beforeEach, afterEach, vi } from 'vitest'
import { expect } from 'chai'
import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import Settings from '@overleaf/settings'
import {
  adminErrorMessage,
  seal,
  open,
  upgradeStored,
  ConnectorSecretUnavailableError,
} from '../../../../app/src/connectors/ConnectorCrypto.mjs'
import { encryptorOptions, legacySeal } from '../helpers/aiSecrets.mjs'

const SECRET_A = 'ai-secret-a-0123456789abcdef'
const SECRET_B = 'ai-secret-b-fedcba9876543210'
const SESSION = 'session-secret-0123456789'
const CONTEXT = 'aiAssistConnectorCredentials:507f1f77bcf86cd799439011:headers'
const OTHER_CONTEXT =
  'aiAssistConnectorCredentials:507f1f77bcf86cd799439022:headers'

async function failure(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected a rejection')
}

describe('ConnectorCrypto', function () {
  const originalSecurity = Settings.security
  const originalOptions = Settings.aiAssistEncryptorOptions

  beforeEach(function () {
    Settings.security = { sessionSecret: SESSION }
    Settings.aiAssistEncryptorOptions = encryptorOptions(SECRET_A)
  })

  afterEach(function () {
    Settings.security = originalSecurity
    Settings.aiAssistEncryptorOptions = originalOptions
  })

  it('writes the format of the upstream encryptor, without the plain value', async function () {
    const sealed = await seal({ token: 'abc-plain' }, CONTEXT)
    expect(sealed).to.match(/^2026\.12-v3:[0-9a-f]{32}:[^:]+:[0-9a-f]{32}$/)
    expect(sealed).to.not.include('abc-plain')
    const { json } = await new AccessTokenEncryptor(
      Settings.aiAssistEncryptorOptions
    ).promises.decryptToJson(sealed)
    expect(JSON.parse(json)).to.deep.equal({ token: 'abc-plain' })
  })

  it('round-trips any JSON value, whatever the session secret is', async function () {
    for (const value of ['text', 'ünï', 0, false, '', [1, 'b'], { a: { b: null } }]) {
      const sealed = await seal(value, CONTEXT)
      Settings.security = { sessionSecret: `new-container-${Math.random()}` }
      expect(await open(sealed, CONTEXT)).to.deep.equal(value)
    }
  })

  it('seals null and undefined to null and opens an empty field to null', async function () {
    expect(await seal(null, CONTEXT)).to.be.null
    expect(await seal(undefined, CONTEXT)).to.be.null
    for (const empty of [null, undefined, '', 42]) {
      expect(await open(empty, CONTEXT)).to.be.null
    }
  })

  it('refuses a value copied into another record or field', async function () {
    const sealed = await seal({ token: 'secret' }, CONTEXT)
    for (const context of [OTHER_CONTEXT, CONTEXT.replace(/headers$/, 'tokens')]) {
      expect(await failure(open(sealed, context))).to.be.instanceOf(
        ConnectorSecretUnavailableError
      )
    }
  })

  it('refuses a value changed anywhere, and one the encryptor wrote without a mac', async function () {
    const sealed = await seal('sk-1234567890', CONTEXT)
    const [label, salt, data, iv] = sealed.split(':')
    const bytes = Buffer.from(data, 'base64')
    for (let i = 0; i < bytes.length; i++) {
      const changed = Buffer.from(bytes)
      changed[i] ^= 1
      const err = await failure(
        open([label, salt, changed.toString('base64'), iv].join(':'), CONTEXT)
      )
      expect(err, `byte ${i}`).to.be.instanceOf(ConnectorSecretUnavailableError)
    }
    const { promises } = new AccessTokenEncryptor(Settings.aiAssistEncryptorOptions)
    for (const bare of ['sk-1', { json: '"sk-1"' }, { json: '"sk-1"', mac: 'AAAA' }]) {
      expect(
        await failure(open(await promises.encryptJson(bare), CONTEXT))
      ).to.be.instanceOf(ConnectorSecretUnavailableError)
    }
  })

  it('reports a malformed value or another secret as unavailable, asking to enter it again', async function () {
    const sealed = await seal('x', CONTEXT)
    Settings.aiAssistEncryptorOptions = encryptorOptions(SECRET_B)
    for (const value of [sealed, 'invalid-payload', 'iv:tag:ct', 'v2:00', 'v2:a:b:c:d']) {
      const err = await failure(open(value, CONTEXT))
      expect(err, value).to.be.instanceOf(ConnectorSecretUnavailableError)
      expect(err.code).to.equal('SECRET_UNAVAILABLE')
      expect(err.message).to.match(/Enter the key or sign in again/)
    }
  })

  it('says so when the instance has no secret, instead of calling saved values lost', async function () {
    const sealed = await seal('x', CONTEXT)
    Settings.aiAssistEncryptorOptions = undefined
    for (const attempt of [seal('x', CONTEXT), open(sealed, CONTEXT)]) {
      const err = await failure(attempt)
      expect(err).to.not.be.instanceOf(ConnectorSecretUnavailableError)
      expect(err.code).to.equal('SECRET_NOT_CONFIGURED')
      expect(err.message).to.match(/AI_ASSIST_TOKEN_ENCRYPTION_SECRET/)
    }
  })

  it('translates only the unreadable-secret message for the admin page', function () {
    const req = { i18n: { translate: key => `t:${key}` } }
    expect(adminErrorMessage(req, new ConnectorSecretUnavailableError())).to.equal(
      't:ai_assist_saved_secret_unreadable'
    )
    expect(adminErrorMessage(req, new Error('other'))).to.equal('other')
  })

  describe('values sealed with the session secret', function () {
    // Written by the previous version of this module with SESSION and CONTEXT
    const RECORDED = 'v2:c87637a6:e53ce01dd880acdb6f7bf666:919fb2c1155a3ea6f001adea30d414bd:968d943ad5ed3778d9ff623385a59f71bb6d1438'

    it('opens a value the previous version wrote', async function () {
      expect(await open(RECORDED, CONTEXT)).to.deep.equal({ token: 'recorded' })
    })

    it('opens them with the current, upcoming or fallback session secret, even without the new secret', async function () {
      Settings.aiAssistEncryptorOptions = undefined
      const sealed = legacySeal({ token: 'old' }, CONTEXT, SESSION)
      for (const name of ['sessionSecret', 'sessionSecretUpcoming', 'sessionSecretFallback']) {
        Settings.security = { sessionSecret: 'another-secret', [name]: SESSION }
        expect(await open(sealed, CONTEXT)).to.deep.equal({ token: 'old' })
      }
    })

    it('still refuses another record, a changed value and a changed session secret', async function () {
      const sealed = legacySeal('old', CONTEXT, SESSION)
      const flipped = sealed.slice(0, -1) + (sealed.endsWith('0') ? '1' : '0')
      expect(await failure(open(sealed, OTHER_CONTEXT))).to.be.instanceOf(ConnectorSecretUnavailableError)
      expect(await failure(open(flipped, CONTEXT))).to.be.instanceOf(ConnectorSecretUnavailableError)
      Settings.security = { sessionSecret: 'new-container' }
      expect(await failure(open(sealed, CONTEXT))).to.be.instanceOf(ConnectorSecretUnavailableError)
    })

    it('rewrites one in the new format, replacing only the value that was read', async function () {
      const sealed = legacySeal('old', CONTEXT, SESSION)
      const model = { updateOne: vi.fn(() => ({ exec: async () => {} })) }
      expect(await upgradeStored(model, { _id: 'x' }, 'a.key', sealed, CONTEXT)).to.be.true
      const [filter, update] = model.updateOne.mock.calls[0]
      expect(filter).to.deep.equal({ _id: 'x', 'a.key': sealed })
      Settings.security = { sessionSecret: 'new-container' }
      expect(await open(update.$set['a.key'], CONTEXT)).to.equal('old')
    })

    it('leaves values in the new format alone, and never fails the read', async function () {
      const model = {
        updateOne: vi.fn(() => ({ exec: async () => { throw new Error('mongo down') } })),
      }
      expect(await upgradeStored(model, {}, 'k', await seal('x', CONTEXT), CONTEXT)).to.be.false
      expect(await upgradeStored(model, {}, 'k', null, CONTEXT)).to.be.false
      expect(model.updateOne.mock.calls).to.have.lengthOf(0)
      const sealed = legacySeal('old', CONTEXT, SESSION)
      expect(await upgradeStored(model, {}, 'k', sealed, CONTEXT)).to.be.false
      Settings.aiAssistEncryptorOptions = undefined
      expect(await upgradeStored(model, {}, 'k', sealed, CONTEXT)).to.be.false
    })

    it('opens values sealed with the previous raw-password HMAC while sealing with HKDF', async function () {
      const crypto = await import('node:crypto')
      const options = encryptorOptions(SECRET_A)
      const json = JSON.stringify({ token: 'prev-mac' })
      const rawMac = crypto.default
        .createHmac('sha256', SECRET_A)
        .update(JSON.stringify(['ai-assist', CONTEXT, json]))
        .digest('base64')
      const oldSealed = await new AccessTokenEncryptor(options).promises.encryptJson({
        json,
        mac: rawMac,
      })
      expect(await open(oldSealed, CONTEXT)).to.deep.equal({ token: 'prev-mac' })

      const freshSealed = await seal({ token: 'hkdf-mac' }, CONTEXT)
      const { mac: freshMac, json: freshJson } = await new AccessTokenEncryptor(
        options
      ).promises.decryptToJson(freshSealed)
      const freshRawMac = crypto.default
        .createHmac('sha256', SECRET_A)
        .update(JSON.stringify(['ai-assist', CONTEXT, freshJson]))
        .digest('base64')
      expect(freshMac).to.not.equal(freshRawMac)
      expect(await open(freshSealed, CONTEXT)).to.deep.equal({ token: 'hkdf-mac' })
    })
  })
})
