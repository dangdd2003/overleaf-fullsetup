import { describe, it, expect, vi, beforeEach } from 'vitest'
import Settings from '@overleaf/settings'

// Plain copy of a rejection so matchers can compare code and status
async function caught(promise) {
  try {
    await promise
  } catch (err) {
    return { ...err, message: err.message }
  }
  throw new Error('expected a rejection')
}


const hoisted = vi.hoisted(() => ({ override: {} }))

vi.mock('@overleaf/access-token-encryptor', () => ({
  default: class {
    promises = {
      encryptJson: async p =>
        'enc:' + Buffer.from(JSON.stringify(p)).toString('base64'),
      decryptToJson: async e =>
        JSON.parse(Buffer.from(e.slice(4), 'base64').toString()),
    }
  },
}))
vi.mock(
  '../../../../admin-user-management/app/src/AdminUserFeatures.mjs',
  () => ({ getAdminOverride: async () => hoisted.override })
)
const refreshTokens = vi.hoisted(() => vi.fn())
vi.mock('../../../app/src/GiteaOAuth.mjs', () => ({ refreshTokens }))
vi.mock('../../../app/src/models/GiteaSyncModels.mjs', async () => {
  const { createFakeModel } = await import('../fakes/FakeSyncModel.mjs')
  return { GiteaSyncUserCredentials: createFakeModel() }
})

const { default: GiteaCreds } = await import('../../../app/src/GiteaCredentialsManager.mjs')
const { GiteaSyncUserCredentials: Model } = await import(
  '../../../app/src/models/GiteaSyncModels.mjs'
)

const USER = '64b000000000000000000002'
const SERVER_A = 'https://git.example.org'
const SERVER_B = 'https://example.org/gitea'

function fakeGetUser(map) {
  return vi.fn(async (serverUrl, token) => {
    const user = map[`${serverUrl}|${token}`]
    if (!user) {
      throw Object.assign(new Error('unauthorized'), {
        code: 'reconnect_required',
        status: 401,
      })
    }
    return user
  })
}

let getUser
let M

beforeEach(() => {
  Settings.enableGiteaSync = true
  Settings.giteaSyncEncryptorOptions = {
    cipherLabel: '2026.1-v3',
    cipherPasswords: { '2026.1-v3': 'test-secret-at-least-16-chars' },
  }
  hoisted.override = {}
  Model.__reset()
  getUser = fakeGetUser({
    [`${SERVER_A}|tok-a`]: { id: 1, username: 'alice', email: 'a@x.org' },
    [`${SERVER_B}|tok-b`]: { id: 2, username: 'alice2', email: 'b@x.org' },
  })
  M = GiteaCreds.createGiteaCredentialsManager({ getUser }).promises
})

describe('Gitea credentials', function () {
  it('checks the token with the server before storing anything', async function () {
    const err = await M.link(USER, { serverUrl: SERVER_A, accessToken: 'wrong' }).catch(e => e)
    expect(err.code).toBe('reconnect_required')
    expect(err.status).toBe(401)
    expect(Model.__store.size).toBe(0)
  })

  it('stores the token encrypted, with the server it belongs to', async function () {
    await M.link(USER, { serverUrl: `${SERVER_A}/`, accessToken: 'tok-a' })
    const doc = Model.__store.get(USER)
    expect(doc.serverUrl).toBe(SERVER_A)
    expect(doc.encryptedAccessToken).not.toContain('tok-a')
    const got = await M.getAccessToken(USER)
    expect(got).toBe('tok-a')
  })

  it('a server change needs a new token; a bad one leaves the old link intact', async function () {
    await M.link(USER, { serverUrl: SERVER_A, accessToken: 'tok-a' })
    const err = await M.link(USER, { serverUrl: SERVER_B, accessToken: 'tok-a' }).catch(e => e)
    expect(err.code).toBe('reconnect_required')
    expect((await M.getCredentials(USER)).serverUrl).toBe(SERVER_A)
    await M.link(USER, { serverUrl: SERVER_B, accessToken: 'tok-b' })
    expect(await M.getAccessToken(USER)).toBe('tok-b')
    expect((await M.getCredentials(USER)).serverUrl).toBe(SERVER_B)
  })

  it('refuses to link with a clean error when the secret is missing', async function () {
    delete Settings.giteaSyncEncryptorOptions
    expect(
      await caught(M.link(USER, { serverUrl: SERVER_A, accessToken: 'tok-a' }))
    ).toMatchObject({ code: 'gitea_not_configured', status: 503 })
    expect(Model.__store.size).toBe(0)
  })

  it('asks for a reconnect once Gitea refused the token', async function () {
    await M.link(USER, { serverUrl: SERVER_A, accessToken: 'tok-a' })
    await M.markReconnectRequired(USER)
    expect(await caught(M.getAccessToken(USER))).toMatchObject({ code: 'reconnect_required', status: 401 })
    await M.link(USER, { serverUrl: SERVER_A, accessToken: 'tok-a' })
    expect(await M.getAccessToken(USER)).toBe('tok-a')
  })

  it('reports reconnect_required when no account is linked', async function () {
    expect(await caught(M.getAccessToken(USER))).toMatchObject({
      code: 'reconnect_required',
      status: 401,
    })
  })

  it('refuses an oversized or empty token before calling the server', async function () {
    const err = await M.link(USER, { serverUrl: SERVER_A, accessToken: '' }).catch(e => e)
    expect(err.code).toBe('invalidParameters')
    expect(getUser).not.toHaveBeenCalled()
  })
})

describe('gitea.com account', function () {
  const CLOUD = 'https://gitea.com'
  const FRESH = 3600
  const EXPIRING = 60
  const signIn = expiresIn => M.linkCloud(USER, { accessToken: 'AT1', refreshToken: 'RT1', expiresIn })

  beforeEach(() => {
    refreshTokens.mockReset()
    getUser = fakeGetUser({
      [`${CLOUD}|AT1`]: { id: 3, username: 'carol', email: 'c@x.org' },
      [`${SERVER_A}|tok-a`]: { id: 1, username: 'alice', email: 'a@x.org' },
    })
    M = GiteaCreds.createGiteaCredentialsManager({ getUser }).promises
  })

  it('stores the account of the sign-in and uses its token while it is fresh', async function () {
    await signIn(FRESH)
    expect(Model.__store.get(USER)).toMatchObject({ giteaUsername: 'carol', serverUrl: null })
    expect(await M.getAccessToken(USER)).toBe('AT1')
    expect(refreshTokens).not.toHaveBeenCalled()
  })

  it('refreshes once for two callers and keeps the new refresh token', async function () {
    await signIn(EXPIRING)
    refreshTokens.mockResolvedValue({ accessToken: 'AT2', refreshToken: 'RT2', expiresIn: FRESH })
    expect(await Promise.all([M.getAccessToken(USER), M.getAccessToken(USER)])).toEqual(['AT2', 'AT2'])
    expect(refreshTokens.mock.calls).toEqual([['RT1']])
    const saved = Model.__store.get(USER)
    expect(JSON.parse(Buffer.from(saved.encryptedAccessToken.slice(4), 'base64').toString()))
      .toEqual({ accessToken: 'AT2', refreshToken: 'RT2' })
    expect(saved.refreshLeaseExpiresAt).toBeNull()
  })

  it.each([
    [{ dead: true }, 'reconnect_required', true],
    [{ configError: true }, 'gitea_config_error', false],
    [{}, 'gitea_unavailable', false],
  ])('answers a refresh refused with %o', async function (reason, code, reconnect) {
    await signIn(EXPIRING)
    refreshTokens.mockRejectedValue(Object.assign(new Error('x'), reason))
    expect(await caught(M.getAccessToken(USER))).toMatchObject({ code })
    expect(Model.__store.get(USER).reconnectRequired).toBe(reconnect)
  })

  it('never refreshes the token of an own server linked instead', async function () {
    await signIn(EXPIRING)
    const read = { ...Model.__store.get(USER) }
    await M.link(USER, { serverUrl: SERVER_A, accessToken: 'tok-a' })
    expect(await caught(M.getAccessToken(USER, read))).toMatchObject({ code: 'busy' })
    expect(await M.getAccessToken(USER)).toBe('tok-a')
    expect(refreshTokens).not.toHaveBeenCalled()
  })

  it('is refused with a token, before the token is sent', async function () {
    expect(await caught(M.link(USER, { serverUrl: `${CLOUD}/`, accessToken: 'tok' })))
      .toMatchObject({ code: 'cloud_server', status: 400 })
    expect(getUser).not.toHaveBeenCalled()
  })

  it('keeps using a token that was linked before the sign-in existed', async function () {
    await M.link(USER, { serverUrl: SERVER_A, accessToken: 'tok-a' })
    Model.__store.get(USER).serverUrl = CLOUD
    expect(await M.getAccessToken(USER)).toBe('tok-a')
  })
})

describe('Gitea access gate', function () {
  it('denies everything when the site flag is off', async function () {
    Settings.enableGiteaSync = false
    hoisted.override = { giteaSync: true }
    expect(await M.hasAccess(USER)).toBe(false)
  })

  it('denies on an admin override of false', async function () {
    hoisted.override = { giteaSync: false }
    expect(await M.hasAccess(USER)).toBe(false)
  })

  it('grants by default when there is no override', async function () {
    expect(await M.hasAccess(USER)).toBe(true)
  })
})
