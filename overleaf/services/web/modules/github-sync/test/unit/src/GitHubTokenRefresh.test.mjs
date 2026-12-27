import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const state = vi.hoisted(() => ({
  row: null,
  override: undefined,
  settings: {},
}))

vi.mock('@overleaf/settings', () => ({ default: state.settings }))
vi.mock('@overleaf/logger', () => ({
  default: { info() {}, warn() {}, error() {}, err() {}, debug() {} },
}))
// Reversible stand-in for the encryptor: the real one needs a configured secret
vi.mock('@overleaf/access-token-encryptor', () => ({
  default: class {
    constructor() {}
    get promises() {
      return {
        encryptJson: async payload => `enc:${JSON.stringify(payload)}`,
        decryptToJson: async value => JSON.parse(value.slice(4)),
      }
    }
  },
}))
vi.mock('../../../../admin-user-management/app/src/AdminUserFeatures.mjs', () => ({
  getAdminOverride: async () => ({ githubSync: state.override }),
}))

function matches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some(sub => matches(doc, sub))
    const parts = key.split('.')
    let value = doc
    for (const p of parts) value = value == null ? undefined : value[p]
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('$exists' in cond) return (value !== undefined) === cond.$exists
      if ('$lt' in cond) return value !== undefined && new Date(value) < cond.$lt
    }
    if (cond === null) return value === null || value === undefined
    return String(value) === String(cond)
  })
}
function applySet(doc, set) {
  for (const [key, value] of Object.entries(set)) {
    const parts = key.split('.')
    let target = doc
    for (const p of parts.slice(0, -1)) target = target[p] = target[p] || {}
    target[parts[parts.length - 1]] = value
  }
}

vi.mock('../../../app/src/models/GithubSyncModels.mjs', () => ({
  GithubSyncUserCredentials: {
    findOne: async () => state.row && { ...state.row },
    findOneAndUpdate: async (filter, update) => {
      if (!state.row) return null
      if (filter.$or && !matches(state.row, filter)) return null
      applySet(state.row, update.$set || {})
      return state.row
    },
    updateOne: async (filter, update) => {
      if (state.row && matches(state.row, filter)) applySet(state.row, update.$set || {})
      return { matchedCount: 1 }
    },
    deleteOne: async () => {
      state.row = null
    },
  },
  GithubSyncProjectStates: {},
}))

const USER = '64b000000000000000000009'

describe('GitHub credentials: refresh and reconnect', function () {
  let Manager
  let fetchMock

  beforeEach(async function () {
    state.override = undefined
    state.settings.enableGithubSync = true
    state.settings.githubSync = {
      clientId: 'id',
      clientSecret: 'secret',
      gitBase: 'https://github.example.invalid',
    }
    state.row = {
      user_id: USER,
      githubUsername: 'octo',
      email: 'o@example.com',
      encryptedAccessToken: 'enc:{"accessToken":"old-access"}',
      encryptedRefreshToken: 'enc:{"refreshToken":"old-refresh"}',
      accessTokenExpiresAt: new Date(Date.now() + 60 * 1000),
      refreshTokenExpiresAt: new Date(Date.now() + 86400 * 1000),
      reconnectRequired: false,
      refreshLease: null,
    }
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.resetModules()
    ;({ default: Manager } = await import('../../../app/src/GitHubCredentialsManager.mjs'))
  })

  afterEach(function () {
    vi.unstubAllGlobals()
  })

  const jsonRes = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

  it('uses credentials the caller has read, but refreshes from the stored ones', async function () {
    const read = { ...state.row, encryptedAccessToken: 'enc:{"accessToken":"given"}' }
    expect(
      await Manager.promises.getAccessToken(USER, { ...read, accessTokenExpiresAt: null })
    ).to.equal('given')
    // Refreshed by someone else since the caller read them
    state.row.accessTokenExpiresAt = new Date(Date.now() + 86400 * 1000)
    expect(await Manager.promises.getAccessToken(USER, read)).to.equal('old-access')
    state.override = false
    await expect(Manager.promises.getAccessToken(USER, read)).to.be.rejected
  })

  describe('revoking', function () {
    const revoked = () =>
      fetchMock.mock.calls
        .filter(([, options]) => options.method === 'DELETE')
        .map(([url, { headers, body }]) => ({ url, auth: headers.Authorization, body: JSON.parse(body) }))
    const call = accessToken => ({
      url: 'https://api.example.invalid/applications/id/token',
      auth: `Basic ${Buffer.from('id:secret').toString('base64')}`,
      body: { access_token: accessToken },
    })
    const link = accessToken =>
      Manager.promises.storeCredentials(USER, { githubUserId: 1, githubUsername: 'octo', accessToken })

    beforeEach(function () {
      state.settings.githubSync.apiBase = 'https://api.example.invalid'
      state.row.accessTokenExpiresAt = null
      fetchMock.mockResolvedValue({ ok: true, status: 204 })
    })

    it('cancels the token at GitHub on unlink', async function () {
      await Manager.promises.deleteCredentials(USER)
      expect(state.row).to.equal(null)
      expect(revoked()).to.deep.equal([call('old-access')])
    })

    it('refreshes an expired token first, as GitHub needs a valid one', async function () {
      state.row.accessTokenExpiresAt = new Date(0)
      fetchMock.mockResolvedValueOnce(jsonRes({ access_token: 'fresh-access' }))
      await Manager.promises.deleteCredentials(USER)
      expect(revoked()).to.deep.equal([call('fresh-access')])
    })

    it('unlinks also when GitHub cannot be reached', async function () {
      fetchMock.mockRejectedValue(new Error('network'))
      await Manager.promises.deleteCredentials(USER)
      expect(state.row).to.equal(null)
    })

    it('cancels the old token when the account is linked again, never the new one', async function () {
      await link('new-access')
      expect(revoked()).to.deep.equal([call('old-access')])
      await link('new-access')
      expect(revoked()).to.have.length(1)
    })
  })

  it('tokens without an expiry are used as they are, with no refresh call', async function () {
    state.row.accessTokenExpiresAt = null
    expect(await Manager.promises.getAccessToken(USER)).to.equal('old-access')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refreshes ahead of expiry and stores the rotated refresh token', async function () {
    fetchMock.mockResolvedValueOnce(
      jsonRes({
        access_token: 'new-access',
        expires_in: 28800,
        refresh_token: 'new-refresh',
        refresh_token_expires_in: 15897600,
      })
    )
    expect(await Manager.promises.getAccessToken(USER)).to.equal('new-access')
    expect(state.row.encryptedRefreshToken).to.equal('enc:{"refreshToken":"new-refresh"}')
    expect(state.row.refreshLease).to.equal(null)
    expect(fetchMock.mock.calls[0][1].body.toString()).to.contain('grant_type=refresh_token')
  })

  it('a network failure is transient: credentials are kept and reconnect is not required', async function () {
    fetchMock.mockRejectedValueOnce(new Error('socket hang up'))
    const err = await Manager.promises.getAccessToken(USER).catch(e => e)
    expect(err.code).to.equal('token_refresh_failed')
    expect(err.status).to.equal(503)
    expect(state.row.reconnectRequired).to.equal(false)
    expect(state.row.encryptedRefreshToken).to.equal('enc:{"refreshToken":"old-refresh"}')
  })

  it('a rejected refresh token marks the account reconnectRequired', async function () {
    fetchMock.mockResolvedValueOnce(jsonRes({ error: 'bad_refresh_token' }))
    const err = await Manager.promises.getAccessToken(USER).catch(e => e)
    expect(err.code).to.equal('reconnect_required')
    expect(err.status).to.equal(401)
    expect(state.row.reconnectRequired).to.equal(true)
  })

  it('wrong client credentials on this server do not unlink the account', async function () {
    fetchMock.mockResolvedValueOnce(jsonRes({ error: 'incorrect_client_credentials' }))
    const err = await Manager.promises.getAccessToken(USER).catch(e => e)
    expect(err.code).to.equal('github_config_error')
    expect(state.row.reconnectRequired).to.equal(false)
    expect(state.row.encryptedRefreshToken).to.equal('enc:{"refreshToken":"old-refresh"}')
  })

  it('a flagged account is not used until it is linked again', async function () {
    state.row.reconnectRequired = true
    const err = await Manager.promises.getAccessToken(USER).catch(e => e)
    expect(err.code).to.equal('reconnect_required')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('no credentials at all means reconnect_required, not a generic failure', async function () {
    state.row = null
    const err = await Manager.promises.getAccessToken(USER).catch(e => e)
    expect(err.code).to.equal('reconnect_required')
  })

  it('a live refresh lease from another process is waited on, not spent twice', async function () {
    state.row.refreshLease = {
      token: 'other',
      expiresAt: new Date(Date.now() + 60 * 1000),
    }
    fetchMock.mockResolvedValue(jsonRes({ access_token: 'x' }))
    // Another process holds the lease and never finishes: the caller gets busy
    const err = await Manager.promises.getAccessToken(USER).catch(e => e)
    expect(err.code).to.equal('busy')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
