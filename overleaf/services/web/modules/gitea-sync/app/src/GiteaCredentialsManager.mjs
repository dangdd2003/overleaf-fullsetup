import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import Settings from '@overleaf/settings'
import { getAdminOverride } from '../../../admin-user-management/app/src/AdminUserFeatures.mjs'
import { GiteaSyncUserCredentials } from './models/GiteaSyncModels.mjs'
import { GITEA_COM, normalizeServerUrl } from './GiteaServerUrl.mjs'
import { refreshTokens } from './GiteaOAuth.mjs'
import { createTokenRefresher } from '../../../git-sync/app/src/TokenRefresh.mjs'

let accessTokenEncryptor
function _requireEncryptor() {
  if (!Settings.giteaSyncEncryptorOptions) {
    throw _error('gitea_not_configured', 503, 'Gitea token encryption secret is not configured')
  }
  accessTokenEncryptor ??= new AccessTokenEncryptor(Settings.giteaSyncEncryptorOptions)
}

function _error(code, status, message) {
  const err = new Error(message)
  err.code = code
  err.status = status
  return err
}

async function hasAccess(userId) {
  if (!userId || !Settings.enableGiteaSync) return false
  return (await getAdminOverride(userId)).giteaSync !== false
}

async function requireAccess(userId) {
  if (!(await hasAccess(userId))) {
    throw _error('disabled_by_admin', 403, 'Gitea sync is disabled by an administrator')
  }
}

// Validates the token with GET /user before storing anything. getUser is
// injected (the API manager on the guarded client), so this file makes no
// network calls itself.
function createGiteaCredentialsManager({ getUser }) {
  async function link(userId, { serverUrl, accessToken }) {
    await requireAccess(userId)
    if (typeof accessToken !== 'string' || accessToken.length < 1 || accessToken.length > 256) {
      throw _error('invalidParameters', 400, 'invalid access token')
    }
    const normalized = normalizeServerUrl(serverUrl)
    if (normalized === GITEA_COM) {
      throw _error('cloud_server', 400, 'gitea.com is linked by its sign-in')
    }
    const user = await getUser(normalized, accessToken)
    return _save(userId, user, { serverUrl: normalized, tokens: { accessToken }, expiresAt: null })
  }

  // Links the gitea.com account that the sign-in returned tokens for
  async function linkCloud(userId, { accessToken, refreshToken, expiresIn }) {
    await requireAccess(userId)
    const user = await getUser(GITEA_COM, accessToken)
    return _save(userId, user, {
      serverUrl: null,
      tokens: { accessToken, refreshToken },
      expiresAt: new Date(Date.now() + expiresIn * 1000),
    })
  }

  async function _save(userId, user, { serverUrl, tokens, expiresAt }) {
    const encryptedAccessToken = await encrypt(tokens)
    return GiteaSyncUserCredentials.findOneAndUpdate(
      { user_id: userId },
      {
        $set: {
          user_id: userId,
          giteaUserId: user.id,
          giteaUsername: user.username,
          email: user.email || '',
          serverUrl,
          encryptedAccessToken,
          accessTokenExpiresAt: expiresAt,
          refreshLeaseExpiresAt: null,
          lastUsedAt: new Date(),
          reconnectRequired: false,
        },
      },
      { upsert: true, new: true }
    )
  }

  async function encrypt(payload) {
    _requireEncryptor()
    return accessTokenEncryptor.promises.encryptJson(payload)
  }

  async function decrypt(encrypted) {
    _requireEncryptor()
    return accessTokenEncryptor.promises.decryptToJson(encrypted)
  }

  const refresher = createTokenRefresher({
    label: 'Gitea',
    codePrefix: 'gitea',
    Model: GiteaSyncUserCredentials,
    tokenField: 'encryptedAccessToken',
    encrypt,
    decrypt,
    refreshTokens,
    markReconnectRequired,
  })

  async function getCredentials(userId) {
    return GiteaSyncUserCredentials.findOne({ user_id: userId })
  }

  // The token and the server it belongs to come from the same record, so a
  // token is never sent to another server.
  async function getAccessToken(userId, existingCredentials) {
    await requireAccess(userId)
    const doc = existingCredentials || await getCredentials(userId)
    if (!doc || !doc.encryptedAccessToken) {
      throw _error('reconnect_required', 401, 'Gitea account not linked')
    }
    // Gitea refused the token: retrying it would only fail again
    if (doc.reconnectRequired) {
      throw _error('reconnect_required', 401, 'Gitea account must be reconnected')
    }
    if (doc.serverUrl || refresher.isFresh(doc)) {
      return (await decrypt(doc.encryptedAccessToken)).accessToken
    }
    return refresher.refresh(userId)
  }

  async function markReconnectRequired(userId) {
    await GiteaSyncUserCredentials.updateOne({ user_id: userId }, { $set: { reconnectRequired: true } })
  }

  async function deleteCredentials(userId) {
    await GiteaSyncUserCredentials.deleteOne({ user_id: userId })
  }

  async function touch(userId) {
    await GiteaSyncUserCredentials.updateOne(
      { user_id: userId },
      { $set: { lastUsedAt: new Date() } }
    )
  }

  return {
    promises: {
      hasAccess,
      requireAccess,
      link,
      linkCloud,
      getCredentials,
      getAccessToken,
      deleteCredentials,
      markReconnectRequired,
      touch,
    },
  }
}

export default { createGiteaCredentialsManager }
