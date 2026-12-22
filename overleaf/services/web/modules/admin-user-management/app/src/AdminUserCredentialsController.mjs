import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import OneTimeTokenHandler from '../../../../app/src/Features/Security/OneTimeTokenHandler.mjs'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import {
  FEATURE_KEYS,
  REFERENCES_KEYS,
  effectiveGithubSync,
  effectiveSyncFeatures,
  effectiveImportExport,
  effectiveReferences,
  effectiveAccessFeatures,
  getAdminOverride,
  saveAdminOverride,
} from './AdminUserFeatures.mjs'

const ONE_WEEK_IN_S = 7 * 24 * 60 * 60
const ONE_HOUR_IN_S = 60 * 60
const MAX_BATCH_SIZE = 500

const FEATURE_SNAPSHOT_PROJECTION = { features: 1 }

// Loaded on first use: the audit handler reaches the subscription stack
async function addAuditEntry(...args) {
  const { default: UserAuditLogHandler } = await import(
    '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
  )
  return await UserAuditLogHandler.promises.addEntry(...args)
}

// Strict types: a string "false" must not turn a feature on or off
function validateFeatureChanges(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'invalid_features'
  }
  for (const [key, value] of Object.entries(body)) {
    if (!FEATURE_KEYS.includes(key)) return 'invalid_features'
    if (value === null) continue
    if (key === 'collaborators') {
      if (!Number.isInteger(value) || (value !== -1 && value < 1)) {
        return 'invalid_collaborators'
      }
    } else if (key === 'compileTimeout') {
      if (!Number.isInteger(value) || value < 1 || value > 600) {
        return 'invalid_compile_timeout'
      }
    } else if (typeof value !== 'boolean') {
      return 'invalid_features'
    }
  }
  return null
}

// A sync an admin turns off is unlinked, as when the user unlinks it, so that
// nothing keeps its credentials or syncs in the background
const SYNC_PROVIDERS = {
  dropboxSync: 'dropbox',
  nextcloudSync: 'nextcloud',
  gitlabSync: 'gitlab',
  giteaSync: 'gitea',
}

async function unlinkTurnedOffSyncs(userId, changes) {
  const { providerCredentials } = await import(
    './AdminUserIntegrationsController.mjs'
  )
  for (const [key, provider] of Object.entries(SYNC_PROVIDERS)) {
    if (changes[key] !== false) continue
    const credentials = await providerCredentials(provider)
    await credentials?.deleteCredentials(userId)
  }
  if (changes.githubSync === false && Settings.enableGithubSync) {
    // core's hook for an account that lost GitHub
    const { default: Modules } = await import(
      '../../../../app/src/infrastructure/Modules.mjs'
    )
    await Modules.promises.hooks.fire('removeGithub', userId)
  }
}

// Google Drive off: a linked account is unlinked, as core does for Dropbox
async function unlinkGoogleDriveIfLinked(userId) {
  const { default: GoogleDriveOAuthManager } = await import(
    '../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs'
  )
  const status = await GoogleDriveOAuthManager.isLinked(userId)
  if (status.isLinked || status.needsReauth) {
    await GoogleDriveOAuthManager.unlinkAccount(userId)
  }
}

/**
 * Emails a one-time password link, as core's password emails do. The admin
 * gets the link either way: a site without email settings sends nothing, and a
 * failed email must not cost the link.
 */
async function sendPasswordLink(user, { template, expiresIn, urlOf, purpose }) {
  const token = await OneTimeTokenHandler.promises.getNewToken(
    'password',
    { user_id: user._id.toString(), email: user.email, ...(purpose && { purpose }) },
    { expiresIn }
  )
  const link = urlOf(token)
  const expiresAt = new Date(Date.now() + expiresIn * 1000)
  let emailSent = false
  if (Settings.email?.parameters) {
    // Loaded here: the mail stack is heavy and not needed to create a router
    const { default: EmailHandler } = await import(
      '../../../../app/src/Features/Email/EmailHandler.mjs'
    )
    try {
      await EmailHandler.promises.sendEmail(template, {
        to: user.email,
        setNewPasswordUrl: link,
      })
      emailSent = true
    } catch (err) {
      logger.warn({ err, userId: user._id }, 'failed to email a password link')
    }
  }
  return { link, expiresAt, emailSent }
}

// Activation is core's /user/activate page: a password reset on an account
// that was given a random password. Used by bulk create too.
export function sendActivationLink(user) {
  return sendPasswordLink(user, {
    template: 'registered',
    purpose: 'admin-activation',
    expiresIn: ONE_WEEK_IN_S,
    urlOf: token =>
      `${Settings.siteUrl || ''}/user/activate?token=${token}&user_id=${user._id.toString()}`,
  })
}

function sendResetLink(user) {
  return sendPasswordLink(user, {
    template: 'passwordResetRequested',
    expiresIn: ONE_HOUR_IN_S,
    urlOf: token =>
      `${Settings.siteUrl || ''}/user/password/set?passwordResetToken=${token}&email=${encodeURIComponent(user.email)}`,
  })
}

// Only a local account that never logged in can be activated
function isAwaitingActivation(user) {
  return (user.loginCount ?? 0) === 0 && !user.suspended && Boolean(user.hashedPassword)
}

// Only a local account that has logged in can reset its password
function isResettable(user) {
  return (user.loginCount ?? 0) > 0 && !user.suspended && Boolean(user.hashedPassword)
}

async function findUser(userId, projection) {
  return await db.users.findOne({ _id: new ObjectId(String(userId)) }, { projection })
}

const ACTIVATION_PROJECTION = {
  email: 1,
  loginCount: 1,
  suspended: 1,
  hashedPassword: 1,
}

async function sendActivationAndAudit(user, callerUserId, ip) {
  const sent = await sendActivationLink(user)
  await addAuditEntry(
    user._id,
    'admin-send-activation',
    callerUserId,
    ip,
    { emailSent: sent.emailSent }
  )
  return sent
}

export const AdminUserCredentialsController = {
  async setFeatures(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (String(callerUserId) === userId) {
        return res.status(400).json({ error: 'cannot_change_own_account' })
      }
      const validationError = validateFeatureChanges(req.body)
      if (validationError) {
        return res.status(400).json({ error: validationError })
      }

      if (
        (Object.hasOwn(req.body, 'githubSync') && !Settings.enableGithubSync) ||
        (Object.hasOwn(req.body, 'gitlabSync') && !Settings.enableGitlabSync) ||
        (Object.hasOwn(req.body, 'giteaSync') && !Settings.enableGiteaSync) ||
        (Object.hasOwn(req.body, 'dropboxSync') && !Settings.enableDropboxSync) ||
        (Object.hasOwn(req.body, 'nextcloudSync') && !Settings.enableNextcloudSync) ||
        (Object.hasOwn(req.body, 'pandocConversions') &&
          !Settings.enablePandocConversions) ||
        (Object.hasOwn(req.body, 'bulkImport') && !Settings.enableBulkImport) ||
        (Object.hasOwn(req.body, 'pythonRunner') &&
          !Settings.enablePythonRunner) ||
        (Object.hasOwn(req.body, 'mcp') && !Settings.enableMcp) ||
        (!Settings.enableReferences &&
          REFERENCES_KEYS.some(key => Object.hasOwn(req.body, key)))
      ) {
        return res.status(400).json({ error: 'invalid_features' })
      }

      const user = await findUser(userId, { _id: 1 })
      if (!user) {
        return res.status(404).json({ error: 'user_not_found' })
      }

      const changes = req.body
      await saveAdminOverride(userId, changes)
      const { default: FeaturesUpdater } = await import(
        '../../../../app/src/Features/Subscription/FeaturesUpdater.mjs'
      )
      await FeaturesUpdater.promises.refreshFeatures(userId, 'admin-features-change')
      if (changes.googleDrive === false && Settings.enableGoogleDriveSync) {
        await unlinkGoogleDriveIfLinked(userId)
      }
      await unlinkTurnedOffSyncs(userId, changes)

      await addAuditEntry(
        new ObjectId(userId),
        'admin-update-features',
        callerUserId,
        req.ip || '0.0.0.0',
        changes
      )

      const updated = await findUser(userId, FEATURE_SNAPSHOT_PROJECTION)
      const features = updated?.features ?? {}
      const githubSync = await effectiveGithubSync(userId)
      if (githubSync !== undefined) features.githubSync = githubSync
      Object.assign(
        features,
        await effectiveSyncFeatures(userId),
        await effectiveImportExport(userId),
        await effectiveReferences(userId),
        await effectiveAccessFeatures(userId)
      )
      return res.json({
        success: true,
        features,
        adminFeatures: await getAdminOverride(userId),
      })
    } catch (err) {
      logger.error({ err, userId: req.params.userId }, 'Failed to update features')
      return res.status(500).json({ error: 'failed_to_update_features' })
    }
  },

  async setPassword(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      const password = req.body?.password
      if (typeof password !== 'string') {
        return res.status(400).json({ error: 'invalid_password' })
      }

      // Loaded here: the auth stack pulls in the HTTP client and Redis
      const { default: AuthenticationManager } = await import(
        '../../../../app/src/Features/Authentication/AuthenticationManager.mjs'
      )
      const { default: UserSessionsManager } = await import(
        '../../../../app/src/Features/User/UserSessionsManager.mjs'
      )

      const user = await findUser(userId, { email: 1, hashedPassword: 1 })
      if (!user) {
        return res.status(404).json({ error: 'user_not_found' })
      }
      if (!user.hashedPassword) {
        return res.status(400).json({ error: 'sso_only_account' })
      }

      // Same rules as a password the user sets, e.g. "password_too_short"
      const validationError = AuthenticationManager.validatePassword(
        password,
        user.email
      )
      if (validationError) {
        return res
          .status(400)
          .json({ error: `password_${validationError.info?.code}` })
      }

      const { default: HaveIBeenPwned } = await import(
        '../../../../app/src/Features/Authentication/HaveIBeenPwned.mjs'
      )
      try {
        if (await HaveIBeenPwned.promises.checkPasswordForReuse(password)) {
          return res.status(400).json({ error: 'password_too_common' })
        }
      } catch (err) {
        logger.warn({ err, userId }, 'cannot check password for re-use')
      }

      const hashedPassword =
        await AuthenticationManager.promises.hashPassword(password)
      await db.users.updateOne(
        { _id: user._id },
        { $set: { hashedPassword }, $unset: { password: '' } }
      )

      // The admin keeps their own session; everyone else is signed out
      const isSelf = String(callerUserId) === userId
      await UserSessionsManager.promises.removeSessionsFromRedis(
        { _id: user._id },
        isSelf ? req.sessionID : undefined
      )
      await OneTimeTokenHandler.promises.expireAllTokensForUser(userId, 'password')

      await addAuditEntry(
        user._id,
        'admin-set-password',
        callerUserId,
        req.ip || '0.0.0.0',
        { isSelf }
      )

      return res.json({ success: true })
    } catch (err) {
      logger.error({ err, userId: req.params.userId }, 'Failed to set password')
      return res.status(500).json({ error: 'failed_to_set_password' })
    }
  },

  async sendActivation(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (String(callerUserId) === userId) {
        return res.status(400).json({ error: 'cannot_change_own_account' })
      }

      const user = await findUser(userId, ACTIVATION_PROJECTION)
      if (!user) {
        return res.status(404).json({ error: 'user_not_found' })
      }
      if (!isAwaitingActivation(user)) {
        return res.status(400).json({ error: 'not_awaiting_activation' })
      }

      const sent = await sendActivationAndAudit(
        user,
        callerUserId,
        req.ip || '0.0.0.0'
      )
      return res.json({
        success: true,
        emailSent: sent.emailSent,
        link: sent.link,
        expiresAt: sent.expiresAt.toISOString(),
      })
    } catch (err) {
      logger.error({ err, userId: req.params.userId }, 'Failed to send activation')
      return res.status(500).json({ error: 'failed_to_send_activation' })
    }
  },

  async getActivationLink(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (String(callerUserId) === userId) {
        return res.status(400).json({ error: 'cannot_change_own_account' })
      }
      const user = await findUser(userId, ACTIVATION_PROJECTION)
      if (!user) return res.status(404).json({ error: 'user_not_found' })
      if (!isAwaitingActivation(user)) {
        return res.status(400).json({ error: 'not_awaiting_activation' })
      }
      const token = await db.tokens.findOne({
        use: 'password',
        'data.user_id': user._id.toString(),
        'data.email': user.email,
        'data.purpose': 'admin-activation',
        expiresAt: { $gt: new Date() },
        usedAt: { $exists: false },
        peekCount: { $not: { $gte: OneTimeTokenHandler.MAX_PEEKS } },
      }, { sort: { createdAt: -1 }, projection: { token: 1, expiresAt: 1 } })
      if (!token) return res.status(404).json({ error: 'activation_link_not_found' })
      await addAuditEntry(user._id, 'admin-view-activation-link', callerUserId, req.ip || '0.0.0.0', {})
      res.set('Cache-Control', 'no-store')
      return res.json({
        link: `${Settings.siteUrl || ''}/user/activate?token=${token.token}&user_id=${user._id.toString()}`,
        expiresAt: token.expiresAt.toISOString(),
      })
    } catch (err) {
      logger.error({ err, userId: req.params.userId }, 'Failed to retrieve activation link')
      return res.status(500).json({ error: 'failed_to_get_activation_link' })
    }
  },

  async sendPasswordReset(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      if (String(callerUserId) === userId) {
        return res.status(400).json({ error: 'cannot_reset_own_password' })
      }

      const user = await findUser(userId, ACTIVATION_PROJECTION)
      if (!user) {
        return res.status(404).json({ error: 'user_not_found' })
      }
      if (!isResettable(user)) {
        return res.status(400).json({ error: 'not_eligible_for_reset' })
      }

      const sent = await sendResetLink(user)
      await addAuditEntry(
        user._id,
        'admin-send-password-reset',
        callerUserId,
        req.ip || '0.0.0.0',
        { emailSent: sent.emailSent }
      )
      return res.json({
        success: true,
        emailSent: sent.emailSent,
        link: sent.link,
        expiresAt: sent.expiresAt.toISOString(),
      })
    } catch (err) {
      logger.error({ err, userId: req.params.userId }, 'Failed to send password reset')
      return res.status(500).json({ error: 'failed_to_send_password_reset' })
    }
  },

  async batchSendActivation(req, res) {
    try {
      const { userIds } = req.body || {}
      if (!Array.isArray(userIds) || userIds.length === 0) {
        return res.status(400).json({ error: 'invalid_user_ids' })
      }
      if (userIds.length > MAX_BATCH_SIZE) {
        return res.status(400).json({ error: 'too_many_users' })
      }

      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      const ip = req.ip || '0.0.0.0'
      let sentCount = 0
      const failed = []
      // accounts whose email could not be sent get their link to hand over
      const links = []

      for (const rawId of userIds) {
        const userId = typeof rawId === 'string' ? rawId.trim() : ''
        if (!ObjectId.isValid(userId)) {
          failed.push({ userId: rawId, reason: 'invalid_user_id' })
          continue
        }
        if (String(callerUserId) === userId) {
          failed.push({ userId, reason: 'cannot_change_own_account' })
          continue
        }
        try {
          const user = await findUser(userId, ACTIVATION_PROJECTION)
          if (!user) {
            failed.push({ userId, reason: 'user_not_found' })
            continue
          }
          if (!isAwaitingActivation(user)) {
            failed.push({ userId, reason: 'not_awaiting_activation' })
            continue
          }
          const sent = await sendActivationAndAudit(user, callerUserId, ip)
          if (sent.emailSent) {
            sentCount++
          } else {
            links.push({
              userId,
              link: sent.link,
              expiresAt: sent.expiresAt?.toISOString?.() ?? null,
            })
          }
        } catch (err) {
          logger.error({ err, userId }, 'Failed to send activation in batch')
          failed.push({ userId, reason: err.message || 'failed_to_send' })
        }
      }

      return res.json({ success: true, sentCount, links, failed })
    } catch (err) {
      logger.error({ err, body: req.body }, 'Failed to process batch activation')
      return res.status(500).json({ error: 'failed_to_batch_send_activation' })
    }
  },
}

export default AdminUserCredentialsController
