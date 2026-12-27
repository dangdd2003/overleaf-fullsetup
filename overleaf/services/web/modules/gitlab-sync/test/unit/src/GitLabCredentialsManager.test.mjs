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


const hoisted = vi.hoisted(() => ({
  override: {},
  refreshTokens: vi.fn(),
  revokeToken: vi.fn(),
}))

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
vi.mock('../../../app/src/models/GitlabSyncModels.mjs', async () => {
  const { createFakeModel } = await import('../fakes/FakeSyncModel.mjs')
  return { GitlabSyncUserCredentials: createFakeModel() }
})
vi.mock('../../../app/src/GitLabOAuth.mjs', async importOriginal => ({
  ...(await importOriginal()),
  refreshTokens: (...args) => hoisted.refreshTokens(...args),
  revokeToken: (...args) => hoisted.revokeToken(...args),
}))

const { default: CredentialsManager } = await import(
  '../../../app/src/GitLabCredentialsManager.mjs'
)
const { GitlabSyncUserCredentials: Model } = await import(
  '../../../app/src/models/GitlabSyncModels.mjs'
)
const { default: encryptorModule } = await import('@overleaf/access-token-encryptor')
void encryptorModule

const M = CredentialsManager.promises
const USER = '64b000000000000000000001'
const FRESH = 3600
const EXPIRING = 60

function stored() {
  const doc = Model.__store.get(USER)
  return doc
    ? JSON.parse(Buffer.from(doc.encryptedTokens.slice(4), 'base64').toString())
    : null
}

async function seed(expiresIn, accessToken = 'AT1', refreshToken = 'RT1') {
  await M.storeCredentials(USER, {
    gitlabUserId: 7,
    gitlabUsername: 'alice',
    email: 'alice@example.org',
    accessToken,
    refreshToken,
    expiresIn,
    scope: ['api'],
  })
}

const ENCRYPTOR_OPTIONS = {
  cipherLabel: '2026.1-v3',
  cipherPasswords: { '2026.1-v3': 'test-secret-at-least-16-chars' },
}

beforeEach(() => {
  Settings.enableGitlabSync = true
  Settings.gitlabSyncEncryptorOptions = ENCRYPTOR_OPTIONS
  hoisted.override = {}
  hoisted.refreshTokens.mockReset()
  hoisted.revokeToken.mockReset()
  Model.__reset()
})

describe('GitLab credentials: refresh', function () {
  it('asks for a reconnect once GitLab refused the token, without refreshing', async function () {
    await seed(FRESH)
    await M.markReconnectRequired(USER)
    expect(await caught(M.getAccessToken(USER))).toMatchObject({ code: 'reconnect_required', status: 401 })
    expect(hoisted.refreshTokens).not.toHaveBeenCalled()
  })

  it('returns the stored token without refreshing when it is not near expiry', async function () {
    await seed(FRESH)
    expect(await M.getAccessToken(USER)).toBe('AT1')
    expect(hoisted.refreshTokens).not.toHaveBeenCalled()
  })

  it('uses credentials the caller has read, but refreshes from the stored ones', async function () {
    await seed(EXPIRING)
    const read = { ...Model.__store.get(USER) }
    // Refreshed by someone else since the caller read them
    await seed(FRESH, 'AT2', 'RT2')
    expect(await M.getAccessToken(USER, read)).toBe('AT2')
    const fresh = { ...Model.__store.get(USER) }
    Model.__reset()
    expect(await M.getAccessToken(USER, fresh)).toBe('AT2')
    hoisted.override = { gitlabSync: false }
    expect(await caught(M.getAccessToken(USER, fresh))).toMatchObject({ code: 'disabled_by_admin' })
  })

  it('refreshes early, five minutes before expiry', async function () {
    await seed(EXPIRING)
    hoisted.refreshTokens.mockResolvedValue({
      accessToken: 'AT2',
      refreshToken: 'RT2',
      expiresIn: 7200,
      scope: ['api'],
    })
    expect(await M.getAccessToken(USER)).toBe('AT2')
    expect(hoisted.refreshTokens).toHaveBeenCalledTimes(1)
    expect(hoisted.refreshTokens).toHaveBeenCalledWith('RT1')
  })

  it('saves the rotated refresh token before the new access token is returned', async function () {
    await seed(EXPIRING)
    hoisted.refreshTokens.mockResolvedValue({
      accessToken: 'AT2',
      refreshToken: 'RT2',
      expiresIn: 7200,
      scope: ['api'],
    })
    await M.getAccessToken(USER)
    expect(stored()).toEqual({ accessToken: 'AT2', refreshToken: 'RT2' })
    expect(Model.__store.get(USER).refreshLeaseExpiresAt).toBeNull()
  })

  it('refreshes once for two concurrent callers', async function () {
    await seed(EXPIRING)
    hoisted.refreshTokens.mockImplementation(
      () =>
        new Promise(resolve =>
          setTimeout(
            () =>
              resolve({ accessToken: 'AT2', refreshToken: 'RT2', expiresIn: 7200, scope: [] }),
            50
          )
        )
    )
    const [a, b] = await Promise.all([M.getAccessToken(USER), M.getAccessToken(USER)])
    expect(a).toBe('AT2')
    expect(b).toBe('AT2')
    expect(hoisted.refreshTokens).toHaveBeenCalledTimes(1)
  })

  it('takes over an expired lease left by a process that died mid-refresh', async function () {
    await seed(EXPIRING)
    Model.__store.get(USER).refreshLeaseExpiresAt = new Date(Date.now() - 1000)
    hoisted.refreshTokens.mockResolvedValue({
      accessToken: 'AT2',
      refreshToken: 'RT2',
      expiresIn: 7200,
      scope: [],
    })
    expect(await M.getAccessToken(USER)).toBe('AT2')
    expect(Model.__store.get(USER).refreshLeaseExpiresAt).toBeNull()
  })

  it('releases the lease and surfaces the error when the save fails after refresh', async function () {
    await seed(EXPIRING)
    hoisted.refreshTokens.mockResolvedValue({
      accessToken: 'AT2',
      refreshToken: 'RT2',
      expiresIn: 7200,
      scope: [],
    })
    const real = Model.updateOne.bind(Model)
    let call = 0
    const spy = vi.spyOn(Model, 'updateOne').mockImplementation((...args) => {
      call++
      // 1: lease acquire, 2: save of the new pair, 3: lease release
      return call === 2 ? Promise.reject(new Error('save crashed')) : real(...args)
    })
    const crash = await caught(M.getAccessToken(USER))
    expect(crash.message).toBe('save crashed')
    spy.mockRestore()
    expect(Model.__store.get(USER).refreshLeaseExpiresAt).toBeNull()
    // The stored pair is still the old one; the provider has rotated it.
    expect(stored().refreshToken).toBe('RT1')
  })

  it('keeps the grant on a transient provider failure', async function () {
    await seed(EXPIRING)
    hoisted.refreshTokens.mockRejectedValue(Object.assign(new Error('x'), { dead: false }))
    const err = await M.getAccessToken(USER).catch(e => e)
    expect(err.code).toBe('gitlab_unavailable')
    expect(err.status).toBe(502)
    expect(err.code).not.toBe('reconnect_required')
    expect(stored().refreshToken).toBe('RT1')
  })

  it('asks to reconnect on invalid_grant', async function () {
    await seed(EXPIRING)
    hoisted.refreshTokens.mockRejectedValue(Object.assign(new Error('x'), { dead: true }))
    const err = await M.getAccessToken(USER).catch(e => e)
    expect(err.code).toBe('reconnect_required')
    expect(err.status).toBe(401)
  })

  it('reports a wrong app secret as a config error, not a reconnect', async function () {
    await seed(EXPIRING)
    hoisted.refreshTokens.mockRejectedValue(
      Object.assign(new Error('x'), { dead: false, configError: true })
    )
    const err = await M.getAccessToken(USER).catch(e => e)
    expect(err.code).toBe('gitlab_config_error')
    expect(err.status).toBe(500)
    expect(stored().refreshToken).toBe('RT1')
  })

  it('treats an unlinked account as reconnect_required', async function () {
    expect(await caught(M.getAccessToken(USER))).toMatchObject({
      code: 'reconnect_required',
    })
  })

  it('clears a dead grant when the account is linked again', async function () {
    await seed(EXPIRING)
    hoisted.refreshTokens.mockRejectedValue(Object.assign(new Error('x'), { dead: true }))
    await M.getAccessToken(USER).catch(() => {})
    await seed(FRESH, 'AT9', 'RT9')
    expect(await M.getAccessToken(USER)).toBe('AT9')
    expect(hoisted.refreshTokens).toHaveBeenCalledTimes(1)
    expect(stored()).toEqual({ accessToken: 'AT9', refreshToken: 'RT9' })
  })
})

describe('GitLab credentials: revoking', function () {
  it('cancels the refresh token on unlink, which outlives the access token', async function () {
    await seed(EXPIRING)
    await M.deleteCredentials(USER)
    expect(Model.__store.size).toBe(0)
    expect(hoisted.revokeToken.mock.calls).toEqual([['RT1']])
  })

  it('unlinks also when GitLab cannot be reached', async function () {
    await seed(FRESH)
    hoisted.revokeToken.mockRejectedValue(new Error('network'))
    await M.deleteCredentials(USER)
    expect(Model.__store.size).toBe(0)
  })

  it('cancels the old tokens when the account is linked again', async function () {
    await seed(FRESH)
    await seed(FRESH, 'AT2', 'RT2')
    expect(hoisted.revokeToken.mock.calls).toEqual([['RT1']])
    expect(stored().refreshToken).toBe('RT2')
  })
})

describe('GitLab credentials: own server', function () {
  const linkOwn = () =>
    M.storeCredentials(USER, {
      gitlabUserId: 7,
      gitlabUsername: 'alice',
      email: 'alice@example.org',
      serverUrl: 'https://git.example.org',
      accessToken: 'PAT',
    })

  it('uses the token as it is and never sends it to GitLab.com', async function () {
    await linkOwn()
    expect(Model.__store.get(USER).serverUrl).toBe('https://git.example.org')
    expect(await M.getAccessToken(USER)).toBe('PAT')
    await M.deleteCredentials(USER)
    expect(hoisted.refreshTokens).not.toHaveBeenCalled()
    expect(hoisted.revokeToken).not.toHaveBeenCalled()
  })

  it('replaces a GitLab.com account, and the other way round', async function () {
    await seed(EXPIRING)
    const read = { ...Model.__store.get(USER) }
    await linkOwn()
    expect(hoisted.revokeToken.mock.calls).toEqual([['RT1']])
    // A sync that started before the change must not get the new server's token
    expect(await caught(M.getAccessToken(USER, read))).toMatchObject({ code: 'busy' })
    await seed(FRESH, 'AT2', 'RT2')
    expect(Model.__store.get(USER).serverUrl).toBeNull()
    expect(await M.getAccessToken(USER)).toBe('AT2')
  })
})

describe('GitLab token encryption secret', function () {
  it('refuses to store tokens with a clean error when the secret is missing', async function () {
    delete Settings.gitlabSyncEncryptorOptions
    expect(
      await caught(
        M.storeCredentials(USER, {
          gitlabUserId: 7,
          gitlabUsername: 'alice',
          email: 'alice@example.org',
          accessToken: 'AT1',
          refreshToken: 'RT1',
          expiresIn: FRESH,
          scope: ['api'],
        })
      )
    ).toMatchObject({ code: 'gitlab_not_configured', status: 503 })
    expect(Model.__store.size).toBe(0)
  })
})

describe('GitLab access gate', function () {
  it('denies everything when the site flag is off', async function () {
    Settings.enableGitlabSync = false
    hoisted.override = { gitlabSync: true }
    expect(await M.hasAccess(USER)).toBe(false)
  })

  it('grants on an admin override of true', async function () {
    hoisted.override = { gitlabSync: true }
    expect(await M.hasAccess(USER)).toBe(true)
  })

  it('denies on an admin override of false', async function () {
    hoisted.override = { gitlabSync: false }
    expect(await M.hasAccess(USER)).toBe(false)
    expect(await caught(M.requireAccess(USER))).toMatchObject({
      code: 'disabled_by_admin',
      status: 403,
    })
  })

  it('grants by default when there is no override', async function () {
    hoisted.override = {}
    expect(await M.hasAccess(USER)).toBe(true)
  })
})
