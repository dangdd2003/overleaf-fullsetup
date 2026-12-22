import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserUpdater from '../../../../app/src/Features/User/UserUpdater.mjs'
import UserDeleter from '../../../../app/src/Features/User/UserDeleter.mjs'
import UserSessionsManager from '../../../../app/src/Features/User/UserSessionsManager.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import EditorRealTimeController from '../../../../app/src/Features/Editor/EditorRealTimeController.mjs'
import OwnershipTransferHandler from '../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs'
import { promiseMapWithLimit } from '@overleaf/promise-utils'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { getUserById } from './AdminUserQuery.mjs'
import {
  withAdminChangeLock,
  ensureOtherAdminAvailable,
  restoreActiveAdmin,
  ensureCanDeleteUser,
  ConflictError,
  ensureCanModifyAdmin,
  ensureCanSuspendUser,
  ensureNotSsoLocked,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from './AdminUserGuards.mjs'

const MAX_BATCH_SIZE = 500
const TRANSFER_TAG_COLOR = '#434AF0'

function sendError(res, err, fallback) {
  if (err instanceof BadRequestError) {
    return res.status(400).json({ error: err.message })
  }
  if (err instanceof ForbiddenError) {
    return res.status(403).json({ error: err.message })
  }
  if (err instanceof ConflictError) {
    return res.status(409).json({ error: err.message })
  }
  if (err instanceof NotFoundError) {
    return res.status(404).json({ error: err.message })
  }
  logger.error({ err }, fallback)
  return res.status(500).json({ error: fallback })
}

// Closes the editors the user has open, as when removed from a project
async function closeEditors(userId) {
  const projects = await ProjectGetter.promises.findAllUsersProjects(
    userId,
    '_id'
  )
  for (const project of Object.values(projects).flat()) {
    EditorRealTimeController.emitToRoom(
      project._id,
      'userRemovedFromProject',
      userId
    )
  }
}

// Stops the background Google Drive sync of a suspended account
async function unlinkGoogleDrive(userId) {
  if (!Settings.enableGoogleDriveSync) return
  try {
    const { default: GoogleDriveOAuthManager } = await import(
      '../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs'
    )
    if ((await GoogleDriveOAuthManager.isLinked(userId)).isLinked) {
      await GoogleDriveOAuthManager.unlinkAccount(userId)
    }
  } catch (err) {
    logger.error({ err, userId }, 'failed to unlink Google Drive on suspension')
  }
}

// Returns whether the account changed
async function applySuspended(callerUserId, userId, suspended, ip) {
  return withAdminChangeLock(userId, async locks => {
    const user = await getUserById(userId)
    await ensureCanSuspendUser(callerUserId, user)
    if (Boolean(user.suspended) === suspended) return false

    if (suspended) {
      await ensureOtherAdminAvailable(user, locks)
      await UserUpdater.promises.suspendUser(user._id, {
        initiatorId: callerUserId,
        ip,
      })
      await closeEditors(user._id)
      await unlinkGoogleDrive(user._id)
      await UserAuditLogHandler.promises.addEntry(
        user._id,
        'admin-suspend-user',
        callerUserId,
        ip,
        {}
      )
    } else {
      await db.users.updateOne({ _id: user._id }, { $unset: { suspended: true } })
      await UserAuditLogHandler.promises.addEntry(
        user._id,
        'admin-enable-user',
        callerUserId,
        ip,
        {}
      )
    }
    return true
  })
}

// Mirrors the admin flag into the user's live sessions when it is granted
async function setAdminInSessions(userId, isAdmin) {
  // Loaded here, not at import: importing it opens a Redis client
  const { default: UserSessionsRedis } = await import(
    '../../../../app/src/Features/User/UserSessionsRedis.mjs'
  )
  const rclient = UserSessionsRedis.client()
  const sessionKeys = await rclient.smembers(
    UserSessionsRedis.sessionSetKey({ _id: userId })
  )
  for (const key of sessionKeys) {
    const value = await rclient.get(key)
    if (!value) continue
    const session = JSON.parse(value)
    const sessionUser = session.passport?.user ?? session.user
    if (!sessionUser) continue
    sessionUser.isAdmin = isAdmin
    await rclient.set(key, JSON.stringify(session), 'KEEPTTL', 'XX')
  }
}

export async function setAdminStatus(callerUserId, userId, isAdmin, ip) {
  return withAdminChangeLock(userId, async locks => {
    await ensureNotSsoLocked(userId, 'isAdmin')
    await ensureCanModifyAdmin(callerUserId, userId, isAdmin)

    const targetId = new ObjectId(String(userId))
    const previous = await db.users.findOne(
      { _id: targetId },
      { projection: { isAdmin: 1, suspended: 1 } }
    )
    if (!previous) throw new NotFoundError('user_not_found')
    if (!isAdmin) await ensureOtherAdminAvailable(previous, locks)

    const result = await db.users.updateOne(
      { _id: targetId },
      { $set: { isAdmin } }
    )
    if (result?.matchedCount !== 1) throw new NotFoundError('user_not_found')

    try {
      if (isAdmin) {
        await setAdminInSessions(userId, true)
      } else {
        await UserSessionsManager.promises.removeSessionsFromRedis({ _id: targetId })
      }

      await UserAuditLogHandler.promises.addEntry(
        targetId,
        'admin-set-admin-status',
        callerUserId,
        ip,
        { isAdmin }
      )
    } catch (err) {
      if (!isAdmin && previous.isAdmin) await restoreActiveAdmin(targetId)
      throw err
    }
  })
}

// Moves every project the user owns to toUserId, with the admin recorded in
// each project's audit log. Core's transferAllProjectsToUser does not do that.
export async function transferOwnedProjects(
  fromUserId,
  toUserId,
  { sessionUserId, ipAddress }
) {
  const fromUser = await db.users.findOne(
    { _id: new ObjectId(String(fromUserId)) },
    { projection: { email: 1 } }
  )
  if (!fromUser) {
    throw new NotFoundError('user_not_found')
  }
  const projects = await db.projects
    .find({ owner_ref: new ObjectId(String(fromUserId)) }, { projection: { _id: 1 } })
    .toArray()

  // no tag on the new owner for a user with nothing to give
  let newTagName
  if (projects.length > 0) {
    // Loaded here, not at import: importing it opens a Mongoose connection
    const { default: TagsHandler } = await import(
      '../../../../app/src/Features/Tags/TagsHandler.mjs'
    )
    const tag = await TagsHandler.promises.createTag(
      toUserId,
      `transferred-from-${fromUser.email}`,
      TRANSFER_TAG_COLOR,
      { truncate: true }
    )
    await TagsHandler.promises.addProjectsToTag(
      toUserId,
      tag._id,
      projects.map(project => project._id)
    )
    newTagName = tag.name
  }

  await promiseMapWithLimit(5, projects, project =>
    OwnershipTransferHandler.promises.transferOwnership(project._id, toUserId, {
      allowTransferToNonCollaborators: true,
      skipEmails: true,
      ipAddress,
      sessionUserId,
    })
  )
  return { projectCount: projects.length, newTagName }
}

// Returns the transfer target id, or null when no transfer was asked for
export async function checkTransferTarget(toUserId, deletingIds) {
  if (!toUserId) return null
  if (
    !ObjectId.isValid(toUserId) ||
    deletingIds.some(id => String(id).trim() === String(toUserId))
  ) {
    throw new BadRequestError('invalid_target_user')
  }
  const target = await getUserById(toUserId)
  if (!target || target.holdingAccount || target.suspended) {
    throw new BadRequestError('invalid_target_user')
  }
  return String(toUserId)
}

// Moves the account's projects to toUserId first, then deletes the account.
// Returns the number of projects transferred.
export async function deleteAccount(
  callerUserId,
  targetUser,
  { sendEmail, toUserId },
  ip
) {
  const userId = new ObjectId(String(targetUser._id))
  return withAdminChangeLock(userId, async locks => {
    const currentUser = await getUserById(String(userId))
    await ensureCanDeleteUser(callerUserId, currentUser)
    await ensureOtherAdminAvailable(currentUser, locks)
    let transferredCount = 0
    if (toUserId) {
      const result = await transferOwnedProjects(userId, toUserId, {
        sessionUserId: callerUserId,
        ipAddress: ip,
      })
      transferredCount = result.projectCount
    }
    await UserAuditLogHandler.promises.addEntry(
      userId,
      'admin-delete-user',
      callerUserId,
      ip,
      { sendEmail: sendEmail === true, toUserId: toUserId ?? null, transferredCount }
    )
    await UserDeleter.promises.deleteUser(userId, {
      ipAddress: ip,
      deleterUser: { _id: callerUserId },
      skipEmail: sendEmail !== true,
      force: true,
    })
    return transferredCount
  })
}

// Runs action(userId) for each id; resolves true when it changed the account
async function forEachUser(userIds, callerUserId, action) {
  let skippedSelf = false
  let updatedCount = 0
  const failed = []
  for (const rawId of userIds) {
    const userId = typeof rawId === 'string' ? rawId.trim() : ''
    if (!ObjectId.isValid(userId)) {
      failed.push({ userId: rawId, reason: 'invalid_user_id' })
      continue
    }
    if (String(callerUserId) === userId) {
      skippedSelf = true
      continue
    }
    try {
      if (await action(userId)) updatedCount++
    } catch (err) {
      if (!(err instanceof BadRequestError || err instanceof ForbiddenError || err instanceof NotFoundError)) {
        logger.error({ err, userId }, 'failed to update user in batch')
      }
      failed.push({ userId, reason: err.message || 'failed_to_update' })
    }
  }
  return { updatedCount, skippedSelf, failed }
}

function invalidBatch(userIds) {
  if (!Array.isArray(userIds) || userIds.length === 0) return 'invalid_user_ids'
  if (userIds.length > MAX_BATCH_SIZE) return 'too_many_users'
  return null
}

export const AdminUserAccountController = {
  async setUserSuspended(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      if (typeof req.body?.suspended !== 'boolean') {
        return res.status(400).json({ error: 'invalid_suspended' })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      await applySuspended(callerUserId, userId, req.body.suspended, req.ip || '0.0.0.0')
      res.json({ success: true, suspended: req.body.suspended })
    } catch (err) {
      sendError(res, err, 'failed_to_update_suspension')
    }
  },

  async batchSetSuspended(req, res) {
    try {
      const { userIds, suspended } = req.body || {}
      const error = invalidBatch(userIds)
      if (error) return res.status(400).json({ error })
      if (typeof suspended !== 'boolean') {
        return res.status(400).json({ error: 'invalid_suspended' })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      const ip = req.ip || '0.0.0.0'
      const result = await forEachUser(userIds, callerUserId, userId =>
        applySuspended(callerUserId, userId, suspended, ip)
      )
      res.json({ success: true, ...result })
    } catch (err) {
      sendError(res, err, 'failed_to_batch_suspend')
    }
  },

  async batchSetAdminStatus(req, res) {
    try {
      const { userIds, isAdmin } = req.body || {}
      const error = invalidBatch(userIds)
      if (error) return res.status(400).json({ error })
      if (typeof isAdmin !== 'boolean') {
        return res.status(400).json({ error: 'invalid_admin_status' })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      const ip = req.ip || '0.0.0.0'
      const result = await forEachUser(userIds, callerUserId, async userId => {
        await setAdminStatus(callerUserId, userId, isAdmin, ip)
        return true
      })
      res.json({ success: true, ...result })
    } catch (err) {
      sendError(res, err, 'failed_to_batch_admin')
    }
  },
}

export default AdminUserAccountController
