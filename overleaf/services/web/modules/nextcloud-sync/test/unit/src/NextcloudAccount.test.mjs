import crypto from 'node:crypto'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import Settings from '@overleaf/settings'
import { getAdminOverride } from '../../../../admin-user-management/app/src/AdminUserFeatures.mjs'
import GuardedHttpClient from '../../../../file-sync/app/src/GuardedHttpClient.mjs'
import { NextcloudCredentials } from '../../../app/src/models/NextcloudSyncModels.mjs'
import Account, { encryptPassword, decryptPassword } from '../../../app/src/NextcloudAccount.mjs'

vi.mock('../../../../admin-user-management/app/src/AdminUserFeatures.mjs', () => ({ getAdminOverride: vi.fn() }))
vi.mock('../../../../file-sync/app/src/GuardedHttpClient.mjs', () => ({ default: { request: vi.fn() } }))
vi.mock('../../../app/src/models/NextcloudSyncModels.mjs', () => ({ NextcloudCredentials: { findOne: vi.fn(), findOneAndUpdate: vi.fn(), updateOne: vi.fn(), deleteOne: vi.fn() } }))

function encryptorOptions(secret) {
  return { cipherLabel: '2026.12-v3', cipherPasswords: { '2026.12-v3': secret } }
}

// The format used before @overleaf/access-token-encryptor
function legacyPassword(password, secret = 'test-nextcloud-secret') {
  const key = Buffer.from(crypto.hkdfSync('sha256', secret, 'nextcloud-sync', 'token-encryption', 32))
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()])
  return ['v1', iv.toString('hex'), cipher.getAuthTag().toString('hex'), data.toString('hex')].join(':')
}

describe('Nextcloud account', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Settings.enableNextcloudSync = true
    Settings.nextcloudSync = { tokenEncryptionSecret: 'test-nextcloud-secret' }
    Settings.nextcloudSyncEncryptorOptions = encryptorOptions('test-nextcloud-secret')
    getAdminOverride.mockResolvedValue({})
  })

  it('encrypts in the upstream access-token-encryptor format and requires a secret', async () => {
    const value = await encryptPassword('password')
    expect(value.startsWith('2026.12-v3:')).to.equal(true)
    expect(value).not.to.contain('password')
    expect(await decryptPassword(value)).to.equal('password')
    expect(await encryptPassword('password')).not.to.equal(value)
    Settings.nextcloudSyncEncryptorOptions = encryptorOptions('another-nextcloud-secret')
    expect(await decryptPassword(value).catch(err => err)).to.be.instanceOf(Error)
    delete Settings.nextcloudSyncEncryptorOptions
    expect(await encryptPassword('password').catch(err => err)).to.have.property('code', 'nextcloud_not_configured')
    expect(() => Account.checkConfigured()).to.throw().with.property('code', 'nextcloud_not_configured')
  })

  it('honors the site flag and the admin switch', async () => {
    Settings.enableNextcloudSync = false
    expect(await Account.hasAccess('u')).to.equal(false)
    Settings.enableNextcloudSync = true
    getAdminOverride.mockResolvedValue({ nextcloudSync: false })
    expect(await Account.hasAccess('u')).to.equal(false)
    getAdminOverride.mockResolvedValue({ nextcloudSync: true })
    expect(await Account.hasAccess('u')).to.equal(true)
    getAdminOverride.mockResolvedValue({})
    expect(await Account.hasAccess('u')).to.equal(true)
  })

  it('stores encrypted credentials and returns a decrypted session', async () => {
    await Account.store('u', { serverUrl: 'https://cloud.example/sub', loginName: 'alice', appPassword: 'password' })
    const stored = NextcloudCredentials.findOneAndUpdate.mock.calls[0][1].$set
    expect(stored.encryptedAppPassword).not.to.contain('password')
    NextcloudCredentials.findOne.mockResolvedValue(stored)
    expect(await Account.session('u')).to.deep.equal({ serverUrl: 'https://cloud.example/sub', loginName: 'alice', appPassword: 'password' })
  })

  it('reads a legacy password and stores it again in the current format', async () => {
    const legacy = legacyPassword('old-password')
    NextcloudCredentials.findOne.mockResolvedValue({ serverUrl: 'https://cloud.example', loginName: 'alice', encryptedAppPassword: legacy })
    expect((await Account.session('u')).appPassword).to.equal('old-password')
    const [filter, { $set }] = NextcloudCredentials.updateOne.mock.calls[0]
    expect(filter).to.deep.equal({ user_id: 'u', encryptedAppPassword: legacy })
    expect($set.encryptedAppPassword.startsWith('2026.12-v3:')).to.equal(true)
    expect(await decryptPassword($set.encryptedAppPassword)).to.equal('old-password')
  })

  it('revokes a legacy password on unlink', async () => {
    NextcloudCredentials.findOne.mockResolvedValue({ serverUrl: 'https://cloud.example', loginName: 'alice', encryptedAppPassword: legacyPassword('old-password') })
    await Account.unlink('u')
    const { headers } = GuardedHttpClient.request.mock.calls[0][1]
    expect(headers.Authorization).to.equal(`Basic ${Buffer.from('alice:old-password').toString('base64')}`)
    expect(NextcloudCredentials.deleteOne).toHaveBeenCalled()
  })

  it('marks corrupted credentials for reconnection', async () => {
    NextcloudCredentials.findOne.mockResolvedValue({ encryptedAppPassword: 'bad' })
    const err = await Account.session('u').catch(err => err)
    expect(err.code).to.equal('reconnect_required')
    expect(NextcloudCredentials.updateOne).toHaveBeenCalledOnce()
  })

  it('revokes the old password when the account is linked again', async () => {
    NextcloudCredentials.findOne.mockResolvedValue({ serverUrl: 'https://old.example', loginName: 'alice', encryptedAppPassword: await encryptPassword('old') })
    await Account.store('u', { serverUrl: 'https://cloud.example', loginName: 'bob', appPassword: 'new' })
    expect(GuardedHttpClient.request).toHaveBeenCalledTimes(1)
    const [url, options] = GuardedHttpClient.request.mock.calls[0]
    expect(url).to.equal('https://old.example/ocs/v2.php/core/apppassword')
    expect(options.headers.Authorization).to.equal(`Basic ${Buffer.from('alice:old').toString('base64')}`)
  })

  it('revokes via the guarded client and deletes even if revocation fails', async () => {
    NextcloudCredentials.findOne.mockResolvedValue({ serverUrl: 'https://cloud.example/sub', loginName: 'alice', encryptedAppPassword: await encryptPassword('pw') })
    GuardedHttpClient.request.mockRejectedValue(new Error('offline'))
    await Account.unlink('u')
    expect(GuardedHttpClient.request).toHaveBeenCalledWith('https://cloud.example/sub/ocs/v2.php/core/apppassword', expect.objectContaining({ method: 'DELETE', headers: { Authorization: `Basic ${Buffer.from('alice:pw').toString('base64')}`, 'OCS-APIREQUEST': 'true' } }))
    expect(NextcloudCredentials.deleteOne).toHaveBeenCalledWith({ user_id: 'u' })
  })
})
