import logger from '@overleaf/logger'
import { RequestFailedError } from '@overleaf/fetch-utils'
import { ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import ChatApiHandler from '../../../../app/src/Features/Chat/ChatApiHandler.mjs'
import ChatManager from '../../../../app/src/Features/Chat/ChatManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import EditorRealTimeController from '../../../../app/src/Features/Editor/EditorRealTimeController.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import {
  CollaboratorError,
  assertAccess,
  authorName,
  documentNotFound,
  getDocsWithRanges,
  lineLookup,
  normalisePath,
} from './CollaboratorTools.mjs'
import {
  notifyCommentSent,
  reopenThread,
  resolveThread,
  saveCommentMessage,
} from './CommentThreads.mjs'

// Comments for the AI tools: list, add, reply, resolve. Nothing here deletes a
// comment, except a thread this service has just made and could not anchor.

export const MAX_COMMENT_LENGTH = 10_000

/** A thread on its text, or null when the thread has no messages. */
function describeThread(doc, op, thread, lineAt = lineLookup(doc.text)) {
  if (!thread?.messages?.length) return null
  return {
    threadId: String(op.t),
    path: doc.path,
    startLine: lineAt(op.p),
    endLine: lineAt(op.p + op.c.length),
    text: op.c,
    ...(thread.resolved ? { resolved: true } : {}),
    messages: thread.messages.map(message => ({
      author: authorName(message.user),
      content: message.content,
      time: new Date(message.timestamp).toISOString(),
    })),
  }
}

/**
 * The project's comment threads, in document order. `path` narrows the list to
 * one document. Resolved threads are listed only with `includeResolved`, and
 * then carry `resolved: true`.
 *
 * @returns {Promise<Array<{ threadId: string, path: string, startLine: number,
 *   endLine: number, text: string, resolved?: true,
 *   messages: Array<{ author: string, content: string, time: string }> }>>}
 */
export async function listComments({
  projectId,
  userId,
  path,
  includeResolved = false,
}) {
  await assertAccess(userId, projectId, 'readComments')
  const [docs, threads] = await Promise.all([
    getDocsWithRanges(projectId, path),
    ChatApiHandler.promises.getThreads(projectId),
  ])
  await ChatManager.promises.injectUserInfoIntoThreads(threads)

  return docs.flatMap(doc => {
    const lineAt = lineLookup(doc.text)
    return doc.comments
      .filter(
        ({ op }) => includeResolved === true || !threads[op.t]?.resolved
      )
      .sort((a, b) => a.op.p - b.op.p)
      .map(({ op }) => describeThread(doc, op, threads[op.t], lineAt))
      .filter(Boolean)
  })
}

/**
 * The commented thread with this id, and the document it is on. A thread that
 * is on no text is not found: chat would otherwise make a new one for any id.
 */
async function findThread(projectId, threadId) {
  const docs = await getDocsWithRanges(projectId)
  for (const doc of docs) {
    const comment = doc.comments.find(({ op }) => String(op.t) === threadId)
    if (!comment) continue
    let thread
    try {
      thread = await ChatApiHandler.promises.getThread(projectId, threadId)
    } catch (err) {
      // The range outlived its messages
      if (err instanceof RequestFailedError && err.response.status === 404) break
      throw err
    }
    await ChatManager.promises.injectUserInfoIntoThreads({ [threadId]: thread })
    const found = describeThread(doc, comment.op, thread)
    if (found) {
      return { ...found, docId: doc.docId, resolved: Boolean(thread.resolved) }
    }
  }
  throw new CollaboratorError(
    'notFound',
    `Comment thread not found: ${threadId}`,
    'Call list_comments and use a threadId it gives.'
  )
}

/** The lines the caller named, checked against the document. */
function namedLines(lines, { path, startLine, endLine }) {
  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    endLine > lines.length
  ) {
    throw new CollaboratorError(
      'invalid',
      `Lines ${startLine}-${endLine} are not in ${path}, which has ${lines.length} lines.`,
      'Read the file to check the line numbers.'
    )
  }
  const offset = lines
    .slice(0, startLine - 1)
    .reduce((sum, line) => sum + line.length + 1, 0)
  return { offset, block: lines.slice(startLine - 1, endLine).join('\n') }
}

/** Matches of `quoted` in `text`, with any run of whitespace equal to any other. */
function findQuoted(text, quoted) {
  const words = quoted.trim().split(/\s+/)
  const pattern = words
    .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+')
  return [...text.matchAll(new RegExp(pattern, 'g'))].map(match => ({
    offset: match.index,
    content: match[0],
  }))
}

/**
 * Where a comment goes: the quoted text on the named lines, or its only match
 * in the document when the lines have moved since they were read.
 */
function findAnchor(lines, { path, startLine, endLine, oldText }) {
  const { offset, block } = namedLines(lines, { path, startLine, endLine })
  if (typeof oldText !== 'string' || !oldText.trim()) {
    throw new CollaboratorError(
      'invalid',
      'The text to comment on is empty.',
      'Quote the text to comment on, as it is in the file.'
    )
  }
  const [onLines] = findQuoted(block, oldText)
  if (onLines) return { ...onLines, offset: offset + onLines.offset }
  const anywhere = findQuoted(lines.join('\n'), oldText)
  if (anywhere.length === 1) return anywhere[0]
  throw new CollaboratorError(
    'conflict',
    `The quoted text is not on lines ${startLine}-${endLine} of ${path}.`,
    'Read those lines again and quote what they say now.'
  )
}

function checkedComment(comment) {
  const content = typeof comment === 'string' ? comment.trim() : ''
  if (!content || content.length > MAX_COMMENT_LENGTH) {
    throw new CollaboratorError(
      'invalid',
      `A comment must have 1 to ${MAX_COMMENT_LENGTH} characters.`,
      'Send the comment again with a text of that length.'
    )
  }
  return content
}

async function planComment({
  projectId,
  userId,
  path,
  startLine,
  endLine,
  oldText,
  comment,
}) {
  await assertAccess(userId, projectId, 'comment')
  const content = checkedComment(comment)
  const target = normalisePath(path)
  const { docs } = await ProjectEntityHandler.promises.getAllEntities(projectId)
  const entity = docs.find(({ path: docPath }) => docPath === target)
  if (!entity) throw documentNotFound(target)

  const docId = String(entity.doc._id)
  const { lines } = await DocumentUpdaterHandler.promises.getDocument(
    projectId,
    docId,
    -1
  )
  const anchor = findAnchor(lines, {
    path: target,
    startLine,
    endLine,
    oldText,
  })
  const lineAt = lineLookup(lines.join('\n'))
  return {
    docId,
    content,
    offset: anchor.offset,
    place: {
      path: target,
      startLine: lineAt(anchor.offset),
      endLine: lineAt(anchor.offset + anchor.content.length),
      text: anchor.content,
    },
  }
}

async function planReply({ projectId, userId, threadId, comment }) {
  await assertAccess(userId, projectId, 'comment')
  const content = checkedComment(comment)
  const thread = await findThread(projectId, String(threadId ?? ''))
  if (thread.resolved) {
    throw new CollaboratorError(
      'invalid',
      'This thread is resolved, so it takes no replies.',
      'Reopen it first with resolve_comment and reopen: true, only if the user wants that.'
    )
  }
  return { thread, content }
}

async function planResolve({ projectId, userId, threadId, reopen = false }) {
  await assertAccess(userId, projectId, 'comment')
  const id = String(threadId ?? '')
  const thread = await findThread(projectId, id)
  if (
    !(await AuthorizationManager.promises.canUserDeleteOrResolveThread(
      String(userId),
      projectId,
      id,
      null
    ))
  ) {
    throw new CollaboratorError(
      'forbidden',
      'The user may only resolve or reopen threads they started.',
      'Reply to the thread instead, or tell the user.'
    )
  }
  if (thread.resolved !== Boolean(reopen)) {
    throw new CollaboratorError(
      'invalid',
      reopen ? 'This thread is already open.' : 'This thread is already resolved.',
      'Nothing to do; carry on.'
    )
  }
  return thread
}

function placeOf({ threadId, path, startLine, endLine, text }) {
  return { threadId, path, startLine, endLine, text }
}

/**
 * What a comment call would act on, without doing it, for the user to approve:
 * the place in the document and, for a thread, its messages. Throws what the
 * call itself would throw.
 *
 * @param {'add'|'reply'|'resolve'} action
 */
export async function previewComment(action, args) {
  if (action === 'add') return (await planComment(args)).place
  const thread =
    action === 'reply' ? (await planReply(args)).thread : await planResolve(args)
  return { ...placeOf(thread), messages: thread.messages }
}

/**
 * Removes the thread of a comment that could not be anchored. A failure is only
 * logged: the thread is not shown, and the caller has the error that matters.
 */
async function discardThread(projectId, threadId) {
  try {
    await ChatApiHandler.promises.deleteThread(projectId, threadId)
    EditorRealTimeController.emitToRoom(projectId, 'delete-thread', threadId)
  } catch (err) {
    logger.warn({ err, projectId, threadId }, 'failed to remove an unanchored comment thread')
  }
}

/** Whether the live document has the comment; undefined when it can't be read. */
async function hasComment(projectId, docId, threadId) {
  try {
    const { ranges } = await DocumentUpdaterHandler.promises.getDocument(
      projectId,
      docId,
      -1
    )
    return Boolean(ranges?.comments?.some(({ op }) => String(op.t) === threadId))
  } catch {
    return undefined
  }
}

/** Starts a comment thread on existing text, as the user. The text stays as it is. */
export async function addComment(args) {
  const { projectId, userId } = args
  const { docId, content, offset, place } = await planComment(args)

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
      offset,
      place.text
    )
  } catch (err) {
    // The range may be there all the same: it is added before it is saved. An
    // error would make the caller comment again.
    const isAnchored = await hasComment(projectId, docId, threadId)
    if (!isAnchored) {
      // After a timeout it may still be added, so the thread stays
      if (isAnchored === false && err instanceof RequestFailedError) {
        await discardThread(projectId, threadId)
      }
      throw err
    }
    logger.warn({ err, projectId, docId, threadId }, 'comment added but not saved yet')
    result = {}
  }
  if (result.conflict) {
    await discardThread(projectId, threadId)
    throw new CollaboratorError(
      'conflict',
      `${place.path} changed while the comment was added; nothing was commented.`,
      'Read the lines again, then retry.'
    )
  }
  notifyCommentSent({ projectId, threadId, userId, content, message })
  return { threadId, ...place }
}

/** Adds a message to an open thread, as the user. */
export async function replyToComment(args) {
  const { projectId, userId } = args
  const { thread, content } = await planReply(args)
  const { threadId } = thread
  const message = await saveCommentMessage({
    projectId,
    threadId,
    userId,
    content,
  })
  notifyCommentSent({ projectId, threadId, userId, content, message })
  return placeOf(thread)
}

/** Resolves an open thread, or reopens a resolved one, as the user. */
export async function resolveComment(args) {
  const { projectId, userId, reopen = false } = args
  const thread = await planResolve(args)
  const change = reopen ? reopenThread : resolveThread
  await change({
    projectId,
    docId: thread.docId,
    threadId: thread.threadId,
    userId,
  })
  return { ...placeOf(thread), resolved: !reopen }
}

export default {
  listComments,
  previewComment,
  addComment,
  replyToComment,
  resolveComment,
}
