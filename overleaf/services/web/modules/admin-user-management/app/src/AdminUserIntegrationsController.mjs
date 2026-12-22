import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import PersonalAccessTokenManager from '../../../../app/src/Features/PersonalAccessToken/PersonalAccessTokenManager.mjs'
import OwnershipTransferHandler from '../../../../app/src/Features/Collaborators/OwnershipTransferHandler.mjs'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { getUserById } from './AdminUserQuery.mjs'

// Same bound as the other batch endpoints
const MAX_BATCH_SIZE = 500

async function getGoogleDriveStatus(userId) {
  if (!Settings.enableGoogleDriveSync) {
    return { available: false, linked: false }
  }
  const { default: GoogleDriveOAuthManager } = await import(
    '../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs'
  )
  const status = await GoogleDriveOAuthManager.isLinked(userId)
  return {
    available: true,
    linked: Boolean(status.isLinked),
    googleEmail: status.googleEmail,
    linkedAt: status.linkedAt,
    needsReauth: status.needsReauth,
  }
}

async function isGitHubLinked(userId) {
  const { default: GitHubCredentialsManager } = await import(
    '../../../github-sync/app/src/GitHubCredentialsManager.mjs'
  )
  const credentials =
    await GitHubCredentialsManager.promises.getCredentials(userId)
  return Boolean(credentials)
}

// Zotero and Mendeley, when References is on and the manager is set up
async function getReferenceLinks(userId) {
  if (!Settings.enableReferences) return {}
  const { PROVIDERS, isProviderConfigured } = await import(
    '../../../references/app/src/ReferencesAccess.mjs'
  )
  const user = await db.users.findOne(
    { _id: new ObjectId(userId) },
    { projection: { refProviders: 1 } }
  )
  return Object.fromEntries(
    PROVIDERS.filter(isProviderConfigured).map(provider => [
      provider,
      Boolean(user?.refProviders?.[provider]),
    ])
  )
}

export async function providerCredentials(provider) {
  // Unlink as the user's own button does: credentials and server-side clones go
  if (provider === 'gitlab' && Settings.enableGitlabSync) {
    const credentials = (await import('../../../gitlab-sync/app/src/GitLabCredentialsManager.mjs')).default.promises
    const { manager } = await import('../../../gitlab-sync/app/src/GitLabSyncProvider.mjs')
    return { getCredentials: credentials.getCredentials, deleteCredentials: manager.promises.unlinkAccount }
  }
  if (provider === 'gitea' && Settings.enableGiteaSync) {
    const credentials = (await import('../../../gitea-sync/app/src/GiteaCredentialsManager.mjs')).default.createGiteaCredentialsManager({}).promises
    const { manager } = await import('../../../gitea-sync/app/src/GiteaSyncProvider.mjs')
    return { getCredentials: credentials.getCredentials, deleteCredentials: manager.promises.unlinkAccount }
  }
  if (provider === 'nextcloud' && Settings.enableNextcloudSync) {
    const { NextcloudCredentials } = await import('../../../nextcloud-sync/app/src/models/NextcloudSyncModels.mjs')
    const account = (await import('../../../nextcloud-sync/app/src/NextcloudAccount.mjs')).default
    return { getCredentials: userId => NextcloudCredentials.findOne({ user_id: userId }), deleteCredentials: account.unlink }
  }
  if (provider === 'dropbox' && Settings.enableDropboxSync) {
    return (await import('../../../dropbox-sync/app/src/DropboxCredentialsManager.mjs')).default
  }
  if (['zotero', 'mendeley'].includes(provider) && Settings.enableReferences) {
    const { isProviderConfigured } = await import('../../../references/app/src/ReferencesAccess.mjs')
    if (!isProviderConfigured(provider)) return
    // Linked status comes from getReferenceLinks; only unlink uses this
    const { unlinkAccount } = await import('../../../references/app/src/ProvidersController.mjs')
    return { deleteCredentials: userId => unlinkAccount(userId, provider) }
  }
}

export const AdminUserIntegrationsController = {
  async getIntegrations(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      const user = await getUserById(userId)
      if (!user) {
        return res.status(404).json({ error: 'user_not_found' })
      }

      const tokens = await PersonalAccessTokenManager.promises.listTokens(userId)
      const linked = { googleDrive: await getGoogleDriveStatus(userId) }
      // Only reported when the GitHub sync module is enabled
      if (Settings.enableGithubSync) {
        linked.github = await isGitHubLinked(userId)
      }

      for (const provider of ['gitlab', 'gitea', 'dropbox', 'nextcloud']) {
        const credentials = await providerCredentials(provider)
        if (credentials) linked[provider] = Boolean(await credentials.getCredentials(userId))
      }
      Object.assign(linked, await getReferenceLinks(userId))

      return res.json({
        gitTokens: tokens.map(token => ({
          id: token._id.toString(),
          prefix: token.tokenPrefix,
          createdAt: token.createdAt,
          expiresAt: token.expiresAt,
          lastUsedAt: token.lastUsedAt,
        })),
        linked,
      })
    } catch (err) {
      logger.error(
        { err, userId: req.params.userId },
        'Failed to fetch user integrations'
      )
      return res.status(500).json({ error: 'failed_to_fetch_integrations' })
    }
  },

  async unlinkGoogleDrive(req, res) {
    try {
      const { userId } = req.params
      if (!ObjectId.isValid(userId)) {
        return res.status(400).json({ error: 'invalid_user_id' })
      }
      if (!Settings.enableGoogleDriveSync) {
        return res.status(404).json({ error: 'google_drive_disabled' })
      }
      const user = await getUserById(userId)
      if (!user) {
        return res.status(404).json({ error: 'user_not_found' })
      }

      const { default: GoogleDriveOAuthManager } = await import(
        '../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs'
      )
      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      await GoogleDriveOAuthManager.unlinkAccount(userId)
      await UserAuditLogHandler.promises.addEntry(
        new ObjectId(userId),
        'admin-unlink-google-drive',
        callerUserId,
        req.ip || '0.0.0.0',
        {}
      )

      return res.json({ success: true })
    } catch (err) {
      logger.error(
        { err, userId: req.params.userId },
        'Failed to unlink Google Drive'
      )
      return res.status(500).json({ error: 'failed_to_unlink_google_drive' })
    }
  },

  async unlinkProvider(req, res) {
    try {
      const { userId, provider } = req.params
      if (!ObjectId.isValid(userId)) return res.status(400).json({ error: 'invalid_user_id' })
      const credentials = await providerCredentials(provider)
      if (!credentials) return res.status(404).json({ error: 'integration_disabled' })
      if (!(await getUserById(userId))) return res.status(404).json({ error: 'user_not_found' })
      await credentials.deleteCredentials(userId)
      await UserAuditLogHandler.promises.addEntry(
        new ObjectId(userId), 'admin-unlink-integration',
        SessionManager.getLoggedInUserId(req.session), req.ip || '0.0.0.0', { provider }
      )
      return res.json({ success: true })
    } catch (err) {
      logger.error({ err, userId: req.params.userId }, 'Failed to unlink integration')
      return res.status(500).json({ error: 'failed_to_unlink_integration' })
    }
  },

  async batchTransferProjects(req, res) {
    try {
      const { userIds, toUserId } = req.body || {}
      if (!Array.isArray(userIds) || userIds.length === 0) {
        return res.status(400).json({ error: 'invalid_user_ids' })
      }
      if (userIds.length > MAX_BATCH_SIZE) {
        return res.status(400).json({ error: 'too_many_users' })
      }
      if (typeof toUserId !== 'string' || !ObjectId.isValid(toUserId)) {
        return res.status(400).json({ error: 'invalid_id' })
      }

      const target = await getUserById(toUserId)
      if (!target) {
        return res.status(404).json({ error: 'user_not_found' })
      }
      if (target.holdingAccount || target.suspended) {
        return res.status(400).json({ error: 'invalid_target_user' })
      }
      // Same trim as the loop below, or " <id>" would pass as another user
      if (userIds.some(id => String(id).trim() === toUserId)) {
        return res.status(400).json({ error: 'cannot_transfer_to_self' })
      }

      const callerUserId = SessionManager.getLoggedInUserId(req.session)
      const ipAddress = req.ip || '0.0.0.0'
      const handler =
        OwnershipTransferHandler.promises || OwnershipTransferHandler
      let transferredCount = 0
      const failed = []

      for (const rawId of userIds) {
        const userId = typeof rawId === 'string' ? rawId.trim() : ''
        if (!ObjectId.isValid(userId)) {
          failed.push({ userId: rawId, reason: 'invalid_user_id' })
          continue
        }
        if (callerUserId && String(callerUserId) === userId) {
          failed.push({ userId, reason: 'cannot_change_own_account' })
          continue
        }

        try {
          const source = await getUserById(userId)
          if (!source) {
            failed.push({ userId, reason: 'user_not_found' })
            continue
          }

          const result = await handler.transferAllProjectsToUser({
            fromUserId: userId,
            toUserId,
            ipAddress,
          })
          const projectCount = result?.projectCount ?? 0
          transferredCount += projectCount

          await UserAuditLogHandler.promises.addEntry(
            new ObjectId(userId),
            'admin-transfer-projects',
            callerUserId,
            ipAddress,
            { toUserId, transferredCount: projectCount }
          )
        } catch (err) {
          logger.error({ err, userId }, 'Failed to transfer projects in batch')
          failed.push({ userId, reason: err.message || 'failed_to_transfer' })
        }
      }

      return res.json({ success: true, transferredCount, failed })
    } catch (err) {
      logger.error({ err, body: req.body }, 'Failed to process batch transfer')
      return res.status(500).json({ error: 'failed_to_batch_transfer' })
    }
  },
}

export default AdminUserIntegrationsController
