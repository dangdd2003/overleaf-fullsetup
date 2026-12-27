import { describe, it, expect, beforeEach, vi } from 'vitest'

const fetchJson = vi.fn()
const fetchNothing = vi.fn()
const fetchStream = vi.fn()
const getValidAccessToken = vi.fn(async () => 'tok')
const refreshAccessToken = vi.fn(async () => 'fresh')

vi.mock('@overleaf/fetch-utils', () => ({ fetchJson, fetchNothing, fetchStream }))
vi.mock('@overleaf/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('@overleaf/settings', () => ({
  default: { googleDrive: { folderName: 'Overleaf' } },
}))
vi.mock('../../../app/src/GoogleDriveOAuthManager.mjs', () => ({
  default: { getValidAccessToken, getCleanupAccessToken: getValidAccessToken, refreshAccessToken },
}))
vi.mock('../../../app/src/GoogleDriveRateLimiter.mjs', () => ({
  default: { acquire: vi.fn(async () => {}) },
}))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db: { googleDriveUserCredentials: { findOne: vi.fn(), updateOne: vi.fn() } },
  ObjectId: { isValid: () => true },
}))

const userId = '60d5ecb8b392d40015b6d5a1'

function httpError(status, extra = {}) {
  return Object.assign(new Error(`HTTP ${status}`), {
    status,
    response: { status, headers: new Map(extra.headers ?? []) },
    body: extra.body,
  })
}

describe('GoogleDriveClient', function () {
  let createDriveClient

  beforeEach(async function () {
    vi.clearAllMocks()
    ;({ createDriveClient } = await import('../../../app/src/GoogleDriveClient.mjs'))
  })

  it('uploads a small file in one multipart request', async function () {
    fetchJson.mockResolvedValueOnce({ id: 'f1', md5Checksum: 'm' })
    const drive = createDriveClient(userId)
    const meta = await drive.createFile('a.tex', 'p1', Buffer.from('hi'))
    expect(meta.id).toBe('f1')
    expect(fetchJson).toHaveBeenCalledTimes(1)
    expect(fetchJson.mock.calls[0][0]).toContain('uploadType=multipart')
  })

  it('uses a resumable session above the multipart limit', async function () {
    fetchNothing.mockResolvedValueOnce({
      headers: new Map([['location', 'https://upload.example/session']]),
    })
    fetchJson.mockResolvedValueOnce({ id: 'f2', md5Checksum: 'm' })
    const drive = createDriveClient(userId)
    await drive.updateFile('f2', Buffer.alloc(6 * 1024 * 1024))
    expect(fetchNothing.mock.calls[0][0]).toContain('uploadType=resumable')
    expect(fetchJson.mock.calls[0][0]).toBe('https://upload.example/session')
    expect(fetchJson.mock.calls[0][1].method).toBe('PUT')
  })

  it('maps a 403 rate limit that outlasts the retries to 429 with a delay', async function () {
    const limited = httpError(403, {
      body: JSON.stringify({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }),
      headers: [['Retry-After', '0']],
    })
    fetchJson.mockRejectedValue(limited)
    const drive = createDriveClient(userId)
    const err = await drive.getFile('f1').catch(e => e)
    expect(err.code).toBe('rate_limited')
    expect(err.status).toBe(429)
    expect(err.retryAfterMs).toBe(0)
  })

  it('refreshes the token once after a 401 and retries', async function () {
    fetchJson.mockRejectedValueOnce(httpError(401)).mockResolvedValueOnce({ id: 'f1' })
    const drive = createDriveClient(userId)
    expect(await drive.getFile('f1')).toEqual({ id: 'f1' })
    expect(refreshAccessToken).toHaveBeenCalledTimes(1)
  })

  it('turns a second 401 into reconnect_required', async function () {
    fetchJson.mockRejectedValue(httpError(401))
    const drive = createDriveClient(userId)
    const err = await drive.getFile('f1').catch(e => e)
    expect(err.code).toBe('reconnect_required')
    expect(err.status).toBe(401)
  })

  it('reads every page of a children query', async function () {
    fetchJson
      .mockResolvedValueOnce({ files: [{ id: 'a' }], nextPageToken: 'p2' })
      .mockResolvedValueOnce({ files: [{ id: 'b' }] })
    const drive = createDriveClient(userId)
    const files = await drive.listChildren(['parent'])
    expect(files.map(f => f.id)).toEqual(['a', 'b'])
    expect(fetchJson).toHaveBeenCalledTimes(2)
  })
})
