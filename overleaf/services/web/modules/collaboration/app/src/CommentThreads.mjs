import logger from '@overleaf/logger'
import Modules from '../../../../app/src/infrastructure/Modules.mjs'
import ChatApiHandler from '../../../../app/src/Features/Chat/ChatApiHandler.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import EditorRealTimeController from '../../../../app/src/Features/Editor/EditorRealTimeController.mjs'
import UserInfoManager from '../../../../app/src/Features/User/UserInfoManager.mjs'
import UserInfoController from '../../../../app/src/Features/User/UserInfoController.mjs'

// Changes to a comment thread, for the editor's routes (CommentController)
// and the AI tools (CommentService): both store and announce them the same way.

/** Stores a comment in its thread and shows it to everyone in the project. */
export async function saveCommentMessage({
  projectId,
  threadId,
  userId,
  content,
  clientId,
}) {
  const message = await ChatApiHandler.promises.sendComment(
    projectId,
    threadId,
    userId,
    content
  )

  const user = await UserInfoManager.promises.getPersonalInfo(message.user_id)
  message.user = UserInfoController.formatPersonalInfo(user)
  message.clientId = clientId

  // Emits socket 'new-comment' with (threadId, comment) to match frontend threads-context.tsx
  EditorRealTimeController.emitToRoom(
    projectId,
    'new-comment',
    threadId,
    message
  )
  return message
}

/** Runs the comment notifications in the background; a failure is only logged. */
export function notifyCommentSent({
  projectId,
  threadId,
  userId,
  content,
  message,
}) {
  Modules.promises.hooks
    .fire('commentMessageSent', {
      projectId,
      threadId,
      userId,
      content,
      messageId: message.id || message._id,
    })
    .catch(err => {
      logger.error(
        { err, projectId, threadId },
        'failed to run commentMessageSent hooks'
      )
    })
}

// With a docId, resolving and reopening also update the comment range held by
// document-updater (the resolved state in history); without one they only
// touch the chat thread.

export async function resolveThread({ projectId, docId, threadId, userId }) {
  await ChatApiHandler.promises.resolveThread(projectId, threadId, userId)
  if (docId) {
    await DocumentUpdaterHandler.promises.resolveThread(
      projectId,
      docId,
      threadId,
      userId
    )
  }

  const user = await UserInfoManager.promises.getPersonalInfo(userId)
  const formattedUser = user
    ? UserInfoController.formatPersonalInfo(user)
    : { id: userId }

  // Emits socket 'resolve-thread' with (threadId, user) to match frontend threads-context.tsx
  EditorRealTimeController.emitToRoom(
    projectId,
    'resolve-thread',
    threadId,
    formattedUser
  )
}

export async function reopenThread({ projectId, docId, threadId, userId }) {
  await ChatApiHandler.promises.reopenThread(projectId, threadId)
  if (docId) {
    await DocumentUpdaterHandler.promises.reopenThread(
      projectId,
      docId,
      threadId,
      userId
    )
  }

  // Emits socket 'reopen-thread' with (threadId) to match frontend threads-context.tsx
  EditorRealTimeController.emitToRoom(projectId, 'reopen-thread', threadId)
}
