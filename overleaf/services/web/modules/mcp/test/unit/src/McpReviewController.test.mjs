import { describe, it, expect, vi, beforeEach } from 'vitest'

const { ReviewService, AiAssistPreference } = vi.hoisted(() => ({
  ReviewService: { listComments: vi.fn(), addComment: vi.fn() },
  AiAssistPreference: { reviewToolsRefusal: vi.fn() },
}))

vi.mock('../../../../collaboration/app/src/ReviewService.mjs', () => {
  class ReviewError extends Error {
    constructor(code, message) {
      super(message)
      this.name = 'ReviewError'
      this.code = code
    }
  }
  return { default: ReviewService, ReviewError }
})
vi.mock('../../../../ai-assist/app/src/AiAssistPreference.mjs', () => ({
  reviewToolsRefusal: AiAssistPreference.reviewToolsRefusal,
}))

const { ReviewError } = await import(
  '../../../../collaboration/app/src/ReviewService.mjs'
)
const { default: McpReviewController, sendReviewError } = await import(
  '../../../app/src/McpReviewController.mjs'
)

function res() {
  return {
    statusCode: 200,
    body: null,
    status(s) {
      this.statusCode = s
      return this
    },
    json(b) {
      this.body = b
      return this
    },
    setHeader() {},
  }
}

function req(overrides = {}) {
  return {
    mcpUserId: 'u1',
    params: { projectId: 'p1' },
    query: {},
    body: {},
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  AiAssistPreference.reviewToolsRefusal.mockResolvedValue(null)
  ReviewService.listComments.mockResolvedValue([])
  ReviewService.addComment.mockResolvedValue({ threadId: 't1' })
})

describe('McpReviewController.listComments', () => {
  it('passes projectId, userId and path and returns the comments', async () => {
    const comments = [{ threadId: 't1', path: '/main.tex' }]
    ReviewService.listComments.mockResolvedValue(comments)
    const r = res()
    await McpReviewController.listComments(
      req({ query: { path: '/main.tex' } }),
      r
    )
    expect(ReviewService.listComments).toHaveBeenCalledWith({
      projectId: 'p1',
      userId: 'u1',
      path: '/main.tex',
    })
    expect(r.body).toEqual({ comments })
  })

  it('rejects an array path with 400', async () => {
    const r = res()
    await McpReviewController.listComments(
      req({ query: { path: ['a.tex', 'b.tex'] } }),
      r
    )
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe('validation_error')
    expect(ReviewService.listComments).not.toHaveBeenCalled()
  })

  it('rejects the switch being off with a disabled review error', async () => {
    AiAssistPreference.reviewToolsRefusal.mockResolvedValue('switch off')
    await expect(
      McpReviewController.listComments(req(), res())
    ).rejects.toMatchObject({ code: 'disabled', message: 'switch off' })
    expect(ReviewService.listComments).not.toHaveBeenCalled()
  })
})

describe('McpReviewController.addComment', () => {
  it('passes all fields to ReviewService and returns the result', async () => {
    const body = {
      path: '/main.tex',
      startLine: 3,
      endLine: 4,
      comment: 'Check this claim.',
    }
    const r = res()
    await McpReviewController.addComment(req({ body }), r)
    expect(ReviewService.addComment).toHaveBeenCalledWith({
      projectId: 'p1',
      userId: 'u1',
      path: '/main.tex',
      startLine: 3,
      endLine: 4,
      comment: 'Check this claim.',
    })
    expect(r.body).toEqual({ threadId: 't1' })
  })

  it('rejects a missing comment with 400 and does not call the service', async () => {
    const r = res()
    await McpReviewController.addComment(
      req({ body: { path: '/main.tex', startLine: 1, endLine: 1 } }),
      r
    )
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe('validation_error')
    expect(ReviewService.addComment).not.toHaveBeenCalled()
  })

  it('rejects the switch being off with a disabled review error', async () => {
    AiAssistPreference.reviewToolsRefusal.mockResolvedValue('switch off')
    await expect(
      McpReviewController.addComment(
        req({ body: { path: '/main.tex', comment: 'x' } }),
        res()
      )
    ).rejects.toMatchObject({ code: 'disabled', message: 'switch off' })
    expect(ReviewService.addComment).not.toHaveBeenCalled()
  })
})

describe('sendReviewError', () => {
  it('maps disabled to 403 forbidden with a hint to use suggest-free edits', () => {
    const r = res()
    sendReviewError(r, new ReviewError('disabled', 'off'))
    expect(r.statusCode).toBe(403)
    expect(r.body.code).toBe('forbidden')
    expect(r.body.message).toBe('off')
    expect(r.body.hint).toMatch(/suggest/)
  })

  it('maps forbidden to 403 forbidden', () => {
    const r = res()
    sendReviewError(r, new ReviewError('forbidden', 'no access'))
    expect(r.statusCode).toBe(403)
    expect(r.body.code).toBe('forbidden')
  })

  it('maps notFound to 404 not_found', () => {
    const r = res()
    sendReviewError(r, new ReviewError('notFound', 'Document not found'))
    expect(r.statusCode).toBe(404)
    expect(r.body.code).toBe('not_found')
  })

  it('maps invalid to 400 validation_error', () => {
    const r = res()
    sendReviewError(r, new ReviewError('invalid', 'bad lines'))
    expect(r.statusCode).toBe(400)
    expect(r.body.code).toBe('validation_error')
  })

  it('maps conflict to 409 conflict with a re-read hint', () => {
    const r = res()
    sendReviewError(r, new ReviewError('conflict', 'changed'))
    expect(r.statusCode).toBe(409)
    expect(r.body.code).toBe('conflict')
    expect(r.body.hint).toMatch(/^Read the lines again/)
  })
})
