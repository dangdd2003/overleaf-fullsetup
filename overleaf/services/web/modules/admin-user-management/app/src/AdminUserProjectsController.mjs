import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import { promiseMapWithLimit } from '@overleaf/promise-utils'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import OwnershipTransferHandler from '../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs'
import TagsHandler from '../../../../app/src/Features/Tags/TagsHandler.mjs'
import ProjectDeleter from '../../../../app/src/Features/Project/ProjectDeleter.mjs'
import ProjectAuditLogHandler from '../../../../app/src/Features/Project/ProjectAuditLogHandler.mjs'
import { DeletedProjectReasons } from '../../../../app/src/Features/Project/DeletedProjectReasons.mjs'
import { ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { Project } from '../../../../app/src/models/Project.mjs'
import { DeletedProject } from '../../../../app/src/models/DeletedProject.mjs'
import { getUserById } from './AdminUserQuery.mjs'
import {
  BadRequestError,
  NotFoundError,
  ConflictError,
  isSameUser,
} from './AdminUserGuards.mjs'

// Same color core's OwnershipTransferHandler uses for its transferred-from tag
const TRANSFER_TAG_COLOR = '#434AF0'

// Batch endpoints do work per project, so one request is bounded
const MAX_BATCH_SIZE = 100

const PROJECT_ID_RE = /^[0-9a-f]{24}$/i

// Core's transfer errors, as the codes the endpoints answer with
function transferErrorCode(err) {
  if (
    err.message === 'cannot_transfer_to_self' ||
    err.message?.includes('identical users')
  ) {
    return 'cannot_transfer_to_self'
  }
  if (
    err.name === 'UserNotFoundError' ||
    err.message?.includes('user not found') ||
    err.message?.includes('missing destination user') ||
    err.message?.includes('missing source user')
  ) {
    return 'user_not_found'
  }
  if (
    err.name === 'ProjectNotFoundError' ||
    err.message?.includes('project not found')
  ) {
    return 'project_not_found'
  }
  return null
}

function statusOf(err) {
  if (err instanceof BadRequestError) return 400
  if (err instanceof NotFoundError) return 404
  if (err instanceof ConflictError) return 409
  return 500
}

// Projects owned by userId. On their own account the caller may only do what
// loses nothing (allowSelf): restore a project or change its TeX Live version
function requireTarget(req, { allowSelf = false } = {}) {
  const { userId } = req.params
  if (!ObjectId.isValid(userId)) {
    throw new BadRequestError('invalid_user_id')
  }
  const callerUserId = SessionManager.getLoggedInUserId(req.session)
  if (!allowSelf && isSameUser(callerUserId, userId)) {
    throw new BadRequestError('cannot_change_own_account')
  }
  return { userId, callerUserId, ipAddress: req.ip || '0.0.0.0' }
}

// A live project the user owns (transferOwnership does not check its owner)
async function ensureOwnedProject(userId, projectId) {
  const owned = await Project.exists({
    _id: new ObjectId(projectId),
    owner_ref: new ObjectId(userId),
  })
  if (!owned) {
    throw new NotFoundError('project_not_found')
  }
}

// A deleted project the user owned, and no live project with its id
async function ensureDeletedOwnedProject(userId, projectId) {
  const deleted = await DeletedProject.exists({
    'deleterData.deletedProjectId': new ObjectId(projectId),
    'deleterData.deletedProjectOwnerId': new ObjectId(userId),
    project: { $type: 'object' },
  })
  if (!deleted) {
    throw new NotFoundError('project_not_found')
  }
  const active = await Project.exists({ _id: new ObjectId(projectId) })
  if (active) {
    throw new ConflictError('project_is_active')
  }
}

async function transferOne({
  userId,
  projectId,
  destinationUserId,
  callerUserId,
  ipAddress,
  fromUserEmail,
}) {
  await ensureOwnedProject(userId, projectId)

  const handler = OwnershipTransferHandler.promises || OwnershipTransferHandler
  await handler.transferOwnership(projectId, destinationUserId, {
    fromUserId: userId,
    sessionUserId: callerUserId,
    allowTransferToNonCollaborators: true,
    ipAddress,
  })

  // Same tag core's transfer-all puts on the new owner's projects
  if (fromUserEmail) {
    const tag = await TagsHandler.promises.createTag(
      destinationUserId,
      `transferred-from-${fromUserEmail}`,
      TRANSFER_TAG_COLOR,
      { truncate: true }
    )
    await TagsHandler.promises.addProjectToTag(
      destinationUserId,
      tag._id,
      projectId
    )
  }

  await UserAuditLogHandler.promises.addEntry(
    new ObjectId(userId),
    'admin-transfer-project',
    callerUserId,
    ipAddress,
    { projectId, toUserId: destinationUserId }
  )
}

// Checks shared by the transfer endpoints; returns the destination id
async function requireTransferDestination(req) {
  const destinationUserId = req.body?.newOwnerId || req.body?.toUserId
  if (!destinationUserId || !ObjectId.isValid(destinationUserId)) {
    throw new BadRequestError('invalid_id')
  }
  const { userId } = requireTarget(req)
  if (isSameUser(userId, destinationUserId)) {
    throw new BadRequestError('cannot_transfer_to_self')
  }
  const destinationUser = await getUserById(destinationUserId)
  if (!destinationUser) {
    throw new NotFoundError('user_not_found')
  }
  if (destinationUser.holdingAccount || destinationUser.suspended) {
    throw new BadRequestError('invalid_target_user')
  }
  return destinationUserId
}

async function deleteOne(userId, projectId, { callerUserId, ipAddress }) {
  await ensureOwnedProject(userId, projectId)
  await ProjectDeleter.promises.deleteProject(projectId, {
    deleterUser: { _id: callerUserId },
    ipAddress,
    deletedReason: DeletedProjectReasons.USER,
  })
  await ProjectAuditLogHandler.promises.addEntry(
    new ObjectId(projectId),
    'project-deleted',
    callerUserId,
    ipAddress,
    {}
  )
  await UserAuditLogHandler.promises.addEntry(
    new ObjectId(userId),
    'admin-delete-project',
    callerUserId,
    ipAddress,
    { projectId }
  )
}

async function restoreOne(userId, projectId, { callerUserId, ipAddress }) {
  await ensureDeletedOwnedProject(userId, projectId)
  await ProjectDeleter.promises.undeleteProject(projectId)
  await ProjectAuditLogHandler.promises.addEntry(
    new ObjectId(projectId),
    'project-restored',
    callerUserId,
    ipAddress,
    {}
  )
  await UserAuditLogHandler.promises.addEntry(
    new ObjectId(userId),
    'admin-restore-project',
    callerUserId,
    ipAddress,
    { projectId }
  )
}

async function purgeOne(userId, projectId, { callerUserId, ipAddress }) {
  await ensureDeletedOwnedProject(userId, projectId)
  // Core removes the project's audit log entries with the purge
  await ProjectDeleter.promises.expireDeletedProject(projectId)
  await UserAuditLogHandler.promises.addEntry(
    new ObjectId(userId),
    'admin-purge-project',
    callerUserId,
    ipAddress,
    { projectId }
  )
}

// Same change as the editor's TeX Live menu: open editors follow it
async function setTexLiveOne(
  userId,
  projectId,
  { callerUserId, ipAddress },
  imageName
) {
  if (
    !(Settings.allowedImageNames || []).some(
      image => image.imageName === imageName
    )
  ) {
    throw new BadRequestError('invalid_image_name')
  }
  await ensureOwnedProject(userId, projectId)
  await EditorController.promises.setImageName(projectId, imageName)
  await UserAuditLogHandler.promises.addEntry(
    new ObjectId(userId),
    'admin-change-tex-live',
    callerUserId,
    ipAddress,
    { projectId, imageName }
  )
}

async function runSingle(req, res, action, failCode, options) {
  try {
    const target = requireTarget(req, options)
    const { projectId } = req.params
    if (!PROJECT_ID_RE.test(projectId)) {
      throw new BadRequestError('invalid_id')
    }
    await action(target.userId, projectId, target)
    return res.json({ success: true, projectId })
  } catch (err) {
    if (
      err instanceof BadRequestError ||
      err instanceof NotFoundError ||
      err instanceof ConflictError
    ) {
      return res.status(statusOf(err)).json({ error: err.message })
    }
    logger.error(
      { err, userId: req.params.userId, projectId: req.params.projectId },
      `Failed to ${failCode}`
    )
    return res.status(500).json({ error: `failed_to_${failCode}` })
  }
}

// Runs the action on each id; one project failing does not stop the rest
async function runBatch(req, res, action, failCode, options) {
  try {
    const target = requireTarget(req, options)
    const { projectIds } = req.body || {}
    if (
      !Array.isArray(projectIds) ||
      projectIds.length === 0 ||
      !projectIds.every(
        (id) => typeof id === 'string' && PROJECT_ID_RE.test(id)
      )
    ) {
      throw new BadRequestError('invalid_project_ids')
    }
    if (projectIds.length > MAX_BATCH_SIZE) {
      throw new BadRequestError('batch_too_large')
    }
    const succeeded = []
    const failed = []
    for (const projectId of [...new Set(projectIds)]) {
      try {
        await action(target.userId, projectId, target)
        succeeded.push(projectId)
      } catch (err) {
        if (!(err instanceof NotFoundError || err instanceof ConflictError)) {
          logger.error(
            { err, userId: target.userId, projectId },
            `Failed to ${failCode}`
          )
        }
        failed.push({
          projectId,
          error:
            err instanceof NotFoundError || err instanceof ConflictError
              ? err.message
              : `failed_to_${failCode}`,
        })
      }
    }
    return res.json({ succeeded, failed })
  } catch (err) {
    return res.status(statusOf(err)).json({
      error:
        err instanceof BadRequestError ? err.message : `failed_to_${failCode}`,
    })
  }
}

export const AdminUserProjectsController = {
  async transferProject(req, res) {
    try {
      const target = requireTarget(req)
      const { projectId } = req.params
      if (!PROJECT_ID_RE.test(projectId)) {
        return res.status(400).json({ error: 'invalid_id' })
      }
      const destinationUserId = await requireTransferDestination(req)
      const fromUser = await UserGetter.promises.getUser(target.userId, {
        email: 1,
      })
      await transferOne({
        ...target,
        projectId,
        destinationUserId,
        fromUserEmail: fromUser?.email,
      })
      return res.json({
        success: true,
        projectId,
        newOwnerId: destinationUserId,
      })
    } catch (err) {
      if (err instanceof BadRequestError || err instanceof NotFoundError) {
        return res.status(statusOf(err)).json({ error: err.message })
      }
      const code = transferErrorCode(err)
      if (code) {
        return res
          .status(code === 'cannot_transfer_to_self' ? 400 : 404)
          .json({ error: code })
      }
      logger.error(
        {
          err,
          userId: req.params.userId,
          projectId: req.params.projectId,
          body: req.body,
        },
        'Failed to transfer project'
      )
      return res.status(500).json({ error: 'failed_to_transfer_project' })
    }
  },

  async batchTransferProjects(req, res) {
    try {
      const target = requireTarget(req)
      const { projectIds } = req.body || {}
      if (
        !Array.isArray(projectIds) ||
        projectIds.length === 0 ||
        !projectIds.every(
          (id) => typeof id === 'string' && PROJECT_ID_RE.test(id)
        )
      ) {
        return res.status(400).json({ error: 'invalid_project_ids' })
      }
      if (projectIds.length > MAX_BATCH_SIZE) {
        return res.status(400).json({ error: 'batch_too_large' })
      }
      const destinationUserId = await requireTransferDestination(req)
      const fromUser = await UserGetter.promises.getUser(target.userId, {
        email: 1,
      })
      const succeeded = []
      const failed = []
      await promiseMapWithLimit(5, [...new Set(projectIds)], async projectId => {
        try {
          await transferOne({
            ...target,
            projectId,
            destinationUserId,
            fromUserEmail: fromUser?.email,
          })
          succeeded.push(projectId)
        } catch (err) {
          const code =
            err instanceof NotFoundError ? err.message : transferErrorCode(err)
          if (!code) {
            logger.error(
              { err, userId: target.userId, projectId },
              'Failed to transfer project'
            )
          }
          failed.push({
            projectId,
            error: code || 'failed_to_transfer_project',
          })
        }
      })
      return res.json({ succeeded, failed, newOwnerId: destinationUserId })
    } catch (err) {
      if (err instanceof BadRequestError || err instanceof NotFoundError) {
        return res.status(statusOf(err)).json({ error: err.message })
      }
      logger.error(
        { err, userId: req.params.userId },
        'Failed to transfer selected projects'
      )
      return res.status(500).json({ error: 'failed_to_transfer_project' })
    }
  },

  deleteProject(req, res) {
    return runSingle(req, res, deleteOne, 'delete_project')
  },

  restoreProject(req, res) {
    return runSingle(req, res, restoreOne, 'restore_project', {
      allowSelf: true,
    })
  },

  purgeProject(req, res) {
    return runSingle(req, res, purgeOne, 'purge_project')
  },

  batchDeleteProjects(req, res) {
    return runBatch(req, res, deleteOne, 'delete_project')
  },

  batchRestoreProjects(req, res) {
    return runBatch(req, res, restoreOne, 'restore_project', {
      allowSelf: true,
    })
  },

  batchPurgeProjects(req, res) {
    return runBatch(req, res, purgeOne, 'purge_project')
  },

  setTexLiveImage(req, res) {
    return runSingle(
      req,
      res,
      (userId, projectId, target) =>
        setTexLiveOne(userId, projectId, target, req.body?.imageName),
      'change_tex_live_version',
      { allowSelf: true }
    )
  },
}

export default AdminUserProjectsController
