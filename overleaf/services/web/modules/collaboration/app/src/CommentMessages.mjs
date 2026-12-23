import logger from '@overleaf/logger'
import Modules from '../../../../app/src/infrastructure/Modules.mjs'
import ChatApiHandler from '../../../../app/src/Features/Chat/ChatApiHandler.mjs'
import EditorRealTimeController from '../../../../app/src/Features/Editor/EditorRealTimeController.mjs'
import UserInfoManager from '../../../../app/src/Features/User/UserInfoManager.mjs'
import UserInfoController from '../../../../app/src/Features/User/UserInfoController.mjs'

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
