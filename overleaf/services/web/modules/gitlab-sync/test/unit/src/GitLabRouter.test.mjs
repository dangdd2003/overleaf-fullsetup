import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({ access: vi.fn(), exchange: vi.fn(), store: vi.fn(), user: vi.fn(), audit: vi.fn() }))
vi.mock('../../../app/src/GitLabCredentialsManager.mjs', () => ({ default: { promises: {
  requireAccess: mocks.access, storeCredentials: mocks.store,
} } }))
vi.mock('../../../app/src/GitLabApiManager.mjs', () => ({ GITLAB_COM: 'https://gitlab.com', default: { promises: { getUser: mocks.user } } }))
vi.mock('../../../app/src/GitLabOAuth.mjs', () => ({ default: {
  exchangeCode: mocks.exchange, buildAuthorizeUrl: () => 'https://gitlab.test/authorize',
} }))
vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({ default: { promises: { addEntry: mocks.audit } } }))

const { start, callback, link } = await import('../../../app/src/GitLabRouter.mjs')

function response() {
  return { statusCode: 200, status(n) { this.statusCode = n; return this }, json(body) { this.body = body; return this }, redirect(path) { this.location = path; return this } }
}
function request() {
  return { user: { _id: 'user1' }, i18n: { translate: key => key }, ip: '127.0.0.1', query: { code: 'code', state: 'state' }, session: { gitlabSyncOAuth: { state: 'state', verifier: 'verifier', userId: 'user1', createdAt: Date.now() } } }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.access.mockResolvedValue()
  mocks.exchange.mockResolvedValue({ accessToken: 'access', refreshToken: 'refresh', expiresIn: 7200 })
  mocks.user.mockResolvedValue({ id: 1, username: 'alice', email: 'alice@example.org' })
})

describe('GitLab OAuth start', () => {
  it('goes to GitLab and keeps the state in the session', async () => {
    const req = { ...request(), session: {} }, res = response()
    await start(req, res)
    expect(res.location).toBe('https://gitlab.test/authorize')
    expect(req.session.gitlabSyncOAuth).toMatchObject({ userId: 'user1', state: expect.any(String), verifier: expect.any(String) })
  })
})

describe('GitLab OAuth callback', () => {
  it('consumes state and exchanges the verifier once', async () => {
    const req = request(), res = response()
    await callback(req, res)
    expect(res.location).toBe('/user/settings#project-sync')
    expect(mocks.exchange).toHaveBeenCalledWith({ code: 'code', verifier: 'verifier' })
    expect(req.session.gitlabSyncOAuth).toBeUndefined()
    const second = response()
    await callback(req, second)
    expect(second.location).toBe('/user/settings?gitlab=error#project-sync')
    expect(mocks.exchange).toHaveBeenCalledTimes(1)
  })
  it('rejects a different state or a different logged-in user', async () => {
    for (const change of [req => { req.query.state = 'wrong' }, req => { req.user._id = 'user2' }]) {
      const req = request(), res = response(); change(req)
      await callback(req, res)
      expect(res.location).toBe('/user/settings?gitlab=error#project-sync')
    }
    expect(mocks.exchange).not.toHaveBeenCalled()
  })
  it('checks access again in the callback', async () => {
    mocks.access.mockRejectedValue(Object.assign(new Error('denied'), { code: 'disabled_by_admin', status: 403 }))
    const res = response()
    await callback(request(), res)
    expect(res.location).toBe('/user/settings?gitlab=error#project-sync')
    expect(mocks.store).not.toHaveBeenCalled()
    expect(mocks.exchange).not.toHaveBeenCalled()
  })
})

describe('GitLab own server link', () => {
  const linkRequest = body => ({ user: { _id: 'user1' }, ip: '127.0.0.1', body })

  it('checks the token on the server before storing it', async () => {
    mocks.user.mockResolvedValue({ id: 1, username: 'alice', email: null })
    const res = response()
    await link(linkRequest({ serverUrl: 'https://git.example.org/', accessToken: 'secret' }), res)
    expect(res.body).toEqual({ ok: true })
    expect(mocks.user).toHaveBeenCalledWith({ token: 'secret', serverUrl: 'https://git.example.org' })
    expect(mocks.store).toHaveBeenCalledWith('user1', {
      gitlabUserId: 1, gitlabUsername: 'alice', email: 'alice@users.noreply.git.example.org',
      serverUrl: 'https://git.example.org', accessToken: 'secret',
    })
  })

  it('refuses a missing token and an address without https', async () => {
    for (const [body, code] of [
      [undefined, 'invalidParameters'],
      [{ serverUrl: 'https://git.example.org' }, 'invalidParameters'],
      [{ serverUrl: 'http://git.example.org', accessToken: 't' }, 'invalid_server_address'],
      [{ serverUrl: 'https://git.example.org:8443', accessToken: 't' }, 'invalid_server_address'],
    ]) {
      const res = response()
      await link(linkRequest(body), res)
      expect(res.statusCode).toBe(400)
      expect(res.body.code).toBe(code)
    }
    expect(mocks.user).not.toHaveBeenCalled()
    expect(mocks.store).not.toHaveBeenCalled()
  })

  it('keeps a missing scope apart from a refused token', async () => {
    mocks.user.mockRejectedValue(Object.assign(new Error('no'), { code: 'insufficient_scope', status: 403 }))
    const res = response()
    await link(linkRequest({ serverUrl: 'https://git.example.org', accessToken: 't' }), res)
    expect(res.statusCode).toBe(403)
    expect(res.body.code).toBe('insufficient_scope')
  })

  it('refuses gitlab.com, which is linked by its sign-in', async () => {
    const res = response()
    await link(linkRequest({ serverUrl: 'https://gitlab.com/', accessToken: 't' }), res)
    expect(res.statusCode).toBe(400)
    expect(res.body.code).toBe('cloud_server')
    expect(mocks.user).not.toHaveBeenCalled()
  })

  it('stores nothing when the server refuses the token', async () => {
    mocks.user.mockRejectedValue(Object.assign(new Error('no'), { code: 'reconnect_required', status: 401 }))
    const res = response()
    await link(linkRequest({ serverUrl: 'https://git.example.org', accessToken: 'bad' }), res)
    expect(res.statusCode).toBe(400)
    expect(res.body.code).toBe('token_refused')
    expect(mocks.store).not.toHaveBeenCalled()
  })
})
