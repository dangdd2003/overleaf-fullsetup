import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import ChatApiHandler from '../../../../app/src/Features/Chat/ChatApiHandler.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import NotificationsHandler from '../../../../app/src/Features/Notifications/NotificationsHandler.mjs'
import CommentEmailBatcher from './CommentEmailBatcher.mjs'
import NotificationPreferencesController, {
  getUserProjectPreferences,
} from './NotificationPreferencesController.mjs'
import logger from '@overleaf/logger'
import { promiseMapWithLimit } from '@overleaf/promise-utils'

const MENTION_REGEX = /@\[([a-fA-F0-9]{24})\]/g
// Bounds the per-member preference lookups and per-recipient notification writes
const PREFERENCE_LOOKUP_CONCURRENCY = 10
const NOTIFICATION_CONCURRENCY = 10

export function extractMentions(content) {
  if (!content || typeof content !== 'string') return []
  const matches = []
  let match
  MENTION_REGEX.lastIndex = 0
  while ((match = MENTION_REGEX.exec(content)) !== null) {
    matches.push(match[1])
  }
  return [...new Set(matches)]
}

// Without the file tree, so that the read does not wait for the project lock
export async function getProjectMembers(projectId) {
  return await ProjectGetter.promises.getProject(projectId, {
    name: 1,
    owner_ref: 1,
    collaberator_refs: 1,
    readOnly_refs: 1,
    reviewer_refs: 1,
  })
}

export async function resolveRecipients(
  projectId,
  threadId,
  authorId,
  content,
  loadedProject,
  loadedThread
) {
  const mentionedIds = extractMentions(content)
  const project = loadedProject ?? (await getProjectMembers(projectId))
  if (!project) return []

  const projectMemberIds = new Set(
    [
      project.owner_ref?.toString(),
      ...(project.collaberator_refs || []).map(r => r?.toString()),
      ...(project.readOnly_refs || []).map(r => r?.toString()),
      ...(project.reviewer_refs || []).map(r => r?.toString()),
    ].filter(Boolean)
  )

  const validMentionedIds = new Set(
    mentionedIds.filter(
      id => projectMemberIds.has(id) && id !== authorId?.toString()
    )
  )

  const participantIds = new Set()
  let thread = null
  try {
    thread =
      loadedThread ??
      (await ChatApiHandler.promises.getThread(projectId, threadId))
    if (thread && Array.isArray(thread.messages)) {
      thread.messages.forEach(msg => {
        const uid = msg.user_id?.toString()
        if (uid && uid !== authorId?.toString() && projectMemberIds.has(uid)) {
          participantIds.add(uid)
        }
      })
    }
  } catch (err) {
    logger.warn(
      { err, projectId, threadId },
      'failed to fetch thread participants'
    )
  }

  const allTargetIds = new Set([...validMentionedIds, ...participantIds])
  // Include project members as candidates so preferences like commentOnOwnProject
  // (for owner) or commentOnInvitedProject (for subscribers) are evaluated on new threads
  for (const memberId of projectMemberIds) {
    if (memberId && memberId !== authorId?.toString()) {
      allTargetIds.add(memberId)
    }
  }
  const targetIds = [...allTargetIds]
  const users = await UserGetter.promises.getUsers(targetIds, {
    _id: 1,
    email: 1,
    first_name: 1,
    last_name: 1,
    suspended: 1,
  })
  const usersById = new Map(users.map(user => [user._id.toString(), user]))

  const activeTargetIds = targetIds.filter(userId => {
    const user = usersById.get(userId)
    return user && !user.suspended
  })

  let preferencesByUserId
  if (
    typeof NotificationPreferencesController?.getUsersProjectPreferences ===
    'function'
  ) {
    preferencesByUserId =
      await NotificationPreferencesController.getUsersProjectPreferences(
        activeTargetIds,
        projectId
      )
  } else {
    const entries = await promiseMapWithLimit(
      PREFERENCE_LOOKUP_CONCURRENCY,
      activeTargetIds,
      async userId => [
        userId,
        await getUserProjectPreferences(userId, projectId),
      ]
    )
    preferencesByUserId = new Map(entries)
  }

  const recipients = []

  for (const userId of targetIds) {
    const user = usersById.get(userId)
    if (!user || user.suspended) continue

    const preferences = preferencesByUserId.get(userId)
    if (preferences && preferences.muteAllNotifications) continue

    const isMention = validMentionedIds.has(userId)
    if (isMention && preferences?.mentionsInThread === false) continue

    if (!isMention && preferences) {
      const isOwner = project.owner_ref?.toString() === userId
      const isParticipant = participantIds.has(userId)
      const isThreadAuthor =
        thread?.messages?.[0]?.user_id != null &&
        String(thread.messages[0].user_id) === userId

      if (isThreadAuthor) {
        if (preferences.repliesOnAuthoredThread === false) {
          continue
        }
      } else if (isParticipant && !preferences.repliesOnParticipatingThread) {
        continue
      }
      if (isOwner && !preferences.commentOnOwnProject && !isParticipant) {
        continue
      }
      if (!isOwner && !preferences.commentOnInvitedProject && !isParticipant) {
        continue
      }
    }

    recipients.push({ user, isMention })
  }

  return recipients
}

export async function dispatchInAppNotification(
  recipient,
  project,
  author,
  threadId,
  content,
  isMention
) {
  const text = typeof content === 'string' ? content : content || ''
  const snippet = text.length > 120 ? text.slice(0, 117) + '...' : text
  const authorName = author?.first_name
    ? `${author.first_name} ${author.last_name || ''}`.trim()
    : 'A collaborator'

  const recipientId = recipient?._id?.toString() || recipient?.toString() || ''
  const projectId = project?._id?.toString() || project?.toString() || ''

  const messageOpts = {
    projectId,
    projectName: project?.name || '',
    threadId: threadId?.toString() || threadId,
    userName: authorName,
    commentSnippet: snippet,
    isMention: !!isMention,
  }

  const key = `project-comment-${projectId}-${threadId}-${recipientId}`
  const expiryDate = new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString()

  try {
    await NotificationsHandler.promises.createNotification(
      recipientId,
      key,
      'notification_project_comment',
      messageOpts,
      expiryDate,
      true
    )
  } catch (err) {
    logger.warn(
      { err, recipientId },
      'failed to create in-app comment notification'
    )
  }
}

export async function handleCommentMessageSent({
  projectId,
  threadId,
  userId,
  content,
  messageId,
}) {
  const [author, project] = await Promise.all([
    UserGetter.promises.getUser(userId, { first_name: 1, last_name: 1 }),
    getProjectMembers(projectId),
  ])
  if (!author || !project) return

  const recipients = await resolveRecipients(
    projectId,
    threadId,
    userId,
    content,
    project
  )

  await promiseMapWithLimit(
    NOTIFICATION_CONCURRENCY,
    recipients,
    async ({ user: recipient, isMention }) => {
      // 1. In-app dashboard notification
      await dispatchInAppNotification(
        recipient,
        project,
        author,
        threadId,
        content,
        isMention
      )

      // 2. Batched email digest (debounced & deferred via Queue)
      try {
        await CommentEmailBatcher.queueCommentNotification(
          recipient,
          project,
          author,
          threadId,
          content,
          isMention,
          messageId
        )
      } catch (err) {
        // The comment is already persisted. An unavailable email queue must not
        // fail its response or prevent other recipients' in-app notifications.
        logger.warn(
          { err, projectId, threadId, recipientId: recipient._id.toString() },
          'failed to queue comment email notification'
        )
      }
    }
  )
}

export default {
  extractMentions,
  resolveRecipients,
  dispatchInAppNotification,
  handleCommentMessageSent,
}
