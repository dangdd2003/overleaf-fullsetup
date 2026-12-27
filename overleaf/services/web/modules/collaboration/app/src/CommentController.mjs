import { expressify } from '@overleaf/promise-utils'
import { RequestFailedError } from '@overleaf/fetch-utils'
import ChatApiHandler from '../../../../app/src/Features/Chat/ChatApiHandler.mjs'
import EditorRealTimeController from '../../../../app/src/Features/Editor/EditorRealTimeController.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import ChatManager from '../../../../app/src/Features/Chat/ChatManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import * as CommentThreads from './CommentThreads.mjs'

async function getThreads(req, res) {
  const { project_id: projectId } = req.params
  const threads = await ChatApiHandler.promises.getThreads(projectId)
  await ChatManager.promises.injectUserInfoIntoThreads(threads)
  res.json(threads)
}

async function getThread(req, res) {
  const { project_id: projectId, thread_id: threadId } = req.params
  let thread
  try {
    thread = await ChatApiHandler.promises.getThread(projectId, threadId)
  } catch (err) {
    if (err instanceof RequestFailedError && err.response.status === 404) {
      return res.sendStatus(404)
    }
    throw err
  }
  await ChatManager.promises.injectUserInfoIntoThreads({ [threadId]: thread })
  res.json(thread)
}

async function sendComment(req, res) {
  const { project_id: projectId, thread_id: threadId } = req.params
  const { content, client_id: clientId } = req.body
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (userId == null) {
    throw new Error('no logged-in user')
  }

  const message = await CommentThreads.saveCommentMessage({
    projectId,
    threadId,
    userId,
    content,
    clientId,
  })

  res.json(message)

  // Notifications run after the response; a failure must not fail the comment.
  CommentThreads.notifyCommentSent({ projectId, threadId, userId, content, message })
}

// The /doc/:doc_id/ variants also update the comment range held by
// document-updater (resolved state in history, range removal on delete); the
// doc-less variants only touch the chat thread.

async function resolveThread(req, res) {
  const {
    project_id: projectId,
    doc_id: docId,
    thread_id: threadId,
  } = req.params
  const userId = SessionManager.getLoggedInUserId(req.session)
  await CommentThreads.resolveThread({ projectId, docId, threadId, userId })
  res.sendStatus(204)
}

async function reopenThread(req, res) {
  const {
    project_id: projectId,
    doc_id: docId,
    thread_id: threadId,
  } = req.params
  const userId = SessionManager.getLoggedInUserId(req.session)
  await CommentThreads.reopenThread({ projectId, docId, threadId, userId })
  res.sendStatus(204)
}

async function deleteThread(req, res) {
  const {
    project_id: projectId,
    doc_id: docId,
    thread_id: threadId,
  } = req.params
  const userId = SessionManager.getLoggedInUserId(req.session)
  // drop the range before the thread so a failure never leaves a comment
  // range pointing at a deleted thread
  if (docId) {
    await DocumentUpdaterHandler.promises.deleteThread(
      projectId,
      docId,
      threadId,
      userId
    )
  }
  await ChatApiHandler.promises.deleteThread(projectId, threadId)

  // Emits socket 'delete-thread' with (threadId) to match frontend threads-context.tsx
  EditorRealTimeController.emitToRoom(projectId, 'delete-thread', threadId)
  res.sendStatus(204)
}

async function editCommentMessage(req, res) {
  const {
    project_id: projectId,
    thread_id: threadId,
    message_id: messageId,
  } = req.params
  const { content } = req.body
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (userId == null) {
    throw new Error('no logged-in user')
  }

  await ChatApiHandler.promises.editMessage(
    projectId,
    threadId,
    messageId,
    userId,
    content
  )

  // Emits socket 'edit-message' with (threadId, commentId, content) to match frontend threads-context.tsx
  EditorRealTimeController.emitToRoom(
    projectId,
    'edit-message',
    threadId,
    messageId,
    content
  )
  res.sendStatus(204)
}

async function deleteCommentMessage(req, res) {
  const {
    project_id: projectId,
    thread_id: threadId,
    message_id: messageId,
  } = req.params
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (userId == null) {
    throw new Error('no logged-in user')
  }

  await ChatApiHandler.promises.deleteMessage(projectId, threadId, messageId)

  // Emits socket 'delete-message' with (threadId, commentId) to match frontend threads-context.tsx
  EditorRealTimeController.emitToRoom(
    projectId,
    'delete-message',
    threadId,
    messageId
  )
  res.sendStatus(204)
}

async function deleteOwnCommentMessage(req, res) {
  const {
    project_id: projectId,
    thread_id: threadId,
    message_id: messageId,
  } = req.params
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (userId == null) {
    throw new Error('no logged-in user')
  }

  await ChatApiHandler.promises.deleteUserMessage(
    projectId,
    threadId,
    userId,
    messageId
  )

  // Emits socket 'delete-message' with (threadId, commentId) to match frontend threads-context.tsx
  EditorRealTimeController.emitToRoom(
    projectId,
    'delete-message',
    threadId,
    messageId
  )
  res.sendStatus(204)
}

export default {
  getThreads: expressify(getThreads),
  getThread: expressify(getThread),
  sendComment: expressify(sendComment),
  resolveThread: expressify(resolveThread),
  reopenThread: expressify(reopenThread),
  deleteThread: expressify(deleteThread),
  editCommentMessage: expressify(editCommentMessage),
  deleteCommentMessage: expressify(deleteCommentMessage),
  deleteOwnCommentMessage: expressify(deleteOwnCommentMessage),
}
