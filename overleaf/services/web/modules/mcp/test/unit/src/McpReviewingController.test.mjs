import crypto from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  CommentService: {
    listComments: vi.fn(),
    addComment: vi.fn(),
    replyToComment: vi.fn(),
    resolveComment: vi.fn(),
  },
  ReviewService: { listReviews: vi.fn(), addReview: vi.fn() },
  getDocument: vi.fn(),
  getAllEntities: vi.fn(),
}))

vi.mock('../../../../collaboration/app/src/CollaboratorTools.mjs', () => {
  class CollaboratorError extends Error {
    constructor(code, message, hint) {
      super(message)
      this.code = code
      this.hint = hint
    }
  }
  return {
    CollaboratorError,
    normalisePath: path => `/${path.replace(/^\/+/, '')}`,
    documentNotFound: path =>
      new CollaboratorError('notFound', `Document not found: ${path}`, 'look'),
  }
})
vi.mock('../../../../collaboration/app/src/CommentService.mjs', () => ({
  default: mocks.CommentService,
}))
vi.mock('../../../../collaboration/app/src/ReviewService.mjs', () => ({
  default: mocks.ReviewService,
}))
vi.mock(
  '../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs',
  () => ({ default: { promises: { getDocument: mocks.getDocument } } })
)
vi.mock(
  '../../../../../app/src/Features/Project/ProjectEntityHandler.mjs',
  () => ({ default: { promises: { getAllEntities: mocks.getAllEntities } } })
)
vi.mock('../../../app/src/McpFilesController.mjs', () => ({
  contentHash: lines => sha256(lines.join('\n')),
}))

const { CollaboratorError } = await import(
  '../../../../collaboration/app/src/CollaboratorTools.mjs'
)
const { default: McpReviewingController } = await import(
  '../../../app/src/McpReviewingController.mjs'
)

const { CommentService, ReviewService } = mocks
const scope = { projectId: 'p1', userId: 'u1' }

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

async function call(name, { params, query, body } = {}) {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
    setHeader() {},
  }
  await McpReviewingController[name](
    {
      mcpUserId: 'u1',
      params: { projectId: 'p1', ...params },
      query: query ?? {},
      body: body ?? {},
    },
    res
  )
  return res
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('McpReviewingController comments', () => {
  it('lists the comments of one document as the token owner', async () => {
    const comments = [{ threadId: 't1' }]
    CommentService.listComments.mockResolvedValue(comments)
    const res = await call('listComments', { query: { path: '/main.tex' } })
    expect(CommentService.listComments).toHaveBeenCalledWith({
      ...scope,
      path: '/main.tex',
      includeResolved: false,
    })
    expect(res.body).toEqual({ comments })
  })

  it('lists resolved threads when asked to', async () => {
    CommentService.listComments.mockResolvedValue([])
    await call('listComments', { query: { includeResolved: 'true' } })
    expect(CommentService.listComments).toHaveBeenCalledWith({
      ...scope,
      path: undefined,
      includeResolved: true,
    })
  })

  it('refuses a path that is not one string', async () => {
    for (const name of ['listComments', 'listReviews']) {
      const res = await call(name, { query: { path: ['a.tex', 'b.tex'] } })
      expect(res.statusCode).toBe(400)
    }
    expect(CommentService.listComments).not.toHaveBeenCalled()
    expect(ReviewService.listReviews).not.toHaveBeenCalled()
  })

  it('adds a comment on the quoted text', async () => {
    CommentService.addComment.mockResolvedValue({ threadId: 't1' })
    const res = await call('addComment', {
      body: {
        path: '/main.tex',
        startLine: 3,
        endLine: 4,
        oldString: 'this claim',
        comment: 'Source?',
      },
    })
    expect(CommentService.addComment).toHaveBeenCalledWith({
      ...scope,
      path: '/main.tex',
      startLine: 3,
      endLine: 4,
      oldText: 'this claim',
      comment: 'Source?',
    })
    expect(res.body).toEqual({ threadId: 't1' })
  })

  it('refuses a comment without its text or quote', async () => {
    for (const body of [
      { path: '/main.tex', oldString: 'a' },
      { path: '/main.tex', comment: 'a' },
      { oldString: 'a', comment: 'a' },
    ]) {
      expect((await call('addComment', { body })).statusCode).toBe(400)
    }
    expect(CommentService.addComment).not.toHaveBeenCalled()
  })

  it('replies to a thread', async () => {
    CommentService.replyToComment.mockResolvedValue({ threadId: 't1' })
    await call('replyToComment', {
      params: { threadId: 't1' },
      body: { comment: 'Done' },
    })
    expect(CommentService.replyToComment).toHaveBeenCalledWith({
      ...scope,
      threadId: 't1',
      comment: 'Done',
    })
    const res = await call('replyToComment', { params: { threadId: 't1' } })
    expect(res.statusCode).toBe(400)
  })

  it('resolves a thread, or reopens it', async () => {
    CommentService.resolveComment.mockResolvedValue({ resolved: true })
    const params = { threadId: 't1' }
    await call('resolveComment', { params })
    await call('resolveComment', { params, body: { reopen: true } })
    expect(
      CommentService.resolveComment.mock.calls.map(([args]) => args)
    ).toEqual([
      { ...scope, threadId: 't1', reopen: false },
      { ...scope, threadId: 't1', reopen: true },
    ])
    const res = await call('resolveComment', { params, body: { reopen: 'no' } })
    expect(res.statusCode).toBe(400)
  })
})

describe('McpReviewingController reviews', () => {
  beforeEach(() => {
    mocks.getAllEntities.mockResolvedValue({
      docs: [{ path: '/main.tex', doc: { _id: 'd1' } }],
    })
    mocks.getDocument.mockResolvedValue({ lines: ['one', 'two'], version: 7 })
  })

  const body = {
    path: 'main.tex',
    content: 'one\nTWO',
    expectedHash: sha256('one\ntwo'),
  }

  it('lists the tracked changes', async () => {
    ReviewService.listReviews.mockResolvedValue([{ type: 'added' }])
    const res = await call('listReviews')
    expect(ReviewService.listReviews).toHaveBeenCalledWith({
      ...scope,
      path: undefined,
    })
    expect(res.body).toEqual({ reviews: [{ type: 'added' }] })
  })

  it('saves the new text as a review of the version it was made from', async () => {
    const res = await call('addReview', { body })
    expect(ReviewService.addReview).toHaveBeenCalledWith({
      ...scope,
      docId: 'd1',
      lines: ['one', 'TWO'],
      version: 7,
      source: 'mcp',
    })
    expect(res.body).toEqual({ path: '/main.tex', docId: 'd1' })
  })

  it('writes nothing when the document changed since it was read', async () => {
    mocks.getDocument.mockResolvedValue({ lines: ['other'], version: 8 })
    const res = await call('addReview', { body })
    expect(res.statusCode).toBe(409)
    expect(res.body.code).toBe('conflict')
    expect(ReviewService.addReview).not.toHaveBeenCalled()
  })

  it('answers 404 for a path that is no document', async () => {
    const res = await call('addReview', { body: { ...body, path: '/no.tex' } })
    expect(res.statusCode).toBe(404)
    expect(ReviewService.addReview).not.toHaveBeenCalled()
  })

  it('needs the hash of the text the change was made from', async () => {
    const res = await call('addReview', {
      body: { ...body, expectedHash: undefined },
    })
    expect(res.statusCode).toBe(400)
  })
})

describe('McpReviewingController refusals', () => {
  it('answers each refusal with its status, message and hint', async () => {
    for (const [code, status] of [
      ['disabled', 403],
      ['forbidden', 403],
      ['notFound', 404],
      ['invalid', 400],
      ['conflict', 409],
    ]) {
      CommentService.listComments.mockRejectedValue(
        new CollaboratorError(code, 'No.', 'Do this.')
      )
      const res = await call('listComments')
      expect(res.statusCode, code).toBe(status)
      expect(res.body).toMatchObject({ message: 'No.', hint: 'Do this.' })
    }
  })

  it('leaves other errors to the MCP handler', async () => {
    CommentService.listComments.mockRejectedValue(new Error('boom'))
    expect(await call('listComments').catch(e => e)).toMatchObject({
      message: 'boom',
    })
  })
})
