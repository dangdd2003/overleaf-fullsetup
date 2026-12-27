import { describe, it, expect, beforeEach, vi } from 'vitest'
import Router from '../../../app/src/NextcloudRouter.mjs'
import Account from '../../../app/src/NextcloudAccount.mjs'
import GuardedHttpClient from '../../../../file-sync/app/src/GuardedHttpClient.mjs'
import { NextcloudCredentials } from '../../../app/src/models/NextcloudSyncModels.mjs'

vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({ default: { requireLogin: () => () => {} } }))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({ default: { getLoggedInUserId: session => session.userId } }))
vi.mock('../../../../../app/src/Features/Security/RateLimiterMiddleware.mjs', () => ({ default: { rateLimit: () => () => {} } }))
vi.mock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({ RateLimiter: class {} }))
vi.mock('../../../../../app/src/infrastructure/Validation.mjs', () => ({ getRawReqInput: req => req }))
vi.mock('../../../../file-sync/app/src/GuardedHttpClient.mjs', () => ({ default: { request: vi.fn() } }))
vi.mock('../../../app/src/models/NextcloudSyncModels.mjs', () => ({ NextcloudCredentials: { findOne: vi.fn() } }))
vi.mock('../../../app/src/NextcloudProjects.mjs', () => ({ projects: { accountLinked: vi.fn(async () => {}) } }))
vi.mock('../../../app/src/NextcloudAccount.mjs', () => ({ default: { requireAccess: vi.fn(), checkConfigured: vi.fn(), hasAccess: vi.fn(), store: vi.fn(), unlink: vi.fn() } }))

const routes = {}
Router.apply({
  post: (path, ...handlers) => { routes[path] = handlers.at(-1) },
  get: (path, ...handlers) => { routes[path] = handlers.at(-1) },
})
function response() {
  return { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), sendStatus: vi.fn().mockReturnThis() }
}
function json(data) { return { body: Buffer.from(JSON.stringify(data)) } }
const flow = { login: 'https://cloud.example/sub/login', poll: { endpoint: 'https://cloud.example/sub/poll', token: 'poll-secret' } }

describe('Nextcloud login routes', () => {
  beforeEach(() => { vi.clearAllMocks() })
  it('uses the chosen subpath and keeps polling state in the session', async () => {
    const req = { session: { userId: 'u' }, body: { serverUrl: 'https://cloud.example/sub/' } }
    const res = response()
    GuardedHttpClient.request.mockResolvedValueOnce(json(flow))
    await routes['/auth/nextcloud/link'](req, res)
    expect(res.json).toHaveBeenCalledWith({ loginUrl: flow.login })
    expect(GuardedHttpClient.request).toHaveBeenCalledWith('https://cloud.example/sub/index.php/login/v2', expect.objectContaining({ method: 'POST' }))
    GuardedHttpClient.request.mockRejectedValueOnce({ code: 'http_error', status: 404 })
    await routes['/auth/nextcloud/poll'](req, res)
    expect(res.json).toHaveBeenLastCalledWith({ linked: false })
    GuardedHttpClient.request.mockResolvedValueOnce(json({ server: 'https://evil.example', loginName: 'alice', appPassword: 'secret' }))
    await routes['/auth/nextcloud/poll'](req, res)
    expect(Account.store).toHaveBeenCalledWith('u', { serverUrl: 'https://cloud.example/sub', loginName: 'alice', appPassword: 'secret' })
    expect(res.json).toHaveBeenLastCalledWith({ linked: true })
    expect(req.session.nextcloudLogin).to.equal(undefined)
  })
  it('rejects provider URLs outside the original base', async () => {
    const req = { session: { userId: 'u' }, body: { serverUrl: 'https://cloud.example/sub' } }
    const res = response()
    GuardedHttpClient.request.mockResolvedValueOnce(json({ ...flow, poll: { ...flow.poll, endpoint: 'https://cloud.example/sub-evil/poll' } }))
    await routes['/auth/nextcloud/link'](req, res)
    expect(res.status).toHaveBeenCalledWith(503)
    expect(req.session.nextcloudLogin).to.equal(undefined)
  })
  it('names the app to Nextcloud and passes on why a server was refused', async () => {
    const req = { session: { userId: 'u' }, body: { serverUrl: 'https://cloud.example' } }
    GuardedHttpClient.request.mockRejectedValueOnce({ code: 'redirect_refused', status: 302 })
    const res = response()
    await routes['/auth/nextcloud/link'](req, res)
    expect(GuardedHttpClient.request.mock.calls[0][1].headers['User-Agent']).toMatch(/^[\x20-\x7e]+$/)
    expect(res.status).toHaveBeenCalledWith(503)
    expect(res.json.mock.calls[0][0].code).to.equal('redirect_refused')
  })
  it('rejects another user or expired session before making a request', async () => {
    const req = { session: { userId: 'other', nextcloudLogin: { userId: 'u', createdAt: Date.now(), serverUrl: 'https://cloud.example/sub', endpoint: flow.poll.endpoint } } }
    const res = response()
    await routes['/auth/nextcloud/poll'](req, res)
    expect(res.status).toHaveBeenCalledWith(400)
    expect(GuardedHttpClient.request).not.toHaveBeenCalled()
  })
  it('rejects an expired flow without contacting the server', async () => {
    const req = { session: { userId: 'u', nextcloudLogin: { userId: 'u', createdAt: Date.now() - 20 * 60 * 1000, serverUrl: 'https://cloud.example/sub', endpoint: flow.poll.endpoint } } }
    const res = response()
    await routes['/auth/nextcloud/poll'](req, res)
    expect(res.status).toHaveBeenCalledWith(400)
    expect(GuardedHttpClient.request).not.toHaveBeenCalled()
  })
  it('reports account status without revealing credentials', async () => {
    Account.hasAccess.mockResolvedValue(false)
    const linkedAt = new Date('2026-03-04T12:00:00.000Z')
    NextcloudCredentials.findOne.mockResolvedValue({ serverUrl: 'https://cloud.example', loginName: 'alice', encryptedAppPassword: 'cipher', linkedAt, reconnectRequired: true })
    const res = response()
    await routes['/auth/nextcloud/status']({ session: { userId: 'u' } }, res)
    expect(res.json).toHaveBeenCalledWith({ linked: true, username: 'alice', serverUrl: 'https://cloud.example', linkedAt, reconnectRequired: true, turnedOff: true })
  })
})
