import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import express from 'express'

const LibraryManager = vi.hoisted(() => ({
  LibraryError: class extends Error {
    constructor(code, status = 400) {
      super(code)
      this.code = code
      this.status = status
    }
  },
  addEntries: vi.fn(async (userId, entries) => entries),
  parseInput: vi.fn(),
  fieldsToRecord: fields => fields,
}))
const getAccess = vi.hoisted(() => vi.fn())
const pass = (req, res, next) => next()

vi.mock('../../../app/src/ReferencesAccess.mjs', () => ({ getAccess }))
vi.mock('../../../app/src/LibraryManager.mjs', () => LibraryManager)
vi.mock('../../../../../app/src/Features/Errors/HttpErrorHandler.mjs', () => ({
  default: {
    handleErrorByStatusCode: (req, res, err, status) => res.sendStatus(status),
  },
}))
vi.mock(
  '../../../../../app/src/Features/Authentication/AuthenticationController.mjs',
  () => ({
    default: {
      requireLogin: () => (req, res, next) =>
        req.headers['x-user'] ? next() : res.sendStatus(401),
    },
  })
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
  () => ({ default: { getLoggedInUserId: () => 'u1' } })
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

const { deferLibraryBody, LIBRARY_BODY_LIMIT } =
  await import('../../../app/src/LibraryBodyParser.mjs')
const { default: LibraryRouter } =
  await import('../../../app/src/LibraryRouter.mjs')
const { BibtexItemTooLargeError } =
  await import('../../../../../shared/bibtex/parser/bibtex-stream-parser.mts')

const MB = 1024 * 1024
const APP_LIMIT = 12 * MB

describe('Library request bodies', () => {
  let server, origin

  beforeAll(async () => {
    const app = express()
    deferLibraryBody(app)
    app.use(express.json({ limit: APP_LIMIT }))
    app.post('/other', (req, res) => res.json({}))
    LibraryRouter.apply(app)
    app.use((err, req, res, next) => res.sendStatus(err.status ?? 500))
    await new Promise(resolve => {
      server = app.listen(0, '127.0.0.1', resolve)
    })
    origin = `http://127.0.0.1:${server.address().port}`
  })

  beforeEach(() => {
    getAccess.mockResolvedValue({ library: true, librarySizeBytes: 20 * MB })
  })

  afterAll(() => server.close())

  const post = async (path, body, user = 'u1') => {
    const response = await fetch(origin + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(user && { 'X-User': user }),
      },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    return {
      status: response.status,
      body: text.startsWith('{') ? JSON.parse(text) : text,
    }
  }
  const entries = bytes => ({ entries: [{ note: 'a'.repeat(bytes) }] })

  it('accepts more than the app limit, up to a large Library', async () => {
    const res = await post('/library/references', entries(20 * MB))
    expect(res.status).toBe(200)
    expect(LibraryManager.addEntries.mock.calls[0][2]).toEqual({
      limitBytes: 20 * MB,
    })
  })

  it('refuses more than its own limit', async () => {
    const res = await post('/library/references', entries(LIBRARY_BODY_LIMIT))
    expect(res.status).toBe(413)
  })

  it('does not read a large body before the user is known', async () => {
    const res = await post('/library/references', entries(13 * MB), null)
    expect(res.status).toBe(401)
  })

  it('leaves the app limit on other routes', async () => {
    const res = await post('/other', entries(13 * MB))
    expect(res.status).toBe(413)
  })

  describe('when one entry is too large for the parser', () => {
    beforeEach(() => {
      LibraryManager.parseInput.mockRejectedValue(
        new BibtexItemTooLargeError('bibtex item is too large')
      )
      getAccess.mockResolvedValue({ library: true, librarySizeBytes: 2 * MB })
    })

    it('says the Library limit is reached for text over it', async () => {
      const res = await post('/library/references/parse', {
        text: 'a'.repeat(3 * MB),
      })
      expect(res).toEqual({
        status: 409,
        body: { error: 'library_size_limit_reached' },
      })
    })

    it('calls the entry invalid for text within the limit', async () => {
      const res = await post('/library/references/parse', {
        text: 'a'.repeat(MB),
      })
      expect(res).toEqual({ status: 400, body: { error: 'invalid_entry' } })
    })
  })
})
