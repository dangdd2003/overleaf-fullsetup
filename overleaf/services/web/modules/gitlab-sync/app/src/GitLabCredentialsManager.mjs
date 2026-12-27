import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { getAdminOverride } from '../../../admin-user-management/app/src/AdminUserFeatures.mjs'
import { GitlabSyncUserCredentials } from './models/GitlabSyncModels.mjs'
import { refreshTokens, revokeToken } from './GitLabOAuth.mjs'

// Refresh when the access token has less than this left
export const REFRESH_EARLY_MS = 5 * 60 * 1000
// Lease length for a refresh in progress; a crashed holder frees it after this
export const REFRESH_LEASE_MS = 30 * 1000
const LEASE_WAIT_MS = 500
const LEASE_WAIT_TRIES = 20

let accessTokenEncryptor
function _requireEncryptor() {
  if (!Settings.gitlabSyncEncryptorOptions) {
    throw _error('gitlab_not_configured', 503, 'GitLab token encryption secret is not configured')
  }
  accessTokenEncryptor ??= new AccessTokenEncryptor(Settings.gitlabSyncEncryptorOptions)
}

function _error(code, status, message) {
  const err = new Error(message)
  err.code = code
  err.status = status
  return err
}

async function hasAccess(userId) {
  if (!userId || !Settings.enableGitlabSync) return false
  return (await getAdminOverride(userId)).gitlabSync !== false
}

async function requireAccess(userId) {
  if (!(await hasAccess(userId))) {
    throw _error('disabled_by_admin', 403, 'GitLab sync is disabled by an administrator')
  }
}

async function _encrypt(payload) {
  _requireEncryptor()
  return accessTokenEncryptor.promises.encryptJson(payload)
}

async function _decrypt(encrypted) {
  _requireEncryptor()
  return accessTokenEncryptor.promises.decryptToJson(encrypted)
}

// serverUrl is given only for a user's own server, whose access token is used
// as it is: it has no refresh token.
async function storeCredentials(
  userId,
  { gitlabUserId, gitlabUsername, email, serverUrl, accessToken, refreshToken, expiresIn, scope }
) {
  await requireAccess(userId)
  const encryptedTokens = await _encrypt({ accessToken, refreshToken })
  const previous = await getCredentials(userId)
  const saved = await GitlabSyncUserCredentials.findOneAndUpdate(
    { user_id: userId },
    {
      $set: {
        user_id: userId,
        gitlabUserId,
        gitlabUsername,
        email,
        serverUrl: serverUrl || null,
        encryptedTokens,
        accessTokenExpiresAt: serverUrl ? null : new Date(Date.now() + expiresIn * 1000),
        scope,
        refreshLeaseExpiresAt: null,
        reconnectRequired: false,
        lastUsedAt: new Date(),
      },
    },
    { upsert: true, new: true }
  )
  await _revokeTokens(previous, refreshToken)
  return saved
}

async function getCredentials(userId) {
  return GitlabSyncUserCredentials.findOne({ user_id: userId })
}

async function _tryAcquireLease(userId, now) {
  const res = await GitlabSyncUserCredentials.updateOne(
    {
      user_id: userId,
      $or: [
        { refreshLeaseExpiresAt: null },
        { refreshLeaseExpiresAt: { $exists: false } },
        { refreshLeaseExpiresAt: { $lt: now } },
      ],
    },
    { $set: { refreshLeaseExpiresAt: new Date(now.getTime() + REFRESH_LEASE_MS) } }
  )
  return res.modifiedCount === 1 ? new Date(now.getTime() + REFRESH_LEASE_MS) : null
}

async function _releaseLease(userId, lease) {
  await GitlabSyncUserCredentials.updateOne(
    { user_id: userId, refreshLeaseExpiresAt: lease },
    { $set: { refreshLeaseExpiresAt: null } }
  )
}

function _isFresh(doc, now) {
  return (
    doc.accessTokenExpiresAt &&
    doc.accessTokenExpiresAt.getTime() - now.getTime() > REFRESH_EARLY_MS
  )
}

// Refreshes the token pair once across processes: the lease serialises
// holders, and a waiter re-reads the stored pair instead of refreshing again
// with a refresh token that the provider has already rotated.
async function _refreshUnderLease(userId) {
  for (let attempt = 0; attempt < LEASE_WAIT_TRIES; attempt++) {
    const now = new Date()
    const lease = await _tryAcquireLease(userId, now)
    if (lease) {
      try {
        const doc = await getCredentials(userId)
        if (!doc) throw _error('reconnect_required', 401, 'GitLab account not linked')
        // Linked to the user's own server meanwhile: its token must not reach GitLab.com
        if (doc.serverUrl) throw _error('busy', 409, 'the GitLab account was linked again')
        if (_isFresh(doc, new Date())) {
          return (await _decrypt(doc.encryptedTokens)).accessToken
        }
        const { refreshToken } = await _decrypt(doc.encryptedTokens)
        let next
        try {
          next = await refreshTokens(refreshToken)
        } catch (err) {
          if (err.configError) {
            throw _error('gitlab_config_error', 500, 'GitLab sync client credentials are misconfigured')
          }
          if (err.dead) {
            await markReconnectRequired(userId)
            throw _error('reconnect_required', 401, 'GitLab authorization expired')
          }
          throw _error('gitlab_unavailable', 502, 'GitLab token refresh failed')
        }
        // Rotated refresh token is saved before the access token is used
        const encryptedTokens = await _encrypt({
          accessToken: next.accessToken,
          refreshToken: next.refreshToken || refreshToken,
        })
        const saved = await GitlabSyncUserCredentials.updateOne(
          { user_id: userId, refreshLeaseExpiresAt: lease },
          {
            $set: {
              encryptedTokens,
              accessTokenExpiresAt: new Date(Date.now() + next.expiresIn * 1000),
              scope: next.scope,
            },
          }
        )
        if (!saved.modifiedCount) throw _error('busy', 409, 'GitLab refresh lease lost')
        return next.accessToken
      } finally {
        await _releaseLease(userId, lease)
      }
    }
    await new Promise(resolve => setTimeout(resolve, LEASE_WAIT_MS))
    const doc = await getCredentials(userId)
    if (doc && _isFresh(doc, new Date())) {
      return (await _decrypt(doc.encryptedTokens)).accessToken
    }
  }
  throw _error('busy', 409, 'GitLab token refresh is in progress, try again')
}

async function getAccessToken(userId, existingCredentials) {
  await requireAccess(userId)
  const doc = existingCredentials || (await getCredentials(userId))
  if (!doc || !doc.encryptedTokens) {
    throw _error('reconnect_required', 401, 'GitLab account not linked')
  }
  // GitLab refused the token: retrying it would only fail again
  if (doc.reconnectRequired) {
    throw _error('reconnect_required', 401, 'GitLab account must be reconnected')
  }
  if (doc.serverUrl || _isFresh(doc, new Date())) {
    return (await _decrypt(doc.encryptedTokens)).accessToken
  }
  return _refreshUnderLease(userId)
}

async function markReconnectRequired(userId) {
  await GitlabSyncUserCredentials.updateOne({ user_id: userId }, { $set: { reconnectRequired: true } })
}

// Cancels tokens that are no longer stored. Best effort: a failure at GitLab
// must not keep the user from unlinking or linking again. The refresh token is
// sent because the access token may have expired. The token of a user's own
// server was made by the user, who deletes it there.
async function _revokeTokens(doc, replacedBy) {
  if (!doc?.encryptedTokens || doc.serverUrl) return
  try {
    const { refreshToken } = await _decrypt(doc.encryptedTokens)
    if (refreshToken !== replacedBy) await revokeToken(refreshToken)
  } catch (err) {
    logger.warn({ err, userId: doc.user_id }, 'failed to revoke GitLab tokens')
  }
}

async function deleteCredentials(userId) {
  const doc = await getCredentials(userId)
  await GitlabSyncUserCredentials.deleteOne({ user_id: userId })
  await _revokeTokens(doc)
}

async function touch(userId) {
  await GitlabSyncUserCredentials.updateOne(
    { user_id: userId },
    { $set: { lastUsedAt: new Date() } }
  )
}

const GitLabCredentialsManager = {
  promises: {
    hasAccess,
    requireAccess,
    storeCredentials,
    getCredentials,
    getAccessToken,
    deleteCredentials,
    markReconnectRequired,
    touch,
  },
}

export default GitLabCredentialsManager
