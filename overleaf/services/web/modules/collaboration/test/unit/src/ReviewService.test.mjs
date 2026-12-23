import { vi, describe, it, expect, beforeEach } from 'vitest'
import {
  ReviewError,
  MAX_COMMENT_LENGTH,
  listComments,
  addComment,
  suggestEdit,
} from '../../../app/src/ReviewService.mjs'

const mocks = vi.hoisted(() => {
  return {
    settings: { enableCollaboration: true },
    AuthorizationManager: {
      promises: {
        canUserReadProject: vi.fn(),
        canUserWriteOrReviewProjectContent: vi.fn(),
        isRestrictedUserForProject: vi.fn(),
      },
    },
    PermissionsManager: {
      promises: { checkUserPermissions: vi.fn() },
    },
    ChatApiHandler: {
      promises: { getThreads: vi.fn(), deleteThread: vi.fn() },
    },
    ChatManager: {
      promises: { injectUserInfoIntoThreads: vi.fn() },
    },
    DocstoreManager: {
      promises: { getAllRanges: vi.fn() },
    },
    DocumentUpdaterHandler: {
      promises: {
        flushProjectToMongo: vi.fn(),
        getDocument: vi.fn(),
        addComment: vi.fn(),
        setDocument: vi.fn(),
      },
    },
    EditorRealTimeController: {
      emitToRoom: vi.fn(),
    },
    ProjectEntityHandler: {
      promises: { getAllDocs: vi.fn() },
    },
    ProjectGetter: {
      promises: { getProject: vi.fn() },
    },
    getAdminFeatureOverride: vi.fn(),
    saveCommentMessage: vi.fn(),
    notifyCommentSent: vi.fn(),
  }
})

vi.mock('@overleaf/settings', () => ({ default: mocks.settings }))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  ObjectId: class {
    toString() {
      return 'thread-1'
    }
  },
}))
vi.mock(
  '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs',
  () => ({ default: mocks.AuthorizationManager })
)
vi.mock(
  '../../../../../app/src/Features/Authorization/PermissionsManager.mjs',
  () => ({ default: mocks.PermissionsManager })
)
vi.mock('../../../../../app/src/Features/Chat/ChatApiHandler.mjs', () => ({
  default: mocks.ChatApiHandler,
}))
vi.mock('../../../../../app/src/Features/Chat/ChatManager.mjs', () => ({
  default: mocks.ChatManager,
}))
vi.mock('../../../../../app/src/Features/Docstore/DocstoreManager.mjs', () => ({
  default: mocks.DocstoreManager,
}))
vi.mock(
  '../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs',
  () => ({ default: mocks.DocumentUpdaterHandler })
)
vi.mock(
  '../../../../../app/src/Features/Editor/EditorRealTimeController.mjs',
  () => ({ default: mocks.EditorRealTimeController })
)
vi.mock(
  '../../../../../app/src/Features/Project/ProjectEntityHandler.mjs',
  () => ({ default: mocks.ProjectEntityHandler })
)
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: mocks.ProjectGetter,
}))
vi.mock(
  '../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs',
  () => ({ getAdminFeatureOverride: mocks.getAdminFeatureOverride })
)
vi.mock('../../../app/src/CommentMessages.mjs', () => ({
  saveCommentMessage: mocks.saveCommentMessage,
  notifyCommentSent: mocks.notifyCommentSent,
}))

const { AuthorizationManager, PermissionsManager } = mocks
const { ChatApiHandler, ChatManager, DocstoreManager } = mocks
const { DocumentUpdaterHandler, EditorRealTimeController } = mocks
const { ProjectEntityHandler, ProjectGetter } = mocks

// Lines are 'Alpha', 'Beta gamma', 'Delta', 'Epsilon'. Offsets: 0, 6, 17, 23.
const LINES = ['Alpha', 'Beta gamma', 'Delta', 'Epsilon']

function allowAll() {
  AuthorizationManager.promises.canUserReadProject.mockResolvedValue(true)
  AuthorizationManager.promises.canUserWriteOrReviewProjectContent.mockResolvedValue(
    true
  )
  AuthorizationManager.promises.isRestrictedUserForProject.mockResolvedValue(
    false
  )
  PermissionsManager.promises.checkUserPermissions.mockResolvedValue(true)
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.settings.enableCollaboration = true
  allowAll()
  ProjectEntityHandler.promises.getAllDocs.mockResolvedValue({
    '/main.tex': { _id: 'doc-1', lines: LINES },
    '/other.tex': { _id: 'doc-2', lines: ['Other doc'] },
  })
  DocumentUpdaterHandler.promises.getDocument.mockResolvedValue({
    lines: LINES,
  })
  DocumentUpdaterHandler.promises.addComment.mockResolvedValue({})
  DocumentUpdaterHandler.promises.flushProjectToMongo.mockResolvedValue()
  DocumentUpdaterHandler.promises.setDocument.mockResolvedValue({ ok: true })
  ChatApiHandler.promises.deleteThread.mockResolvedValue()
  ChatApiHandler.promises.getThreads.mockResolvedValue({})
  ChatManager.promises.injectUserInfoIntoThreads.mockResolvedValue()
  DocstoreManager.promises.getAllRanges.mockResolvedValue([])
  ProjectGetter.promises.getProject.mockResolvedValue({ owner_ref: 'owner-1' })
  mocks.getAdminFeatureOverride.mockResolvedValue(undefined)
  mocks.saveCommentMessage.mockResolvedValue({ id: 'message-1' })
})

describe('listComments', () => {
  beforeEach(() => {
    DocstoreManager.promises.getAllRanges.mockResolvedValue([
      {
        _id: 'doc-1',
        ranges: {
          comments: [
            { op: { p: 6, c: 'Beta gamma', t: 'thread-a' } },
            { op: { p: 0, c: 'Alpha', t: 'thread-b' } },
            { op: { p: 0, c: 'Alpha', t: 'thread-resolved' } },
            { op: { p: 6, c: 'Beta', t: 'thread-missing' } },
          ],
        },
      },
      {
        _id: 'doc-2',
        ranges: {
          comments: [{ op: { p: 0, c: 'Other', t: 'thread-c' } }],
        },
      },
    ])
    ChatApiHandler.promises.getThreads.mockResolvedValue({
      'thread-a': {
        messages: [
          {
            user: { first_name: 'Ann', last_name: 'Lee' },
            content: 'Fix this',
          },
          { content: 'Also this' },
        ],
      },
      'thread-b': {
        messages: [{ user: { first_name: 'Bob' }, content: 'Check' }],
      },
      'thread-resolved': {
        resolved: true,
        messages: [{ content: 'Done' }],
      },
      'thread-c': {
        messages: [{ content: 'Other comment' }],
      },
    })
  })

  it('refuses when collaboration is off', async () => {
    mocks.settings.enableCollaboration = false
    await expect(
      listComments({ projectId: 'project-1', userId: 'user-1' })
    ).rejects.toMatchObject({ code: 'disabled' })
  })

  it('refuses a user without read access', async () => {
    AuthorizationManager.promises.canUserReadProject.mockResolvedValue(false)
    await expect(
      listComments({ projectId: 'project-1', userId: 'user-1' })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('refuses a restricted user', async () => {
    AuthorizationManager.promises.isRestrictedUserForProject.mockResolvedValue(
      true
    )
    await expect(
      listComments({ projectId: 'project-1', userId: 'user-1' })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('refuses when the chat permission is refused', async () => {
    PermissionsManager.promises.checkUserPermissions.mockResolvedValue(false)
    await expect(
      listComments({ projectId: 'project-1', userId: 'user-1' })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(PermissionsManager.promises.checkUserPermissions).toHaveBeenCalledWith(
      { _id: 'user-1' },
      ['chat']
    )
  })

  it('flushes to mongo before reading the ranges', async () => {
    await listComments({ projectId: 'project-1', userId: 'user-1' })
    const flush =
      DocumentUpdaterHandler.promises.flushProjectToMongo.mock
        .invocationCallOrder[0]
    const ranges =
      DocstoreManager.promises.getAllRanges.mock.invocationCallOrder[0]
    expect(flush).toBeLessThan(ranges)
    expect(DocumentUpdaterHandler.promises.flushProjectToMongo).toHaveBeenCalledWith(
      'project-1'
    )
  })

  it('returns open threads in document order', async () => {
    const found = await listComments({
      projectId: 'project-1',
      userId: 'user-1',
    })
    expect(found).toEqual([
      {
        threadId: 'thread-b',
        path: '/main.tex',
        startLine: 1,
        endLine: 1,
        text: 'Alpha',
        messages: [{ author: 'Bob', content: 'Check' }],
      },
      {
        threadId: 'thread-a',
        path: '/main.tex',
        startLine: 2,
        endLine: 2,
        text: 'Beta gamma',
        messages: [
          { author: 'Ann Lee', content: 'Fix this' },
          { author: 'Unknown user', content: 'Also this' },
        ],
      },
      {
        threadId: 'thread-c',
        path: '/other.tex',
        startLine: 1,
        endLine: 1,
        text: 'Other',
        messages: [{ author: 'Unknown user', content: 'Other comment' }],
      },
    ])
  })

  it('leaves out resolved threads and ranges without a thread', async () => {
    const found = await listComments({
      projectId: 'project-1',
      userId: 'user-1',
    })
    const ids = found.map(thread => thread.threadId)
    expect(ids).not.toContain('thread-resolved')
    expect(ids).not.toContain('thread-missing')
  })

  it('narrows to one document with a leading slash', async () => {
    const found = await listComments({
      projectId: 'project-1',
      userId: 'user-1',
      path: '/other.tex',
    })
    expect(found.map(thread => thread.threadId)).toEqual(['thread-c'])
  })

  it('narrows to one document without a leading slash', async () => {
    const found = await listComments({
      projectId: 'project-1',
      userId: 'user-1',
      path: 'other.tex',
    })
    expect(found.map(thread => thread.threadId)).toEqual(['thread-c'])
  })

  it('throws notFound for an unknown path', async () => {
    await expect(
      listComments({
        projectId: 'project-1',
        userId: 'user-1',
        path: 'missing.tex',
      })
    ).rejects.toMatchObject({ code: 'notFound' })
  })
})

describe('addComment', () => {
  const base = {
    projectId: 'project-1',
    userId: 'user-1',
    path: '/main.tex',
    startLine: 2,
    endLine: 2,
    oldText: 'gamma',
    comment: 'Nice',
  }

  it('lets a user with only review access comment', async () => {
    AuthorizationManager.promises.canUserWriteOrReviewProjectContent.mockResolvedValue(
      true
    )
    AuthorizationManager.promises.canUserReadProject.mockResolvedValue(false)
    await addComment(base)
    expect(
      AuthorizationManager.promises.canUserWriteOrReviewProjectContent
    ).toHaveBeenCalledWith('user-1', 'project-1', null)
    expect(PermissionsManager.promises.checkUserPermissions).toHaveBeenCalledWith(
      { _id: 'user-1' },
      ['comment']
    )
    expect(DocumentUpdaterHandler.promises.addComment).toHaveBeenCalled()
  })

  it('refuses a user who cannot write or review', async () => {
    AuthorizationManager.promises.canUserWriteOrReviewProjectContent.mockResolvedValue(
      false
    )
    await expect(addComment(base)).rejects.toMatchObject({
      code: 'forbidden',
    })
    expect(DocumentUpdaterHandler.promises.addComment).not.toHaveBeenCalled()
  })

  it('refuses a restricted user', async () => {
    AuthorizationManager.promises.isRestrictedUserForProject.mockResolvedValue(
      true
    )
    await expect(addComment(base)).rejects.toMatchObject({
      code: 'forbidden',
    })
  })

  it('refuses when collaboration is off', async () => {
    mocks.settings.enableCollaboration = false
    await expect(addComment(base)).rejects.toMatchObject({
      code: 'disabled',
    })
  })

  it('refuses an empty comment', async () => {
    await expect(
      addComment({ ...base, comment: '   ' })
    ).rejects.toMatchObject({ code: 'invalid' })
  })

  it('refuses a comment longer than the maximum', async () => {
    await expect(
      addComment({ ...base, comment: 'x'.repeat(MAX_COMMENT_LENGTH + 1) })
    ).rejects.toMatchObject({ code: 'invalid' })
  })

  it('throws notFound for a missing document', async () => {
    await expect(
      addComment({ ...base, path: '/missing.tex' })
    ).rejects.toMatchObject({ code: 'notFound' })
  })

  it.each([
    ['a start line below 1', { startLine: 0, endLine: 1 }],
    ['an end line past the last line', { startLine: 1, endLine: 9 }],
    ['an end line before the start line', { startLine: 3, endLine: 2 }],
    ['a fractional line', { startLine: 1.5, endLine: 2 }],
  ])('refuses %s', async (_, lines) => {
    await expect(
      addComment({ ...base, ...lines, oldText: undefined })
    ).rejects.toMatchObject({ code: 'invalid' })
    expect(DocumentUpdaterHandler.promises.addComment).not.toHaveBeenCalled()
  })

  it('anchors the quoted text inside the lines', async () => {
    const result = await addComment(base)
    expect(DocumentUpdaterHandler.promises.addComment).toHaveBeenCalledWith(
      'project-1',
      'doc-1',
      'thread-1',
      'user-1',
      11,
      'gamma'
    )
    expect(result).toEqual({
      threadId: 'thread-1',
      path: '/main.tex',
      startLine: 2,
      endLine: 2,
      text: 'gamma',
    })
  })

  it('falls back to one exact match elsewhere in the document', async () => {
    const result = await addComment({
      ...base,
      startLine: 1,
      endLine: 1,
      oldText: 'Delta',
    })
    expect(DocumentUpdaterHandler.promises.addComment).toHaveBeenCalledWith(
      'project-1',
      'doc-1',
      'thread-1',
      'user-1',
      17,
      'Delta'
    )
    expect(result.startLine).toBe(3)
  })

  it('refuses ambiguous quoted text and saves nothing', async () => {
    DocumentUpdaterHandler.promises.getDocument.mockResolvedValue({
      lines: ['Same', 'Other', 'Same'],
    })
    await expect(
      addComment({ ...base, startLine: 2, endLine: 2, oldText: 'Same' })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(mocks.saveCommentMessage).not.toHaveBeenCalled()
    expect(DocumentUpdaterHandler.promises.addComment).not.toHaveBeenCalled()
  })

  it('refuses absent quoted text and saves nothing', async () => {
    await expect(
      addComment({ ...base, oldText: 'missing' })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(mocks.saveCommentMessage).not.toHaveBeenCalled()
  })

  it('uses the whole lines when no quoted text is given', async () => {
    const result = await addComment({ ...base, oldText: undefined, startLine: 2, endLine: 3 })
    expect(DocumentUpdaterHandler.promises.addComment).toHaveBeenCalledWith(
      'project-1',
      'doc-1',
      'thread-1',
      'user-1',
      6,
      'Beta gamma\nDelta'
    )
    expect(result.text).toBe('Beta gamma\nDelta')
  })

  it('refuses empty lines when no quoted text is given', async () => {
    DocumentUpdaterHandler.promises.getDocument.mockResolvedValue({
      lines: ['Alpha', '   ', 'Delta'],
    })
    await expect(
      addComment({ ...base, oldText: undefined, startLine: 2, endLine: 2 })
    ).rejects.toMatchObject({ code: 'invalid' })
    expect(mocks.saveCommentMessage).not.toHaveBeenCalled()
  })

  it('saves the message before the range is added', async () => {
    await addComment(base)
    expect(mocks.saveCommentMessage).toHaveBeenCalledWith({
      projectId: 'project-1',
      threadId: 'thread-1',
      userId: 'user-1',
      content: 'Nice',
    })
    const saved = mocks.saveCommentMessage.mock.invocationCallOrder[0]
    const added = DocumentUpdaterHandler.promises.addComment.mock.invocationCallOrder[0]
    expect(saved).toBeLessThan(added)
    expect(mocks.notifyCommentSent).toHaveBeenCalledWith({
      projectId: 'project-1',
      threadId: 'thread-1',
      userId: 'user-1',
      content: 'Nice',
      message: { id: 'message-1' },
    })
  })

  it('deletes the thread and throws conflict when the document changed', async () => {
    DocumentUpdaterHandler.promises.addComment.mockResolvedValue({
      conflict: true,
    })
    await expect(addComment(base)).rejects.toMatchObject({ code: 'conflict' })
    expect(ChatApiHandler.promises.deleteThread).toHaveBeenCalledWith(
      'project-1',
      'thread-1'
    )
    expect(EditorRealTimeController.emitToRoom).toHaveBeenCalledWith(
      'project-1',
      'delete-thread',
      'thread-1'
    )
    expect(mocks.notifyCommentSent).not.toHaveBeenCalled()
  })

  it('deletes the thread and rethrows when addComment rejects', async () => {
    const err = new Error('document updater down')
    DocumentUpdaterHandler.promises.addComment.mockRejectedValue(err)
    await expect(addComment(base)).rejects.toThrow('document updater down')
    expect(ChatApiHandler.promises.deleteThread).toHaveBeenCalledWith(
      'project-1',
      'thread-1'
    )
    expect(EditorRealTimeController.emitToRoom).toHaveBeenCalledWith(
      'project-1',
      'delete-thread',
      'thread-1'
    )
    expect(mocks.notifyCommentSent).not.toHaveBeenCalled()
  })
})

describe('suggestEdit', () => {
  const base = {
    projectId: 'project-1',
    docId: 'doc-1',
    userId: 'user-1',
    lines: ['new text'],
    source: 'mcp',
    version: 7,
  }

  it('refuses when collaboration is off', async () => {
    mocks.settings.enableCollaboration = false
    await expect(suggestEdit(base)).rejects.toMatchObject({
      code: 'disabled',
    })
    expect(DocumentUpdaterHandler.promises.setDocument).not.toHaveBeenCalled()
  })

  it('refuses when track changes is turned off for the owner', async () => {
    mocks.getAdminFeatureOverride.mockResolvedValue(false)
    const err = await suggestEdit(base).catch(e => e)
    expect(err).toBeInstanceOf(ReviewError)
    expect(err.code).toBe('disabled')
    expect(ProjectGetter.promises.getProject).toHaveBeenCalledWith(
      'project-1',
      { owner_ref: 1 }
    )
    expect(mocks.getAdminFeatureOverride).toHaveBeenCalledWith(
      'owner-1',
      'trackChanges'
    )
    expect(DocumentUpdaterHandler.promises.setDocument).not.toHaveBeenCalled()
  })

  it('saves the lines as tracked changes at the given version', async () => {
    const result = await suggestEdit(base)
    expect(DocumentUpdaterHandler.promises.setDocument).toHaveBeenCalledWith(
      'project-1',
      'doc-1',
      'user-1',
      ['new text'],
      'mcp',
      true,
      7
    )
    expect(result).toEqual({ ok: true })
  })

  it('throws conflict when the document version changed', async () => {
    DocumentUpdaterHandler.promises.setDocument.mockResolvedValue({
      versionConflict: true,
    })
    await expect(suggestEdit(base)).rejects.toMatchObject({
      code: 'conflict',
    })
  })
})
