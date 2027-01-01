import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { getAdminOverride } from '../../../admin-user-management/app/src/AdminUserFeatures.mjs'
import { GitlabSyncUserCredentials } from './models/GitlabSyncModels.mjs'
import { refreshTokens, revokeToken } from './GitLabOAuth.mjs'
import { createTokenRefresher } from '../../../git-sync/app/src/TokenRefresh.mjs'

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

const refresher = createTokenRefresher({
  label: 'GitLab',
  codePrefix: 'gitlab',
  Model: GitlabSyncUserCredentials,
  tokenField: 'encryptedTokens',
  encrypt: _encrypt,
  decrypt: _decrypt,
  refreshTokens,
  markReconnectRequired,
})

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
  if (doc.serverUrl || refresher.isFresh(doc)) {
    return (await _decrypt(doc.encryptedTokens)).accessToken
  }
  return refresher.refresh(userId)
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
