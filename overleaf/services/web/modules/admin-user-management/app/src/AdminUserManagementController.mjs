import Path from 'node:path'
import { fileURLToPath } from 'node:url'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserSessionsManager from '../../../../app/src/Features/User/UserSessionsManager.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import OneTimeTokenHandler from '../../../../app/src/Features/Security/OneTimeTokenHandler.mjs'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import {
  countUsersByStatus,
  getActiveUsers,
  getDeletedUsers,
  getUserById,
  getUserAuditLogCounts,
  escapeRegExp,
} from './AdminUserQuery.mjs'
import { Project } from '../../../../app/src/models/Project.mjs'
import { User } from '../../../../app/src/models/User.mjs'
import {
  ensureCanDeleteUser,
  loadAccountAuth,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} from './AdminUserGuards.mjs'
import {
  authMethodsOf,
  hasPassword,
  externalIdentifiersOf,
} from './AdminUserSso.mjs'
import {
  setAdminStatus,
  checkTransferTarget,
  deleteAccount,
  transferOwnedProjects,
} from './AdminUserAccountController.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import UserUpdater from '../../../../app/src/Features/User/UserUpdater.mjs'
import EmailHelper from '../../../../app/src/Features/Helpers/EmailHelper.mjs'
import { restoreUserAndProjects, purgeDeletedUser } from './AdminUserRestorer.mjs'
import { UserAuditLogEntry } from '../../../../app/src/models/UserAuditLogEntry.mjs'
import UserCreator from '../../../../app/src/Features/User/UserCreator.mjs'
import AuthenticationManager from '../../../../app/src/Features/Authentication/AuthenticationManager.mjs'

const __dirname = Path.dirname(fileURLToPath(import.meta.url))

const PASSWORD_LINK_TTL_SECONDS = 7 * 24 * 60 * 60

const PROJECT_STATUSES = ['all', 'active', 'archived', 'trashed', 'deleted']
const PROJECT_SORTS = ['name', 'lastUpdated', 'deletedAt']

// trashed wins over archived, as in the user's own project list
function projectStatusFor(project, ownerId) {
  const has = list =>
    Array.isArray(list) && list.some(id => String(id) === String(ownerId))
  if (has(project.trashed)) return 'trashed'
  if (has(project.archived)) return 'archived'
  return 'active'
}

/**
 * A one-week password link for a user, in the token shape
 * PasswordResetHandler.getUserForPasswordResetToken reads ({ user_id, email }).
 */
async function createPasswordSetupLink(userId, email) {
  const token = await OneTimeTokenHandler.promises.getNewToken(
    'password',
    { user_id: userId.toString(), email },
    { expiresIn: PASSWORD_LINK_TTL_SECONDS }
  )
  return {
    url: `${Settings.siteUrl || ''}/user/password/set?passwordResetToken=${token}&email=${encodeURIComponent(email)}`,
    expiresAt: new Date(Date.now() + PASSWORD_LINK_TTL_SECONDS * 1000),
  }
}

// The archived account fields the account page shows, as getUserById shows them
const ADMIN_DELETED_USER_FIELDS = [
  '_id',
  'email',
  'emails',
  'first_name',
  'last_name',
  'isAdmin',
  'signUpDate',
  'lastActive',
  'lastLoggedIn',
  'loginCount',
  'lastLoginIp',
  'role',
  'institution',
]

// A deleted user keeps its document in deletedUsers until it expires
async function findDeletedUserRecord(userId) {
  return await db.deletedUsers.findOne({
    'deleterData.deletedUserId': new ObjectId(String(userId)),
    user: { $type: 'object' },
  })
}

// The page's view of a deleted user: the archived fields, with the deleter
// resolved from users, then from deletedUsers. Never the password hash.
async function getDeletedUserDetail(userId) {
  const record = await findDeletedUserRecord(userId)
  if (!record) return null
  const { deleterData, user: archived } = record
  const deleterId = deleterData?.deleterId
  let deleterEmail
  let deleterResolved = false
  if (deleterId) {
    const active = await db.users.findOne(
      { _id: deleterId },
      { projection: { email: 1 } }
    )
    const archivedDeleter = active
      ? null
      : await db.deletedUsers.findOne(
          { 'deleterData.deletedUserId': deleterId },
          { projection: { 'user.email': 1 } }
        )
    deleterResolved = Boolean(active || archivedDeleter?.user)
    deleterEmail = active?.email ?? archivedDeleter?.user?.email
  }
  const fields = {}
  for (const key of ADMIN_DELETED_USER_FIELDS) {
    if (archived[key] !== undefined) fields[key] = archived[key]
  }
  return {
    ...fields,
    lastActive: archived.lastActive || archived.lastLoggedIn || null,
    authMethods: authMethodsOf(archived),
    hasPassword: hasPassword(archived),
    identifiers: externalIdentifiersOf(archived),
    deleted: true,
    deletedAt: deleterData?.deletedAt,
    deleter: {
      id: deleterId?.toString(),
      email: deleterEmail,
      resolved: deleterResolved,
      ipAddress: deleterData?.deleterIpAddress,
    },
  }
}

// Batch endpoints do work per item (deletes, bcrypt hashes, session sweeps),
// so one request is bounded.
const MAX_BATCH_SIZE = 500

function batchTooLarge(items) {
  return Array.isArray(items) && items.length > MAX_BATCH_SIZE
}

// A comma-separated list of action codes from the page, kept to code shapes
function parseOperationList(value) {
  if (typeof value !== 'string') return []
  return value
    .split(',')
    .filter(code => /^[a-z0-9][a-z0-9-]{0,99}$/.test(code))
    .slice(0, 200)
}

export const AdminUserManagementController = {
  async renderUserListPage(req, res, next) {
    try {
      // The first page is rendered with the same query the list page asks for
      const initialUsers = req.query.status === 'deleted'
        ? undefined
        : await getActiveUsers({ ...req.query, limit: req.query.pageSize ?? req.query.limit })
      res.render(Path.resolve(__dirname, '../views/user_list'), {
        initialUsers,
      })
    } catch (err) {
      next(err)
    }
  },

  renderOverviewPage(req, res) {
    res.render(Path.resolve(__dirname, '../views/users_overview'))
  },

  async getOverview(req, res, next) {
    try {
      res.json({ users: await countUsersByStatus() })
    } catch (err) {
      next(err)
    }
  },

  async renderUserDetailPage(req, res, next) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(404).render('general/404')
      }

      const targetUser = await getUserById(userId)
      if (!targetUser && !(await findDeletedUserRecord(userId))) {
        return res.status(404).render('general/404')
      }

      res.render(Path.resolve(__dirname, '../views/user_detail'), {
        targetUserId: userId,
        aiEnabled: Boolean(Settings.aiAssist?.enabled),
        driveEnabled: Boolean(Settings.enableGoogleDriveSync),
        // the editor's TeX Live menu, for changing a project's version
        imageNames: (Settings.allowedImageNames || []).map(
          ({ imageName, imageDesc }) => ({ imageName, imageDesc, allowed: true })
        ),
      })
    } catch (err) {
      return next(err)
    }
  },

  async getActiveUsers(req, res) {
    try {
      const { search, page, limit, sortBy, sortOrder, status, role, auth } =
        req.query
      const result = await getActiveUsers({
        search,
        page,
        limit,
        sortBy,
        sortOrder,
        status,
        role,
        auth,
      })
      res.json(result)
    } catch (err) {
      logger.error({ err, query: req.query }, 'Failed to fetch active users')
      res.status(500).json({ error: 'failed_to_fetch_users' })
    }
  },

  async getDeletedUsers(req, res) {
    try {
      const { search, page, limit, role, auth, sortBy, sortOrder } = req.query
      const result = await getDeletedUsers({
        search,
        page,
        limit,
        role,
        auth,
        sortBy,
        sortOrder,
      })
      res.json(result)
    } catch (err) {
      logger.error({ err, query: req.query }, 'Failed to fetch deleted users')
      res.status(500).json({ error: 'failed_to_fetch_deleted_users' })
    }
  },

  async getUser(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(404).json({ error: 'user_not_found' })
      }
      const hardDeletionDelayMs =
        Settings.userHardDeletionDelay || 90 * 24 * 60 * 60 * 1000
      const retentionDays = Math.round(
        hardDeletionDelayMs / (1000 * 60 * 60 * 24)
      )
      const user = await getUserById(userId)
      if (!user) {
        // a deleted user is read-only here, and can be restored or purged
        const deletedUser = await getDeletedUserDetail(userId)
        if (!deletedUser) {
          return res.status(404).json({ error: 'user_not_found' })
        }
        return res.json({
          user: deletedUser,
          config: { retentionDays },
          isSelf: false,
        })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      const isSelf = String(callerUserId) === String(userId)
      const { user: login, locked } = await loadAccountAuth(userId)
      const githubSync = Settings.enableGithubSync
        ? await (await import('./AdminUserFeatures.mjs')).effectiveGithubSync(userId)
        : undefined
      const syncFeatures = Settings.enableGoogleDriveSync || Settings.enableGitlabSync || Settings.enableGiteaSync || Settings.enableDropboxSync || Settings.enableNextcloudSync
        ? await (await import('./AdminUserFeatures.mjs')).effectiveSyncFeatures(userId)
        : {}
      const importExport =
        Settings.enablePandocConversions ||
        Settings.enableBulkImport ||
        Settings.enablePythonRunner
          ? await (
              await import('./AdminUserFeatures.mjs')
            ).effectiveImportExport(userId)
          : {}
      const references = Settings.enableReferences
        ? await (
            await import('./AdminUserFeatures.mjs')
          ).effectiveReferences(userId)
        : {}
      const access = await (
        await import('./AdminUserFeatures.mjs')
      ).effectiveAccessFeatures(userId)
      const adminPanel = (login?.featuresOverrides ?? []).find(
        override => override.note === 'admin-panel'
      )
      res.json({
        user: {
          ...user,
          authMethods: authMethodsOf(login ?? {}),
          hasPassword: hasPassword(login),
          identifiers: externalIdentifiersOf(login ?? {}),
          ...(login?.lastLoginIp && { lastLoginIp: login.lastLoginIp }),
          locked,
          features: {
            ...user.features,
            ...(githubSync !== undefined && { githubSync }),
            ...syncFeatures,
            ...importExport,
            ...references,
            ...access,
          },
          adminFeatures: adminPanel?.features ?? {},
        },
        config: { retentionDays },
        isSelf,
      })
    } catch (err) {
      logger.error({ err, userId: req.params.userId }, 'Failed to fetch user')
      res.status(500).json({ error: 'failed_to_fetch_user' })
    }
  },

  async updateUserProfile(req, res) {
    try {
      const { userId } = req.params
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }

      const { first_name, last_name } = req.body || {}
      const firstNameSafe = typeof first_name === 'string' ? first_name.trim().slice(0, 100) : ''
      const lastNameSafe = typeof last_name === 'string' ? last_name.trim().slice(0, 100) : ''

      // The external login provider owns the name when it updates details on login
      const { user: current, locked } = await loadAccountAuth(userId)
      if (
        locked.details &&
        ((current?.first_name ?? '') !== firstNameSafe ||
          (current?.last_name ?? '') !== lastNameSafe)
      ) {
        throw new BadRequestError('sso_locked')
      }

      const result = await db.users.updateOne(
        { _id: new ObjectId(userId) },
        { $set: { first_name: firstNameSafe, last_name: lastNameSafe } }
      )
      if (result?.matchedCount === 0) {
        throw new NotFoundError('user_not_found')
      }

      await UserAuditLogHandler.promises.addEntry(
        new ObjectId(userId),
        'admin-update-user',
        callerUserId,
        req.ip || '0.0.0.0',
        { first_name: firstNameSafe, last_name: lastNameSafe }
      )

      // the session keeps a copy of the own name, as on the settings page
      if (String(userId) === String(callerUserId)) {
        SessionManager.setInSessionUser(req.session, {
          first_name: firstNameSafe,
          last_name: lastNameSafe,
        })
      }

      const updatedUser = await getUserById(userId)
      res.json({ success: true, user: updatedUser })
    } catch (err) {
      if (err instanceof BadRequestError) {
        return res.status(400).json({ error: err.message })
      }
      if (err instanceof NotFoundError) {
        return res.status(404).json({ error: err.message })
      }
      logger.error({ err, body: req.body }, 'Failed to update user profile')
      res.status(500).json({ error: 'failed_to_update_profile' })
    }
  },

  async updateAdminStatus(req, res) {
    try {
      const { userId } = req.params
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }

      // Strict: Boolean("false") is true, so a string must not grant admin
      if (typeof req.body?.isAdmin !== 'boolean') {
        return res.status(400).json({ error: 'invalid_admin_status' })
      }

      const newIsAdmin = req.body.isAdmin

      await setAdminStatus(callerUserId, userId, newIsAdmin, req.ip || '0.0.0.0')

      res.json({ success: true, isAdmin: newIsAdmin })
    } catch (err) {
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
      logger.error({ err, userId: req.params.userId }, 'Failed to update admin status')
      res.status(500).json({ error: 'failed_to_update_admin_status' })
    }
  },

  async generatePasswordResetLink(req, res) {
    try {
      const { userId } = req.params
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (String(userId) === String(callerUserId)) {
        return res.status(400).json({ error: 'cannot_reset_own_password' })
      }
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      const user = await db.users.findOne(
        { _id: new ObjectId(userId) },
        { projection: { email: 1, hashedPassword: 1, loginCount: 1, suspended: 1 } }
      )
      if (!user) {
        return res.status(404).json({ error: 'user_not_found' })
      }
      if (!hasPassword(user) || user.suspended || !(user.loginCount > 0)) {
        return res.status(400).json({ error: 'not_eligible_for_reset' })
      }

      const link = await createPasswordSetupLink(user._id, user.email)
      const resetUrl = link.url
      const expiresAt = link.expiresAt.toISOString()

      await UserAuditLogHandler.promises.addEntry(
        new ObjectId(userId),
        'admin-generate-password-reset',
        callerUserId,
        req.ip || '0.0.0.0',
        {}
      )

      res.json({ resetUrl, expiresAt })
    } catch (err) {
      logger.error({ err, userId: req.params.userId }, 'Failed to generate reset link')
      res.status(500).json({ error: 'failed_to_generate_reset_link' })
    }
  },

  async deleteUser(req, res) {
    try {
      const { userId } = req.params
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      const targetUser = await getUserById(userId)
      if (!targetUser) {
        return res.status(404).json({ error: 'user_not_found' })
      }

      await ensureCanDeleteUser(callerUserId, targetUser)
      const { sendEmail, toUserId } = req.body || {}
      const transferTo = await checkTransferTarget(toUserId, [userId])

      const transferredCount = await deleteAccount(
        callerUserId,
        targetUser,
        { sendEmail, toUserId: transferTo },
        req.ip || '0.0.0.0'
      )

      res.json({ success: true, transferredCount })
    } catch (err) {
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
      logger.error({ err, userId: req.params.userId }, 'Failed to delete user')
      res.status(500).json({ error: 'failed_to_delete_user' })
    }
  },

  async restoreUser(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)

      const result = await restoreUserAndProjects(
        userId,
        callerUserId,
        req.ip || '0.0.0.0'
      )

      res.json({
        success: true,
        restoredProjectCount: result.restoredProjectCount,
        failedProjectIds: result.failedProjectIds || [],
      })
    } catch (err) {
      if (err instanceof NotFoundError) {
        return res.status(404).json({ error: err.message })
      }
      if (err instanceof ConflictError) {
        return res.status(409).json({ error: err.message })
      }
      logger.error({ err, userId: req.params.userId }, 'Failed to restore user')
      res.status(500).json({ error: 'failed_to_restore_user' })
    }
  },

  async purgeDeletedUser(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)

      const result = await purgeDeletedUser(
        userId,
        callerUserId,
        req.ip || '0.0.0.0'
      )

      res.json(result)
    } catch (err) {
      if (err instanceof NotFoundError) {
        return res.status(404).json({ error: err.message })
      }
      if (err instanceof ConflictError) {
        return res.status(409).json({ error: err.message })
      }
      logger.error({ err, userId: req.params.userId }, 'Failed to purge deleted user')
      res.status(500).json({ error: 'failed_to_purge_deleted_user' })
    }
  },

  async getUserSessions(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }

      const sessionsManager =
        UserSessionsManager.promises || UserSessionsManager
      const sessions =
        (await sessionsManager.getAllUserSessions({ _id: userId })) || []

      res.json({
        sessions,
        count: sessions.length,
      })
    } catch (err) {
      logger.error(
        { err, userId: req.params.userId },
        'Failed to fetch user sessions'
      )
      res.status(500).json({ error: 'failed_to_fetch_sessions' })
    }
  },

  async revokeUserSessions(req, res) {
    try {
      const { userId } = req.params
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }

      const retainSessionID = callerUserId === userId ? req.sessionID : null

      const sessionsManager =
        UserSessionsManager.promises || UserSessionsManager
      const revokedCount =
        (await sessionsManager.removeSessionsFromRedis(
          { _id: userId },
          retainSessionID
        )) ?? 0

      await UserAuditLogHandler.promises.addEntry(
        new ObjectId(userId),
        'admin-revoke-sessions',
        callerUserId,
        req.ip || '0.0.0.0',
        {
          retainedSelf: Boolean(retainSessionID),
          revokedCount,
        }
      )

      res.json({
        success: true,
        revokedCount,
      })
    } catch (err) {
      logger.error(
        { err, userId: req.params.userId },
        'Failed to revoke user sessions'
      )
      res.status(500).json({ error: 'failed_to_revoke_sessions' })
    }
  },

  async addEmail(req, res) {
    try {
      const { userId } = req.params
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }

      const { email } = req.body || {}
      const parsedEmail = EmailHelper.parseEmail(email)
      if (!parsedEmail) {
        return res.status(400).json({ error: 'invalid_email' })
      }

      const targetUser = await getUserById(userId)
      if (!targetUser) {
        return res.status(404).json({ error: 'user_not_found' })
      }

      const existingUser = await (
        UserGetter.promises?.getUserByAnyEmail || UserGetter.getUserByAnyEmail
      )(parsedEmail)
      if (existingUser) {
        return res.status(409).json({ error: 'email_already_registered' })
      }

      const userUpdater = UserUpdater.promises || UserUpdater
      await userUpdater.addEmailAddress(
        userId,
        parsedEmail,
        { confirmed: true },
        { initiatorId: callerUserId, ipAddress: req.ip || '0.0.0.0', info: {} }
      )
      const confirmFn = userUpdater.confirmEmail || UserUpdater.promises?.confirmEmail
      if (confirmFn) {
        await confirmFn(userId, parsedEmail)
      }

      await UserAuditLogHandler.promises.addEntry(
        new ObjectId(userId),
        'admin-added-email',
        callerUserId,
        req.ip || '0.0.0.0',
        { email: parsedEmail }
      )

      const updatedUser = await getUserById(userId)
      res.json({ success: true, user: updatedUser })
    } catch (err) {
      if (
        err.name === 'EmailExistsError' ||
        err.message?.includes('already registered') ||
        err.message?.includes('already exists')
      ) {
        return res.status(409).json({ error: 'email_already_registered' })
      }
      logger.error(
        { err, userId: req.params.userId, body: req.body },
        'Failed to add user email'
      )
      res.status(500).json({ error: 'failed_to_add_email' })
    }
  },

  async removeEmail(req, res) {
    try {
      const { userId } = req.params
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }

      const { email } = req.body || {}
      const parsedEmail = EmailHelper.parseEmail(email)
      if (!parsedEmail) {
        return res.status(400).json({ error: 'invalid_email' })
      }

      const targetUser = await getUserById(userId)
      if (!targetUser) {
        // a deleted user: the archived copy loses the address, so that a
        // restore does not fail on an address another account uses now
        const archived = await findDeletedUserRecord(userId)
        if (!archived) {
          return res.status(404).json({ error: 'user_not_found' })
        }
        if (archived.user.email === parsedEmail) {
          return res.status(400).json({ error: 'cannot_remove_primary_email' })
        }
        const { modifiedCount } = await db.deletedUsers.updateOne(
          { _id: archived._id, 'user.emails.email': parsedEmail },
          { $pull: { 'user.emails': { email: parsedEmail } } }
        )
        if (modifiedCount === 0) {
          return res.status(404).json({ error: 'email_not_found' })
        }
        await UserAuditLogHandler.promises.addEntry(
          new ObjectId(userId),
          'admin-removed-email',
          callerUserId,
          req.ip || '0.0.0.0',
          { email: parsedEmail }
        )
        return res.json({
          success: true,
          user: await getDeletedUserDetail(userId),
        })
      }

      if (targetUser.email === parsedEmail) {
        return res.status(400).json({ error: 'cannot_remove_primary_email' })
      }

      const userUpdater = UserUpdater.promises || UserUpdater
      await userUpdater.removeEmailAddress(
        userId,
        parsedEmail,
        { initiatorId: callerUserId, ipAddress: req.ip || '0.0.0.0', info: {} }
      )

      await UserAuditLogHandler.promises.addEntry(
        new ObjectId(userId),
        'admin-removed-email',
        callerUserId,
        req.ip || '0.0.0.0',
        { email: parsedEmail }
      )

      const updatedUser = await getUserById(userId)
      res.json({ success: true, user: updatedUser })
    } catch (err) {
      if (err.message === 'cannot remove primary email') {
        return res.status(400).json({ error: 'cannot_remove_primary_email' })
      }
      logger.error(
        { err, userId: req.params.userId, body: req.body },
        'Failed to remove user email'
      )
      res.status(500).json({ error: 'failed_to_remove_email' })
    }
  },

  async setPrimaryEmail(req, res) {
    try {
      const { userId } = req.params
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }

      const { email } = req.body || {}
      const parsedEmail = EmailHelper.parseEmail(email)
      if (!parsedEmail) {
        return res.status(400).json({ error: 'invalid_email' })
      }

      const targetUser = await getUserById(userId)
      if (!targetUser) {
        return res.status(404).json({ error: 'user_not_found' })
      }

      const userUpdater = UserUpdater.promises || UserUpdater
      await userUpdater.setDefaultEmailAddress(
        userId,
        parsedEmail,
        true,
        { initiatorId: callerUserId, ipAddress: req.ip || '0.0.0.0', info: {} }
      )

      await UserAuditLogHandler.promises.addEntry(
        new ObjectId(userId),
        'admin-set-primary-email',
        callerUserId,
        req.ip || '0.0.0.0',
        { email: parsedEmail }
      )

      // the session keeps a copy of the own email, as on the settings page
      if (String(userId) === String(callerUserId)) {
        SessionManager.setInSessionUser(req.session, { email: parsedEmail })
      }

      const updatedUser = await getUserById(userId)
      res.json({ success: true, user: updatedUser })
    } catch (err) {
      logger.error(
        { err, userId: req.params.userId, body: req.body },
        'Failed to set primary email'
      )
      res.status(500).json({ error: 'failed_to_set_primary_email' })
    }
  },

  async getUserProjects(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }

      const page = Math.max(1, parseInt(req.query.page, 10) || 1)
      const limit = Math.min(
        100,
        Math.max(1, parseInt(req.query.limit, 10) || 10)
      )
      const search = (req.query.search || '').trim()
      const status = PROJECT_STATUSES.includes(req.query.status)
        ? req.query.status
        : 'all'
      let sort = PROJECT_SORTS.includes(req.query.sort)
        ? req.query.sort
        : 'lastUpdated'
      if (sort === 'deletedAt' && status !== 'deleted') sort = 'lastUpdated'
      const order =
        req.query.order === 'asc' || req.query.order === 'desc'
          ? req.query.order === 'asc'
            ? 1
            : -1
          : sort === 'name'
            ? 1
            : -1
      const nameRegex = search
        ? new RegExp(escapeRegExp(search), 'i')
        : null
      const ownerId = new ObjectId(userId)
      const searchId = ObjectId.isValid(search) ? new ObjectId(search) : null
      const liveMatch = { owner_ref: ownerId }
      const deletedMatch = {
        project: { $type: 'object' },
        'deleterData.deletedProjectOwnerId': ownerId,
      }
      if (nameRegex) {
        liveMatch.$or = [{ name: nameRegex }, ...(searchId ? [{ _id: searchId }] : [])]
        deletedMatch.$or = [
          { 'project.name': nameRegex },
          ...(searchId ? [{ 'deleterData.deletedProjectId': searchId }] : []),
        ]
      }
      const statusMatches = {
        all: liveMatch,
        active: { ...liveMatch, archived: { $ne: ownerId }, trashed: { $ne: ownerId } },
        archived: { ...liveMatch, archived: ownerId, trashed: { $ne: ownerId } },
        trashed: { ...liveMatch, trashed: ownerId },
      }
      const [all, active, archived, trashed, deleted] = await Promise.all([
        ...Object.values(statusMatches).map(match => Project.countDocuments(match)),
        db.deletedProjects.countDocuments(deletedMatch),
      ])
      const counts = { all, active, archived, trashed, deleted }

      let rows
      let total
      if (status === 'deleted') {
        // Projects the owner had, deleted and not yet purged
        const sortKey = {
          name: 'project.name',
          lastUpdated: 'project.lastUpdated',
          deletedAt: 'deleterData.deletedAt',
        }[sort]
        const entries = await db.deletedProjects
            .find(deletedMatch, {
              projection: {
                'deleterData.deletedProjectId': 1,
                'deleterData.deletedAt': 1,
                'project.name': 1,
                'project.lastUpdated': 1,
                'project.collaberator_refs': 1,
                'project.readOnly_refs': 1,
                'project.publicAccesLevel': 1,
              },
            })
            .sort({ [sortKey]: order, _id: order })
            .skip((page - 1) * limit)
            .limit(limit)
            .toArray()
        total = counts.deleted
        rows = (entries || []).map(entry => ({
          _id: entry.deleterData.deletedProjectId.toString(),
          name: entry.project.name || 'Untitled Project',
          lastUpdated: entry.project.lastUpdated || null,
          collaboratorCount:
            (entry.project.collaberator_refs?.length || 0) +
            (entry.project.readOnly_refs?.length || 0),
          accessLevel: entry.project.publicAccesLevel || 'private',
          status: 'deleted',
          deletedAt: entry.deleterData.deletedAt || null,
        }))
      } else {
        const projects = await Project.find(statusMatches[status], {
            name: 1,
            lastUpdated: 1,
            collaberator_refs: 1,
            readOnly_refs: 1,
            publicAccesLevel: 1,
            archived: 1,
            trashed: 1,
            imageName: 1,
          })
            .sort({ [sort]: order, _id: order })
            .skip((page - 1) * limit)
            .limit(limit)
        total = counts[status]
        rows = (projects || []).map(p => ({
          _id: p._id.toString(),
          name: p.name || 'Untitled Project',
          lastUpdated: p.lastUpdated || null,
          collaboratorCount:
            (p.collaberator_refs?.length || 0) + (p.readOnly_refs?.length || 0),
          accessLevel: p.publicAccesLevel || 'private',
          status: projectStatusFor(p, ownerId),
          deletedAt: null,
          // the bare name the editor's TeX Live menu uses
          imageName: p.imageName ? Path.basename(p.imageName) : null,
        }))
      }

      const formattedProjects = rows

      return res.json({
        projects: formattedProjects,
        total,
        counts,
        page,
        totalPages: Math.ceil(total / limit) || 1,
      })
    } catch (err) {
      logger.error(
        { err, userId: req.params.userId },
        'Failed to fetch user projects'
      )
      return res.status(500).json({ error: 'failed_to_get_projects' })
    }
  },

  async searchUsers(req, res) {
    try {
      const query = String(req.query.query || '').trim().slice(0, 100)
      if (!query || query.length < 1) {
        return res.json({ users: [] })
      }

      const regex = new RegExp(escapeRegExp(query), 'i')
      const users = await User.find(
        {
          $or: [{ email: regex }, { first_name: regex }, { last_name: regex }],
          holdingAccount: { $ne: true },
        },
        {
          _id: 1,
          email: 1,
          first_name: 1,
          last_name: 1,
          isAdmin: 1,
        }
      ).limit(5)

      return res.json({ users: users || [] })
    } catch (err) {
      logger.error({ err, query: req.query.query }, 'Failed to search users')
      return res.status(500).json({ error: 'failed_to_search_users' })
    }
  },

  async transferAllProjects(req, res) {
    try {
      const { userId } = req.params
      const { toUserId, newOwnerId } = req.body || {}
      const destinationUserId = toUserId || newOwnerId

      if (
        !ObjectId.isValid(userId) ||
        !destinationUserId ||
        !ObjectId.isValid(destinationUserId)
      ) {
        return res.status(400).json({ error: 'invalid_id' })
      }

      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (String(userId) === String(callerUserId)) {
        return res.status(400).json({ error: 'cannot_change_own_account' })
      }

      if (String(userId) === String(destinationUserId)) {
        return res.status(400).json({ error: 'cannot_transfer_to_self' })
      }

      const destinationUser = await getUserById(destinationUserId)
      if (!destinationUser) {
        return res.status(404).json({ error: 'user_not_found' })
      }
      if (destinationUser.holdingAccount || destinationUser.suspended) {
        return res.status(400).json({ error: 'invalid_target_user' })
      }

      const result = await transferOwnedProjects(userId, destinationUserId, {
        sessionUserId: callerUserId,
        ipAddress: req.ip,
      })

      await UserAuditLogHandler.promises.addEntry(
        new ObjectId(userId),
        'admin-transfer-projects',
        SessionManager.getLoggedInUserId(req.session),
        req.ip || '0.0.0.0',
        {
          toUserId: destinationUserId,
          projectCount: result?.projectCount ?? 0,
        }
      )

      return res.json({
        success: true,
        transferredCount:
          result?.projectCount ?? result?.transferredCount ?? 0,
        newTagName: result?.newTagName,
      })
    } catch (err) {
      if (
        err.message === 'cannot_transfer_to_self' ||
        err.message?.includes('identical users')
      ) {
        return res.status(400).json({ error: 'cannot_transfer_to_self' })
      }
      if (
        err.name === 'UserNotFoundError' ||
        err.message?.includes('user not found') ||
        err.message?.includes('missing destination user') ||
        err.message?.includes('missing source user')
      ) {
        return res.status(404).json({ error: 'user_not_found' })
      }
      logger.error(
        { err, userId: req.params.userId, body: req.body },
        'Failed to transfer all projects'
      )
      return res.status(500).json({ error: 'failed_to_transfer_projects' })
    }
  },

  async getUserAuditLogs(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }

      const page = Math.max(1, parseInt(req.query.page, 10) || 1)
      const limit = Math.min(
        100,
        Math.max(1, parseInt(req.query.limit, 10) || 10)
      )

      const operation =
        typeof req.query.operation === 'string'
          ? req.query.operation.trim().slice(0, 100)
          : ''
      const search =
        typeof req.query.search === 'string'
          ? req.query.search.trim().slice(0, 100)
          : ''
      const matchQuery = { userId: new ObjectId(userId) }
      if (search) {
        // the table shows change-features as "Change features"
        matchQuery.$or = [
          {
            operation: new RegExp(
              escapeRegExp(search.replace(/\s+/g, '-')),
              'i'
            ),
          },
          { ipAddress: new RegExp(escapeRegExp(search), 'i') },
        ]
        // actions whose translated label matched, sent by the page
        const labelMatches = parseOperationList(req.query.searchOperations)
        if (labelMatches.length) {
          matchQuery.$or.push({ operation: { $in: labelMatches } })
        }
      }
      const searchMatch = matchQuery.$or ? { $or: matchQuery.$or } : {}
      if (operation) matchQuery.operation = operation
      const [entries, total, counts] = await Promise.all([
        UserAuditLogEntry.find(matchQuery)
          .sort({ timestamp: -1, _id: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        UserAuditLogEntry.countDocuments(matchQuery),
        getUserAuditLogCounts(userId, searchMatch),
      ])

      const initiatorIds = [
        ...new Set(
          (entries || [])
            .filter(entry => entry.initiatorId)
            .map(entry => entry.initiatorId.toString())
        ),
      ]
      const initiators = initiatorIds.length
        ? await User.find(
            { _id: { $in: initiatorIds.map(id => new ObjectId(id)) } },
            { email: 1, first_name: 1, last_name: 1 }
          ).lean()
        : []
      const initiatorsById = new Map(
        initiators.map(user => [
          user._id.toString(),
          {
            name: [user.first_name, user.last_name]
              .filter(Boolean)
              .join(' '),
            email: user.email,
          },
        ])
      )
      // an initiator who was deleted is found in deletedUsers until it expires
      const deletedInitiatorIds = initiatorIds.filter(
        id => !initiatorsById.has(id)
      )
      if (deletedInitiatorIds.length) {
        const deletedInitiators = await db.deletedUsers
          .find(
            {
              'deleterData.deletedUserId': {
                $in: deletedInitiatorIds.map(id => new ObjectId(id)),
              },
            },
            {
              projection: {
                'deleterData.deletedUserId': 1,
                'user.email': 1,
                'user.first_name': 1,
                'user.last_name': 1,
              },
            }
          )
          .toArray()
        for (const doc of deletedInitiators) {
          initiatorsById.set(doc.deleterData.deletedUserId.toString(), {
            name: [doc.user?.first_name, doc.user?.last_name]
              .filter(Boolean)
              .join(' '),
            email: doc.user?.email,
            deleted: true,
          })
        }
      }

      return res.json({
        auditLogs: (entries || []).map(entry => ({
          ...entry,
          initiator: entry.initiatorId
            ? initiatorsById.get(entry.initiatorId.toString()) || null
            : null,
        })),
        total,
        page,
        totalPages: Math.ceil(total / limit) || 1,
        counts,
      })
    } catch (err) {
      logger.error(
        { err, userId: req.params?.userId },
        'Failed to fetch user audit logs'
      )
      return res.status(500).json({ error: 'failed_to_get_audit_logs' })
    }
  },

  async bulkCreateUsers(req, res) {
    try {
      const rawUsers = req.body?.users
      if (!Array.isArray(rawUsers) || rawUsers.length === 0) {
        return res.status(400).json({ error: 'invalid_users_array' })
      }
      if (batchTooLarge(rawUsers)) {
        return res.status(400).json({ error: 'too_many_users' })
      }

      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      const created = []
      const skipped = []
      const failed = []

      for (const row of rawUsers) {
        const rawEmail = row?.email
        const parsedEmail = EmailHelper.parseEmail(rawEmail)
        if (!parsedEmail) {
          failed.push({
            email: typeof rawEmail === 'string' ? rawEmail : '',
            reason: 'invalid_email',
          })
          continue
        }

        // One failing row must not abort the batch: the rows before it already exist
        try {
          const userGetter = UserGetter.promises || UserGetter
          const existing = await (
            userGetter.getUserByAnyEmail || UserGetter.getUserByAnyEmail
          )(parsedEmail)
          if (existing) {
            skipped.push({ email: parsedEmail, reason: 'email_already_exists' })
            continue
          }

          const firstName =
            typeof row.first_name === 'string'
              ? row.first_name.trim().slice(0, 100)
              : ''
          const lastName =
            typeof row.last_name === 'string'
              ? row.last_name.trim().slice(0, 100)
              : ''
          // Strict: Boolean("false") is true, so only a real true grants admin
          const isAdmin = row.isAdmin === true
          // Strict: only a real true turns these on
          const ssoOnly = row.ssoOnly === true
          const sendActivation = row.sendActivation === true
          const rawPassword =
            !ssoOnly && typeof row.password === 'string'
              ? row.password.trim()
              : ''

          if (rawPassword.length > 0) {
            // Same policy as a password the user sets (length, characters, not
            // similar to the email); hashing alone would skip it
            const validationError = AuthenticationManager.validatePassword(
              rawPassword,
              parsedEmail
            )
            if (validationError) {
              failed.push({
                email: parsedEmail,
                reason: validationError.info?.code || 'invalid_password',
              })
              continue
            }
          }

          const userCreator = UserCreator.promises || UserCreator
          const newUser = await userCreator.createNewUser(
            {
              email: parsedEmail,
              first_name: firstName,
              last_name: lastName,
              isAdmin,
              analyticsId: crypto.randomUUID(),
              holdingAccount: false,
            },
            {}
          )

          let passwordSet = false
          let emailSent = false
          let setupUrl = null

          if (ssoOnly) {
            await User.updateOne(
              { _id: newUser._id },
              { $unset: { hashedPassword: '' } }
            )
          } else if (rawPassword.length > 0) {
            const hashFn =
              AuthenticationManager.promises?.hashPassword ||
              AuthenticationManager.hashPassword
            const hashedPassword = await hashFn(rawPassword)

            await User.updateOne(
              { _id: newUser._id },
              {
                $set: {
                  hashedPassword,
                  holdingAccount: false,
                  loginCount: 0,
                },
              }
            )
            passwordSet = true
          }

          if (!ssoOnly && sendActivation) {
            // The link is also shown, as the admin can pass it on if mail fails
            const { sendActivationLink } = await import(
              './AdminUserCredentialsController.mjs'
            )
            const sent = await sendActivationLink({
              _id: newUser._id,
              email: parsedEmail,
            })
            setupUrl = sent.link
            emailSent = sent.emailSent
          } else if (!ssoOnly && !passwordSet) {
            setupUrl = (await createPasswordSetupLink(newUser._id, parsedEmail))
              .url
          }

          const auditLogHandler =
            UserAuditLogHandler.promises || UserAuditLogHandler
          await auditLogHandler.addEntry(
            newUser._id,
            'admin-register',
            callerUserId,
            req.ip || '0.0.0.0',
            { isAdmin, passwordSet, ssoOnly }
          )

          created.push({
            _id: newUser._id ? newUser._id.toString() : '',
            email: parsedEmail,
            first_name: firstName,
            last_name: lastName,
            isAdmin,
            passwordSet,
            setupUrl,
            emailSent,
          })
        } catch (err) {
          logger.error({ err, email: parsedEmail }, 'Failed to create user in bulk')
          failed.push({ email: parsedEmail, reason: 'create_failed' })
        }
      }

      return res.json({
        success: true,
        summary: {
          total: rawUsers.length,
          createdCount: created.length,
          skippedCount: skipped.length,
          failedCount: failed.length,
        },
        created,
        skipped,
        failed,
      })
    } catch (err) {
      logger.error({ err }, 'Failed to bulk create users')
      return res.status(500).json({ error: 'failed_to_bulk_create_users' })
    }
  },

  async batchDeleteUsers(req, res) {
    try {
      const { userIds, sendEmail, toUserId } = req.body || {}
      if (!Array.isArray(userIds) || userIds.length === 0) {
        return res.status(400).json({ error: 'invalid_user_ids' })
      }
      if (batchTooLarge(userIds)) {
        return res.status(400).json({ error: 'too_many_users' })
      }
      const transferTo = await checkTransferTarget(toUserId, userIds)

      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      let skippedSelf = false
      let deletedCount = 0
      const failed = []

      for (const rawId of userIds) {
        const userId = typeof rawId === 'string' ? rawId.trim() : ''
        if (!ObjectId.isValid(userId)) {
          failed.push({ userId: rawId, reason: 'invalid_user_id' })
          continue
        }

        if (callerUserId && callerUserId.toString() === userId) {
          skippedSelf = true
          continue
        }

        try {
          const targetUser = await getUserById(userId)
          if (!targetUser) {
            failed.push({ userId, reason: 'user_not_found' })
            continue
          }

          await ensureCanDeleteUser(callerUserId, targetUser)

          await deleteAccount(
            callerUserId,
            targetUser,
            { sendEmail, toUserId: transferTo },
            req.ip || '0.0.0.0'
          )

          deletedCount++
        } catch (err) {
          logger.error({ err, userId }, 'Failed to delete user in batch')
          failed.push({ userId, reason: err.message || 'failed_to_delete' })
        }
      }

      return res.json({
        success: true,
        deletedCount,
        skippedSelf,
        failed,
      })
    } catch (err) {
      if (err instanceof BadRequestError) {
        return res.status(400).json({ error: err.message })
      }
      logger.error({ err, body: req.body }, 'Failed to process batch delete')
      return res.status(500).json({ error: 'failed_to_batch_delete' })
    }
  },

  async batchRevokeUserSessions(req, res) {
    try {
      const { userIds } = req.body || {}
      if (!Array.isArray(userIds) || userIds.length === 0) {
        return res.status(400).json({ error: 'invalid_user_ids' })
      }
      if (batchTooLarge(userIds)) {
        return res.status(400).json({ error: 'too_many_users' })
      }

      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      let totalRevoked = 0
      const failed = []

      const userSessionsManager =
        UserSessionsManager.promises || UserSessionsManager
      const auditLogHandler =
        UserAuditLogHandler.promises || UserAuditLogHandler

      for (const rawId of userIds) {
        const userId = typeof rawId === 'string' ? rawId.trim() : ''
        if (!ObjectId.isValid(userId)) {
          failed.push({ userId: rawId, reason: 'invalid_user_id' })
          continue
        }

        const options = {}
        if (
          callerUserId &&
          callerUserId.toString() === userId &&
          req.sessionID
        ) {
          options.retainSessionID = req.sessionID
        }

        try {
          if (typeof userSessionsManager.removeSessionsFromRedis === 'function') {
            await userSessionsManager.removeSessionsFromRedis(
              { _id: new ObjectId(userId) },
              options.retainSessionID
            )
          }

          await auditLogHandler.addEntry(
            new ObjectId(userId),
            'admin-revoked-sessions',
            callerUserId,
            req.ip || '0.0.0.0',
            {}
          )

          // Counts users: the list page reports "sessions for N selected user(s)"
          totalRevoked++
        } catch (err) {
          logger.error({ err, userId }, 'Failed to revoke user session in batch')
          failed.push({ userId, reason: err.message || 'failed_to_revoke' })
        }
      }

      return res.json({
        success: true,
        totalRevoked,
        failed,
      })
    } catch (err) {
      logger.error(
        { err, body: req.body },
        'Failed to process batch revoke sessions'
      )
      return res.status(500).json({ error: 'failed_to_batch_revoke_sessions' })
    }
  },

  async batchRestoreUsers(req, res) {
    try {
      const { userIds } = req.body || {}
      if (!Array.isArray(userIds) || userIds.length === 0) {
        return res.status(400).json({ error: 'invalid_user_ids' })
      }
      if (batchTooLarge(userIds)) {
        return res.status(400).json({ error: 'too_many_users' })
      }

      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      let restoredCount = 0
      let restoredProjectsCount = 0
      const failed = []

      for (const rawId of userIds) {
        const userId = typeof rawId === 'string' ? rawId.trim() : ''
        if (!ObjectId.isValid(userId)) {
          failed.push({ userId: rawId, reason: 'invalid_user_id' })
          continue
        }

        try {
          const result = await restoreUserAndProjects(
            userId,
            callerUserId,
            req.ip || '0.0.0.0'
          )
          if (result?.failedProjectIds?.length) {
            failed.push({
              userId,
              reason: 'projects_pending_restore',
              failedProjectIds: result.failedProjectIds,
            })
          } else {
            restoredCount++
          }
          restoredProjectsCount += result?.restoredProjectCount || 0
        } catch (err) {
          logger.error({ err, userId }, 'Failed to restore user in batch')
          failed.push({ userId, reason: err.message || 'failed_to_restore' })
        }
      }

      return res.json({
        success: true,
        restoredCount,
        restoredProjectsCount,
        failed,
      })
    } catch (err) {
      logger.error({ err, body: req.body }, 'Failed to process batch restore')
      return res.status(500).json({ error: 'failed_to_batch_restore' })
    }
  },

  async batchPurgeDeletedUsers(req, res) {
    try {
      const { recordIds } = req.body || {}
      if (!Array.isArray(recordIds) || recordIds.length === 0) {
        return res.status(400).json({ error: 'invalid_record_ids' })
      }
      if (batchTooLarge(recordIds)) {
        return res.status(400).json({ error: 'too_many_users' })
      }

      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      let purgedCount = 0
      const failed = []

      for (const rawId of recordIds) {
        const recordId = typeof rawId === 'string' ? rawId.trim() : ''
        if (!ObjectId.isValid(recordId)) {
          failed.push({ recordId: rawId, reason: 'invalid_record_id' })
          continue
        }

        try {
          await purgeDeletedUser(
            recordId,
            callerUserId,
            req.ip || '0.0.0.0'
          )
          purgedCount++
        } catch (err) {
          logger.error(
            { err, recordId },
            'Failed to purge deleted user in batch'
          )
          failed.push({ recordId, reason: err.message || 'failed_to_purge' })
        }
      }

      return res.json({
        success: true,
        purgedCount,
        failed,
      })
    } catch (err) {
      logger.error({ err, body: req.body }, 'Failed to process batch purge')
      return res.status(500).json({ error: 'failed_to_batch_purge' })
    }
  },
}

export default AdminUserManagementController
