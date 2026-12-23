import Settings from '@overleaf/settings'
import { ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import PermissionsManager from '../../../../app/src/Features/Authorization/PermissionsManager.mjs'
import ChatApiHandler from '../../../../app/src/Features/Chat/ChatApiHandler.mjs'
import ChatManager from '../../../../app/src/Features/Chat/ChatManager.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import EditorRealTimeController from '../../../../app/src/Features/Editor/EditorRealTimeController.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import { getAdminFeatureOverride } from '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'
import { notifyCommentSent, saveCommentMessage } from './CommentMessages.mjs'

// Comments and tracked changes made by a tool (the AI chat, the MCP server)
// for a user, rather than from the user's editor. Both callers use this one
// service, and every function checks the user's access to the project itself.

export const MAX_COMMENT_LENGTH = 10_000

/**
 * Why a review action was refused, in words a caller can show. `code`:
 * 'disabled' | 'forbidden' | 'notFound' | 'invalid' | 'conflict'
 */
export class ReviewError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ReviewError'
    this.code = code
  }
}

function assertEnabled() {
  if (!Settings.enableCollaboration) {
    throw new ReviewError(
      'disabled',
      'Comments and tracked changes are not enabled on this server.'
    )
  }
}

/** The checks the comment routes make, for a caller that has no request. */
async function assertAccess(userId, projectId, capability) {
  assertEnabled()
  const { canUserReadProject, canUserWriteOrReviewProjectContent } =
    AuthorizationManager.promises
  const [allowed, restricted, permitted] = await Promise.all([
    capability === 'comment'
      ? canUserWriteOrReviewProjectContent(userId, projectId, null)
      : canUserReadProject(userId, projectId, null),
    AuthorizationManager.promises.isRestrictedUserForProject(
      userId,
      projectId,
      null
    ),
    PermissionsManager.promises.checkUserPermissions({ _id: userId }, [
      capability,
    ]),
  ])
  if (!allowed || restricted || !permitted) {
    throw new ReviewError(
      'forbidden',
      capability === 'comment'
        ? 'You do not have permission to comment on this project.'
        : 'You do not have permission to read the comments of this project.'
    )
  }
}

/** Removes the thread of a comment that could not be anchored. */
async function discardThread(projectId, threadId) {
  await ChatApiHandler.promises.deleteThread(projectId, threadId)
  EditorRealTimeController.emitToRoom(projectId, 'delete-thread', threadId)
}

function normalisePath(path) {
  return `/${String(path ?? '').trim().replace(/^\.?\/+/, '')}`
}

function lineAt(text, offset) {
  return text.slice(0, offset).split('\n').length
}

function authorName(user) {
  return (
    [user?.first_name, user?.last_name].filter(Boolean).join(' ') ||
    'Unknown user'
  )
}

/**
 * The project's open comment threads, in document order. Resolved threads are
 * left out. `path` narrows the list to one document.
 *
 * @returns {Promise<Array<{ threadId: string, path: string, startLine: number,
 *   endLine: number, text: string,
 *   messages: Array<{ author: string, content: string }> }>>}
 */
export async function listComments({ projectId, userId, path }) {
  await assertAccess(userId, projectId, 'chat')
  // Docstore then also reflects documents that are only open in Redis
  await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
  const [ranges, docs, threads] = await Promise.all([
    DocstoreManager.promises.getAllRanges(projectId),
    ProjectEntityHandler.promises.getAllDocs(projectId),
    ChatApiHandler.promises.getThreads(projectId),
  ])
  const only = path === undefined ? null : normalisePath(path)
  if (only && !docs[only]) {
    throw new ReviewError('notFound', `Document not found: ${only}`)
  }
  await ChatManager.promises.injectUserInfoIntoThreads(threads)

  const commentsByDoc = new Map(
    ranges.map(doc => [String(doc._id), doc.ranges?.comments ?? []])
  )
  const found = []
  for (const [docPath, doc] of Object.entries(docs)) {
    if (only && docPath !== only) continue
    const text = doc.lines.join('\n')
    for (const { op } of commentsByDoc.get(String(doc._id)) ?? []) {
      const thread = threads[op.t]
      if (!thread || thread.resolved || !thread.messages?.length) continue
      found.push({
        threadId: String(op.t),
        path: docPath,
        startLine: lineAt(text, op.p),
        endLine: lineAt(text, op.p + op.c.length),
        text: op.c,
        messages: thread.messages.map(message => ({
          author: authorName(message.user),
          content: message.content,
        })),
      })
    }
  }
  return found.sort(
    (a, b) =>
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      a.startLine - b.startLine
  )
}

/** Where a comment goes: the quoted text if given, else the whole lines. */
function findAnchor(lines, { path, startLine, endLine, oldText }) {
  const total = lines.length
  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    endLine > total
  ) {
    throw new ReviewError(
      'invalid',
      `Lines ${startLine}-${endLine} are not in ${path}, which has ${total} lines.`
    )
  }
  const text = lines.join('\n')
  const offset = lines
    .slice(0, startLine - 1)
    .reduce((sum, line) => sum + line.length + 1, 0)
  const block = lines.slice(startLine - 1, endLine).join('\n')

  if (!oldText) {
    if (!block.trim()) {
      throw new ReviewError(
        'invalid',
        `Lines ${startLine}-${endLine} of ${path} are empty; choose lines that have text.`
      )
    }
    return { offset, content: block }
  }
  const inBlock = block.indexOf(oldText)
  if (inBlock !== -1) return { offset: offset + inBlock, content: oldText }
  // The lines may have moved since they were read: accept one exact match
  const first = text.indexOf(oldText)
  if (first !== -1 && text.indexOf(oldText, first + 1) === -1) {
    return { offset: first, content: oldText }
  }
  throw new ReviewError(
    'conflict',
    `The quoted text is not on lines ${startLine}-${endLine} of ${path}. Read those lines again.`
  )
}

/**
 * Starts a comment thread on existing text, as the user.
 *
 * @returns {Promise<{ threadId: string, path: string, startLine: number, endLine: number, text: string }>}
 */
export async function addComment({
  projectId,
  userId,
  path,
  startLine,
  endLine,
  oldText,
  comment,
}) {
  await assertAccess(userId, projectId, 'comment')
  const content = typeof comment === 'string' ? comment.trim() : ''
  if (!content || content.length > MAX_COMMENT_LENGTH) {
    throw new ReviewError(
      'invalid',
      `A comment must have 1 to ${MAX_COMMENT_LENGTH} characters.`
    )
  }
  const target = normalisePath(path)
  const docs = await ProjectEntityHandler.promises.getAllDocs(projectId)
  const doc = docs[target]
  if (!doc) throw new ReviewError('notFound', `Document not found: ${target}`)

  const docId = String(doc._id)
  const { lines } = await DocumentUpdaterHandler.promises.getDocument(
    projectId,
    docId,
    -1
  )
  const anchor = findAnchor(lines, { path: target, startLine, endLine, oldText })

  // The message first, as in the editor: a range without a thread would show
  // as an empty comment, a thread without a range is not shown at all.
  const threadId = new ObjectId().toString()
  const message = await saveCommentMessage({
    projectId,
    threadId,
    userId,
    content,
  })
  let result
  try {
    result = await DocumentUpdaterHandler.promises.addComment(
      projectId,
      docId,
      threadId,
      userId,
      anchor.offset,
      anchor.content
    )
  } catch (err) {
    await discardThread(projectId, threadId)
    throw err
  }
  if (result?.conflict) {
    await discardThread(projectId, threadId)
    throw new ReviewError(
      'conflict',
      `${target} changed while the comment was added; nothing was commented. Read the lines again.`
    )
  }
  notifyCommentSent({ projectId, threadId, userId, content, message })

  const text = lines.join('\n')
  return {
    threadId,
    path: target,
    startLine: lineAt(text, anchor.offset),
    endLine: lineAt(text, anchor.offset + anchor.content.length),
    text: anchor.content,
  }
}

/**
 * Saves a document's new lines as tracked changes by the user, for the
 * project's members to accept or reject. The caller has checked that the user
 * may write to the project. `version` is the one the lines were edited from.
 */
export async function suggestEdit({
  projectId,
  docId,
  userId,
  lines,
  source,
  version,
}) {
  assertEnabled()
  const project = await ProjectGetter.promises.getProject(projectId, {
    owner_ref: 1,
  })
  if (
    (await getAdminFeatureOverride(project.owner_ref, 'trackChanges')) === false
  ) {
    throw new ReviewError(
      'disabled',
      'Tracked changes are turned off for this project.'
    )
  }
  const result = await DocumentUpdaterHandler.promises.setDocument(
    projectId,
    docId,
    userId,
    lines,
    source,
    true,
    version
  )
  if (result?.versionConflict) {
    throw new ReviewError(
      'conflict',
      'The document changed since it was read; nothing was written.'
    )
  }
  return result
}

export default { listComments, addComment, suggestEdit }
