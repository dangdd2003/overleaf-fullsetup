import { beforeEach, describe, expect, it, vi } from 'vitest'

const getAccess = vi.hoisted(() => vi.fn())
const LibraryManager = vi.hoisted(() => ({
  LibraryError: class extends Error {},
  listEntries: vi.fn(async () => ({ entries: [], usedBytes: 7 })),
  countTrashed: vi.fn(async () => 4),
}))
const pass = (req, res, next) => next()

vi.mock('../../../app/src/ReferencesAccess.mjs', () => ({ getAccess }))
vi.mock('../../../app/src/LibraryManager.mjs', () => LibraryManager)
vi.mock(
  '../../../../../app/src/Features/Authentication/AuthenticationController.mjs',
  () => ({ default: { requireLogin: () => pass } })
)
vi.mock(
  '../../../../../app/src/Features/Security/RateLimiterMiddleware.mjs',
  () => ({ default: { rateLimit: () => pass } })
)
vi.mock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({
  RateLimiter: class {},
}))
vi.mock(
  '../../../../../app/src/Features/Authentication/SessionManager.mjs',
  () => ({ default: { getLoggedInUserId: session => session.userId } })
)
vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({
  default: {},
}))
vi.mock('../../../../../app/src/Features/Tags/TagsHandler.mjs', () => ({
  default: {},
}))
vi.mock(
  '../../../../../app/src/Features/Project/UserSettingsHelper.mjs',
  () => ({ default: {} })
)

const { default: LibraryRouter } = await import(
  '../../../app/src/LibraryRouter.mjs'
)

const routes = {}
const add = method => (path, ...handlers) => {
  routes[`${method} ${path}`] = handlers
}
LibraryRouter.apply({ get: add('get'), post: add('post'), patch: add('patch') })

async function list(req, path = '/library/references') {
  const res = { status: vi.fn(() => res), json: vi.fn(() => res) }
  for (const handler of routes[`get ${path}`]) {
    const next = vi.fn()
    await handler(req, res, next)
    if (next.mock.calls.length === 0) break
  }
  return res
}

describe('LibraryRouter', () => {
  beforeEach(() => vi.clearAllMocks())

  it('checks access once per request and lists with it', async () => {
    getAccess.mockResolvedValue({
      library: true,
      librarySizeBytes: 100,
    })
    const request = () => ({ session: { userId: 'u1' }, query: {} })
    const res = await list(request())
    expect(getAccess).toHaveBeenCalledTimes(1)
    expect(getAccess).toHaveBeenCalledWith('u1')
    expect(res.json).toHaveBeenCalledWith({
      entries: [],
      usedBytes: 7,
      limitBytes: 100,
    })
    await list(request())
    expect(getAccess).toHaveBeenCalledTimes(2)
  })

  it('counts the references in the trash of the account', async () => {
    getAccess.mockResolvedValue({ library: true })
    const res = await list(
      { session: { userId: 'u1' }, query: {} },
      '/library/references/trashed-count'
    )
    expect(LibraryManager.countTrashed).toHaveBeenCalledWith('u1')
    expect(res.json).toHaveBeenCalledWith({ count: 4 })
  })

  it('answers 403 without My Library', async () => {
    getAccess.mockResolvedValue({ library: false })
    const res = await list({ session: { userId: 'u1' }, query: {} })
    expect(res.status).toHaveBeenCalledWith(403)
    expect(LibraryManager.listEntries).not.toHaveBeenCalled()
  })
})
