import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RequestFailedError } from '@overleaf/fetch-utils'
import Settings from '@overleaf/settings'

const mocks = vi.hoisted(() => ({
  auth: {
    canUserReadProject: vi.fn(),
    canUserWriteOrReviewProjectContent: vi.fn(),
    isRestrictedUserForProject: vi.fn(),
    canUserDeleteOrResolveThread: vi.fn(),
    getPrivilegeLevelForProject: vi.fn(),
  },
  checkUserPermissions: vi.fn(),
  getAdminFeatureOverride: vi.fn(),
  getAllRanges: vi.fn(),
  getAllDocs: vi.fn(),
  getAllEntities: vi.fn(),
  docUpdater: {
    flushProjectToMongo: vi.fn(),
    getDocument: vi.fn(),
    addComment: vi.fn(),
    setDocument: vi.fn(),
  },
  chat: { getThreads: vi.fn(), getThread: vi.fn(), deleteThread: vi.fn() },
  emitToRoom: vi.fn(),
  threads: {
    saveCommentMessage: vi.fn(),
    notifyCommentSent: vi.fn(),
    resolveThread: vi.fn(),
    reopenThread: vi.fn(),
  },
  getUsers: vi.fn(),
}))

vi.mock(
  '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs',
  () => ({ default: { promises: mocks.auth } })
)
vi.mock(
  '../../../../../app/src/Features/Authorization/PermissionsManager.mjs',
  () => ({
    default: { promises: { checkUserPermissions: mocks.checkUserPermissions } },
  })
)
vi.mock(
  '../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs',
  () => ({ getAdminFeatureOverride: mocks.getAdminFeatureOverride })
)
vi.mock(
  '../../../../../app/src/Features/Docstore/DocstoreManager.mjs',
  () => ({ default: { promises: { getAllRanges: mocks.getAllRanges } } })
)
vi.mock(
  '../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs',
  () => ({ default: { promises: mocks.docUpdater } })
)
vi.mock(
  '../../../../../app/src/Features/Project/ProjectEntityHandler.mjs',
  () => ({
    default: {
      promises: {
        getAllDocs: mocks.getAllDocs,
        getAllEntities: mocks.getAllEntities,
      },
    },
  })
)
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: { promises: { getProject: async () => ({ owner_ref: 'owner' }) } },
}))
vi.mock('../../../../../app/src/Features/Chat/ChatApiHandler.mjs', () => ({
  default: { promises: mocks.chat },
}))
vi.mock('../../../../../app/src/Features/Chat/ChatManager.mjs', () => ({
  default: { promises: { injectUserInfoIntoThreads: async () => {} } },
}))
vi.mock(
  '../../../../../app/src/Features/Editor/EditorRealTimeController.mjs',
  () => ({ default: { emitToRoom: mocks.emitToRoom } })
)
vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({
  default: { promises: { getUsers: mocks.getUsers } },
}))
vi.mock('../../../app/src/CommentThreads.mjs', () => mocks.threads)

const { default: CommentService } = await import(
  '../../../app/src/CommentService.mjs'
)
const { default: ReviewService } = await import(
  '../../../app/src/ReviewService.mjs'
)

const ANN = '0123456789abcdef01234567'
const scope = { projectId: 'p1', userId: ANN }
const LINES = ['Intro line', 'The quick  fox', 'jumps. The end']
const TEXT = LINES.join('\n')
const THREAD = {
  messages: [
    {
      user: { first_name: 'Ann' },
      content: 'Which fox?',
      timestamp: Date.parse('2025-12-22T10:40:00Z'),
    },
  ],
}

const originalCollaboration = Settings.enableCollaboration
afterEach(() => {
  Settings.enableCollaboration = originalCollaboration
})

beforeEach(() => {
  vi.resetAllMocks()
  Settings.enableCollaboration = true
  mocks.auth.canUserReadProject.mockResolvedValue(true)
  mocks.auth.canUserWriteOrReviewProjectContent.mockResolvedValue(true)
  mocks.auth.isRestrictedUserForProject.mockResolvedValue(false)
  mocks.auth.canUserDeleteOrResolveThread.mockResolvedValue(true)
  mocks.checkUserPermissions.mockResolvedValue(true)
  mocks.getAllDocs.mockResolvedValue({
    '/main.tex': { _id: 'd1', lines: LINES },
    '/a.tex': { _id: 'd2', lines: ['nothing'] },
  })
  mocks.getAllEntities.mockResolvedValue({
    docs: [
      { path: '/main.tex', doc: { _id: 'd1' } },
      { path: '/a.tex', doc: { _id: 'd2' } },
    ],
  })
  mocks.getAllRanges.mockResolvedValue([
    {
      _id: 'd1',
      ranges: {
        comments: [
          { op: { t: 't2', p: TEXT.indexOf('end'), c: 'end' } },
          { op: { t: 't1', p: TEXT.indexOf('fox'), c: 'fox\njumps' } },
        ],
        changes: [
          {
            op: { d: 'brown ', p: TEXT.indexOf('fox') },
            metadata: { user_id: 'anonymous-user' },
          },
          {
            op: { i: 'Intro', p: 0 },
            metadata: { user_id: ANN, ts: '2025-12-22T10:40:00.000Z' },
          },
        ],
      },
    },
  ])
  mocks.chat.getThreads.mockResolvedValue({
    t1: THREAD,
    t2: { ...THREAD, resolved: true },
  })
  mocks.chat.getThread.mockResolvedValue(THREAD)
  mocks.docUpdater.getDocument.mockResolvedValue({ lines: LINES, version: 4 })
  mocks.docUpdater.addComment.mockResolvedValue({})
  mocks.docUpdater.setDocument.mockResolvedValue({})
  mocks.threads.saveCommentMessage.mockResolvedValue({ id: 'm1' })
  mocks.getUsers.mockResolvedValue([
    { _id: ANN, first_name: 'Ann', last_name: 'Lee', email: 'ann@example.com' },
  ])
})

describe('access to comments and reviews', () => {
  const calls = {
    listComments: () => CommentService.listComments(scope),
    reply: () =>
      CommentService.replyToComment({ ...scope, threadId: 't1', comment: 'Hi' }),
    listReviews: () => ReviewService.listReviews(scope),
    addReview: () =>
      ReviewService.addReview({
        ...scope,
        docId: 'd1',
        lines: ['x'],
        version: 4,
      }),
  }

  async function expectRefusals(code, names = Object.keys(calls)) {
    for (const name of names) {
      expect(await calls[name]().catch(e => e), name).toMatchObject({
        code,
        hint: expect.any(String),
      })
    }
    expect(mocks.threads.saveCommentMessage).not.toHaveBeenCalled()
    expect(mocks.docUpdater.setDocument).not.toHaveBeenCalled()
  }

  it('is off where the server has collaboration off', async () => {
    Settings.enableCollaboration = false
    await expectRefusals('disabled')
  })

  it('is off for a user whose switch an admin turned off', async () => {
    mocks.getAdminFeatureOverride.mockImplementation(async (userId, feature) =>
      userId === ANN && feature === 'collaboratorTools' ? false : undefined
    )
    await expectRefusals('disabled')
  })

  it('is closed to users of a view-only link', async () => {
    mocks.auth.isRestrictedUserForProject.mockResolvedValue(true)
    await expectRefusals('forbidden')
  })

  it('lets a viewer read, not write', async () => {
    mocks.auth.canUserWriteOrReviewProjectContent.mockResolvedValue(false)
    await expectRefusals('forbidden', ['reply', 'addReview'])
    await calls.listComments()
    await calls.listReviews()
  })

  it('follows the comment capability of a managed user', async () => {
    mocks.checkUserPermissions.mockResolvedValue(false)
    await expectRefusals('forbidden', ['listComments', 'reply'])
    await calls.listReviews()
  })
})

describe('CommentService', () => {
  it('lists the open threads with their place, text and messages', async () => {
    expect(await CommentService.listComments(scope)).toEqual([
      {
        threadId: 't1',
        path: '/main.tex',
        startLine: 2,
        endLine: 3,
        text: 'fox\njumps',
        messages: [
          {
            author: 'Ann',
            content: 'Which fox?',
            time: '2025-12-22T10:40:00.000Z',
          },
        ],
      },
    ])
    expect(
      await CommentService.listComments({ ...scope, path: 'a.tex' })
    ).toEqual([])
    expect(
      await CommentService.listComments({ ...scope, path: 'no.tex' }).catch(e => e)
    ).toMatchObject({ code: 'notFound' })
  })

  it('lists resolved threads too, marked as resolved, with includeResolved', async () => {
    const all = await CommentService.listComments({ ...scope, includeResolved: true })
    expect(all.find(thread => thread.threadId === 't2')).toMatchObject({ resolved: true })
    expect(all.find(thread => thread.threadId === 't1')).not.toHaveProperty('resolved')
  })

  const comment = {
    ...scope,
    path: 'main.tex',
    startLine: 2,
    endLine: 2,
    oldText: 'quick fox',
    comment: ' Which one? ',
  }

  it('anchors a new thread to the text, whatever its spacing, and notifies', async () => {
    const added = await CommentService.addComment(comment)
    expect(added).toMatchObject({
      path: '/main.tex',
      startLine: 2,
      endLine: 2,
      text: 'quick  fox',
    })
    expect(mocks.docUpdater.addComment).toHaveBeenCalledWith(
      'p1',
      'd1',
      added.threadId,
      ANN,
      TEXT.indexOf('quick'),
      'quick  fox'
    )
    expect(mocks.threads.saveCommentMessage.mock.calls[0][0].content).toBe(
      'Which one?'
    )
    expect(mocks.threads.notifyCommentSent).toHaveBeenCalledTimes(1)
    expect(mocks.docUpdater.setDocument).not.toHaveBeenCalled()
  })

  it('finds text that moved away from the lines only if it is there once', async () => {
    const moved = await CommentService.addComment({
      ...comment,
      oldText: 'jumps',
    })
    expect(moved.startLine).toBe(3)
    for (const [oldText, code] of [
      ['The', 'conflict'],
      ['absent', 'conflict'],
      [' ', 'invalid'],
    ]) {
      expect(
        await CommentService.addComment({
          ...comment,
          startLine: 1,
          endLine: 1,
          oldText,
        }).catch(e => e),
        oldText
      ).toMatchObject({ code, hint: expect.any(String) })
    }
  })

  it('refuses lines outside the document and an empty or huge comment', async () => {
    for (const wrong of [
      { startLine: 0 },
      { endLine: 9 },
      { startLine: 3 },
      { comment: '  ' },
      { comment: 'x'.repeat(10_001) },
    ]) {
      expect(
        await CommentService.addComment({ ...comment, ...wrong }).catch(e => e),
        JSON.stringify(wrong).slice(0, 40)
      ).toMatchObject({ code: 'invalid' })
    }
    expect(mocks.threads.saveCommentMessage).not.toHaveBeenCalled()
  })

  it('removes only its own new thread when the text could not be anchored', async () => {
    mocks.docUpdater.addComment.mockResolvedValue({ conflict: true })
    expect(await CommentService.addComment(comment).catch(e => e)).toMatchObject({
      code: 'conflict',
    })
    const { threadId } = mocks.threads.saveCommentMessage.mock.calls[0][0]
    expect(mocks.chat.deleteThread.mock.calls).toEqual([['p1', threadId]])
    expect(mocks.emitToRoom).toHaveBeenCalledWith(
      'p1',
      'delete-thread',
      threadId
    )
    expect(mocks.threads.notifyCommentSent).not.toHaveBeenCalled()
  })

  it('keeps the thread when it is not known whether the text was anchored', async () => {
    const timeout = new Error('timeout')
    mocks.docUpdater.addComment.mockRejectedValue(timeout)
    expect(await CommentService.addComment(comment).catch(e => e)).toBe(timeout)
    expect(mocks.chat.deleteThread).not.toHaveBeenCalled()
  })

  it('does not report a comment as failed when only saving it failed', async () => {
    mocks.docUpdater.addComment.mockImplementation(async (p, d, threadId) => {
      mocks.docUpdater.getDocument.mockResolvedValue({
        lines: LINES,
        ranges: { comments: [{ op: { t: threadId } }] },
      })
      throw new RequestFailedError('doc', {}, { status: 500 }, '')
    })
    const { threadId } = await CommentService.addComment(comment)
    expect(threadId).toBe(
      mocks.threads.saveCommentMessage.mock.calls[0][0].threadId
    )
    expect(mocks.chat.deleteThread).not.toHaveBeenCalled()
    expect(mocks.threads.notifyCommentSent).toHaveBeenCalledTimes(1)
  })

  it('removes the thread when the comment was refused', async () => {
    const refused = new RequestFailedError('doc', {}, { status: 500 }, '')
    mocks.docUpdater.addComment.mockRejectedValue(refused)
    expect(await CommentService.addComment(comment).catch(e => e)).toBe(refused)
    expect(mocks.chat.deleteThread).toHaveBeenCalledTimes(1)
  })

  it('keeps the thread when the document cannot be read after a failure', async () => {
    const refused = new RequestFailedError('doc', {}, { status: 500 }, '')
    mocks.docUpdater.addComment.mockImplementation(async () => {
      mocks.docUpdater.getDocument.mockRejectedValue(new Error('down'))
      throw refused
    })
    expect(await CommentService.addComment(comment).catch(e => e)).toBe(refused)
    expect(mocks.chat.deleteThread).not.toHaveBeenCalled()
  })

  it('reports the conflict when the new thread cannot be removed', async () => {
    mocks.docUpdater.addComment.mockResolvedValue({ conflict: true })
    mocks.chat.deleteThread.mockRejectedValue(new Error('chat down'))
    expect(await CommentService.addComment(comment).catch(e => e)).toMatchObject({
      code: 'conflict',
    })
  })

  it('replies to an open thread only', async () => {
    const reply = { ...scope, comment: 'The red one' }
    expect(
      await CommentService.replyToComment({ ...reply, threadId: 't1' })
    ).toMatchObject({ threadId: 't1', path: '/main.tex', startLine: 2 })
    expect(mocks.threads.notifyCommentSent).toHaveBeenCalledTimes(1)

    expect(
      await CommentService.replyToComment({ ...reply, threadId: 'unknown' }).catch(e => e)
    ).toMatchObject({ code: 'notFound' })
    mocks.chat.getThread.mockResolvedValue({ ...THREAD, resolved: true })
    expect(
      await CommentService.replyToComment({ ...reply, threadId: 't2' }).catch(e => e)
    ).toMatchObject({ code: 'invalid' })
    expect(mocks.threads.saveCommentMessage).toHaveBeenCalledTimes(1)
  })

  it('reports a thread that chat no longer has as not found', async () => {
    mocks.chat.getThread.mockRejectedValue(
      new RequestFailedError('chat', {}, { status: 404 }, '')
    )
    expect(
      await CommentService.replyToComment({
        ...scope,
        comment: 'The red one',
        threadId: 't1',
      }).catch(e => e)
    ).toMatchObject({ code: 'notFound' })
  })

  it('resolves an open thread and reopens a resolved one', async () => {
    const thread = { ...scope, threadId: 't1' }
    const change = {
      projectId: 'p1',
      docId: 'd1',
      threadId: 't1',
      userId: ANN,
    }
    expect(await CommentService.resolveComment(thread)).toMatchObject({
      resolved: true,
    })
    expect(mocks.threads.resolveThread).toHaveBeenCalledWith(change)
    expect(
      await CommentService.resolveComment({ ...thread, reopen: true }).catch(e => e)
    ).toMatchObject({ code: 'invalid' })

    mocks.chat.getThread.mockResolvedValue({ ...THREAD, resolved: true })
    expect(
      await CommentService.resolveComment({ ...thread, reopen: true })
    ).toMatchObject({ resolved: false })
    expect(mocks.threads.reopenThread).toHaveBeenCalledWith(change)
  })

  it('leaves a thread to those who may resolve it', async () => {
    mocks.auth.canUserDeleteOrResolveThread.mockResolvedValue(false)
    expect(
      await CommentService.resolveComment({ ...scope, threadId: 't1' }).catch(e => e)
    ).toMatchObject({ code: 'forbidden' })
  })

  it('previews a call without writing', async () => {
    expect(await CommentService.previewComment('add', comment)).toMatchObject({
      startLine: 2,
      text: 'quick  fox',
    })
    expect(
      await CommentService.previewComment('resolve', {
        ...scope,
        threadId: 't1',
      })
    ).toMatchObject({ threadId: 't1', messages: [{ content: 'Which fox?' }] })
    expect(mocks.threads.saveCommentMessage).not.toHaveBeenCalled()
    expect(mocks.threads.resolveThread).not.toHaveBeenCalled()
  })
})

describe('ReviewService', () => {
  it('lists the tracked changes in document order, with author and time', async () => {
    expect(await ReviewService.listReviews(scope)).toEqual([
      {
        path: '/main.tex',
        type: 'added',
        startLine: 1,
        endLine: 1,
        text: 'Intro',
        author: 'Ann Lee',
        time: '2025-12-22T10:40:00.000Z',
      },
      {
        path: '/main.tex',
        type: 'deleted',
        startLine: 2,
        endLine: 2,
        text: 'brown ',
        author: 'Unknown user',
        time: null,
      },
    ])
    expect(mocks.getUsers.mock.calls[0][0]).toEqual([ANN])
  })

  const review = {
    ...scope,
    docId: 'd1',
    lines: ['x'],
    version: 4,
    source: 'mcp',
  }

  it('writes the lines as a tracked change of the version they came from', async () => {
    await ReviewService.addReview(review)
    expect(mocks.docUpdater.setDocument).toHaveBeenCalledWith(
      'p1',
      'd1',
      ANN,
      ['x'],
      'mcp',
      true,
      4
    )
  })

  it('reports a document that moved on', async () => {
    mocks.docUpdater.setDocument.mockResolvedValue({ versionConflict: true })
    expect(await ReviewService.addReview(review).catch(e => e)).toMatchObject({
      code: 'conflict',
    })
  })

  it('is off where an admin turned track changes off for the owner, but for Reviewers', async () => {
    mocks.getAdminFeatureOverride.mockImplementation(async (userId, feature) =>
      userId === 'owner' && feature === 'trackChanges' ? false : undefined
    )
    mocks.auth.getPrivilegeLevelForProject.mockResolvedValue('readAndWrite')
    expect(await ReviewService.addReview(review).catch(e => e)).toMatchObject({
      code: 'disabled',
    })
    mocks.auth.getPrivilegeLevelForProject.mockResolvedValue('review')
    await ReviewService.addReview(review)
    expect(mocks.docUpdater.setDocument).toHaveBeenCalledTimes(1)
  })
})
