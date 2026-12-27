import crypto from 'node:crypto'
import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { getAdminOverride } from '../../../admin-user-management/app/src/AdminUserFeatures.mjs'
import { GithubSyncUserCredentials } from './models/GithubSyncModels.mjs'

// Refresh this long before the access token expires, so a sync that starts
// near the deadline does not fail halfway through.
export const REFRESH_AHEAD_MS = 5 * 60 * 1000
// Single-flight lease for a refresh. Long enough for one token request.
export const REFRESH_LEASE_MS = 30 * 1000
const REFRESH_TIMEOUT_MS = 20 * 1000
const REFRESH_WAIT_ATTEMPTS = 10
const REFRESH_WAIT_MS = 300
// OAuth error codes that mean the grant itself is gone: the user must link again.
const DEAD_GRANT_ERRORS = new Set([
  'bad_refresh_token',
  'bad_verification_code',
  'invalid_grant',
])

// Same defensive pattern as CollaboratorsInviteHelper.mjs:32-42 —
// a missing token encryption secret must not crash boot.
let accessTokenEncryptor
if (Settings.enableGithubSync) {
  try {
    accessTokenEncryptor = new AccessTokenEncryptor(
      Settings.githubSyncEncryptorOptions
    )
  } catch (error) {
    logger.error(
      { err: error },
      'Failed to initialise GitHub sync token encryption. The GitHub token encryption secret is missing.'
    )
  }
}

function _requireEncryptor() {
  if (!accessTokenEncryptor) {
    throw new Error(
      'GitHub token encryption not configured; the GitHub token encryption secret is missing'
    )
  }
}

async function encryptAccessToken(payload) {
  _requireEncryptor()
  return accessTokenEncryptor.promises.encryptJson(payload)
}

async function decryptAccessToken(encrypted) {
  _requireEncryptor()
  return accessTokenEncryptor.promises.decryptToJson(encrypted)
}

function _reconnectError() {
  const err = new Error('GitHub account must be linked again')
  err.code = 'reconnect_required'
  err.status = 401
  return err
}

function _busyError() {
  const err = new Error('a GitHub token refresh is already in progress')
  err.code = 'busy'
  err.status = 409
  return err
}

async function hasAccess(userId) {
  if (!userId || !Settings.enableGithubSync) return false
  return (await getAdminOverride(userId)).githubSync !== false
}

async function requireAccess(userId) {
  if (!(await hasAccess(userId))) {
    const error = new Error('GitHub sync is disabled by an administrator')
    error.code = 'disabled_by_admin'
    error.status = 403
    throw error
  }
}

async function storeCredentials(
  userId,
  {
    githubUserId,
    githubUsername,
    email,
    accessToken,
    refreshToken,
    accessTokenExpiresAt,
    refreshTokenExpiresAt,
    scope,
  }
) {
  await requireAccess(userId)
  const encryptedAccessToken = await encryptAccessToken({ accessToken })
  const encryptedRefreshToken = refreshToken
    ? await encryptAccessToken({ refreshToken })
    : null
  const previous = await getCredentials(userId)
  const saved = await GithubSyncUserCredentials.findOneAndUpdate(
    { user_id: userId },
    {
      $set: {
        user_id: userId,
        githubUserId,
        githubUsername,
        email,
        encryptedAccessToken,
        encryptedRefreshToken,
        accessTokenExpiresAt: accessTokenExpiresAt || null,
        refreshTokenExpiresAt: refreshTokenExpiresAt || null,
        reconnectRequired: false,
        scope,
        lastUsedAt: new Date(),
      },
    },
    { upsert: true, new: true }
  )
  await _revokeToken(previous, accessToken)
  return saved
}

async function getCredentials(userId) {
  return GithubSyncUserCredentials.findOne({ user_id: userId })
}

function _needsRefresh(doc, now = Date.now()) {
  // Tokens without an expiry (classic OAuth apps) never need a refresh
  if (!doc.accessTokenExpiresAt) return false
  return new Date(doc.accessTokenExpiresAt).getTime() - now < REFRESH_AHEAD_MS
}

async function _tokenRequest(refreshToken) {
  const gitBase = (Settings.githubSync.gitBase || 'https://github.com').replace(/\/+$/, '')
  const body = new URLSearchParams({
    client_id: Settings.githubSync.clientId,
    client_secret: Settings.githubSync.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  })
  let res
  try {
    res = await fetch(`${gitBase}/login/oauth/access_token`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'overleaf-github-sync',
      },
      body,
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    })
  } catch (err) {
    // A network failure says nothing about the grant: the caller keeps the
    // credentials and reports a transient error.
    throw _transientError(err)
  }
  let json = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  if (json?.error && DEAD_GRANT_ERRORS.has(json.error)) {
    return { dead: true }
  }
  if (json?.error === 'incorrect_client_credentials') {
    // Says nothing about the user's grant, so the account stays linked
    logger.error(
      { status: res.status, oauthError: json.error },
      '[GitHubSync] token endpoint rejected the client credentials; check GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET'
    )
    const err = new Error('GitHub sync client credentials are misconfigured')
    err.code = 'github_config_error'
    err.status = 500
    throw err
  }
  if (!res.ok || !json?.access_token) {
    throw _transientError(new Error(`GitHub token refresh responded ${res.status}`))
  }
  return { dead: false, body: json }
}

function _transientError(cause) {
  const err = new Error('GitHub token refresh failed; try again shortly')
  err.code = 'token_refresh_failed'
  err.status = 503
  err.cause = cause?.message
  return err
}

async function _markReconnectRequired(userId) {
  await GithubSyncUserCredentials.updateOne(
    { user_id: userId },
    { $set: { reconnectRequired: true, refreshLease: null } }
  )
}

async function _acquireRefreshLease(userId) {
  const token = crypto.randomUUID()
  const now = new Date()
  const doc = await GithubSyncUserCredentials.findOneAndUpdate(
    {
      user_id: userId,
      $or: [
        { refreshLease: { $exists: false } },
        { refreshLease: null },
        { 'refreshLease.expiresAt': { $lt: now } },
      ],
    },
    {
      $set: {
        refreshLease: { token, expiresAt: new Date(now.getTime() + REFRESH_LEASE_MS) },
      },
    },
    { new: true }
  )
  return doc ? token : null
}

async function _releaseRefreshLease(userId, leaseToken) {
  await GithubSyncUserCredentials.updateOne(
    { user_id: userId, 'refreshLease.token': leaseToken },
    { $set: { refreshLease: null } }
  )
}

/**
 * Refreshes the access token once, across processes. Refresh tokens are single
 * use: the rotated one is saved before the lease is released, so a second
 * caller that waits on the lease reads the new pair and never spends the old one.
 */
async function _refresh(userId) {
  const leaseToken = await _acquireRefreshLease(userId)
  if (!leaseToken) {
    // Another process is refreshing: wait for its result rather than spend the
    // same refresh token twice.
    for (let attempt = 0; attempt < REFRESH_WAIT_ATTEMPTS; attempt++) {
      await new Promise(resolve => setTimeout(resolve, REFRESH_WAIT_MS))
      const doc = await getCredentials(userId)
      if (doc?.reconnectRequired) throw _reconnectError()
      if (doc && !_needsRefresh(doc)) return doc
    }
    throw _busyError()
  }
  try {
    const doc = await getCredentials(userId)
    if (!doc) throw new Error('GitHub account not linked')
    if (!_needsRefresh(doc)) return doc
    if (doc.refreshTokenExpiresAt && new Date(doc.refreshTokenExpiresAt) < new Date()) {
      await _markReconnectRequired(userId)
      throw _reconnectError()
    }
    if (!doc.encryptedRefreshToken) {
      await _markReconnectRequired(userId)
      throw _reconnectError()
    }
    const { refreshToken } = await decryptAccessToken(doc.encryptedRefreshToken)
    const result = await _tokenRequest(refreshToken)
    if (result.dead) {
      await _markReconnectRequired(userId)
      throw _reconnectError()
    }
    const { body } = result
    const now = Date.now()
    const update = {
      encryptedAccessToken: await encryptAccessToken({ accessToken: body.access_token }),
      accessTokenExpiresAt: body.expires_in
        ? new Date(now + Number(body.expires_in) * 1000)
        : null,
      lastUsedAt: new Date(now),
    }
    // GitHub rotates the refresh token on every use; always store the new one
    if (body.refresh_token) {
      update.encryptedRefreshToken = await encryptAccessToken({
        refreshToken: body.refresh_token,
      })
      update.refreshTokenExpiresAt = body.refresh_token_expires_in
        ? new Date(now + Number(body.refresh_token_expires_in) * 1000)
        : null
    }
    return await GithubSyncUserCredentials.findOneAndUpdate(
      { user_id: userId },
      { $set: update },
      { new: true }
    )
  } finally {
    await _releaseRefreshLease(userId, leaseToken).catch(err =>
      logger.warn({ err }, 'failed to release GitHub token refresh lease')
    )
  }
}

async function getAccessToken(userId, existingCredentials) {
  await requireAccess(userId)
  let doc = existingCredentials || (await getCredentials(userId))
  // Unlinking removes the credentials only; the project links wait for a relink
  if (!doc || !doc.encryptedAccessToken) throw _reconnectError()
  if (doc.reconnectRequired) throw _reconnectError()
  if (_needsRefresh(doc)) {
    doc = await _refresh(userId)
  }
  const { accessToken } = await decryptAccessToken(doc.encryptedAccessToken)
  return accessToken
}

// Cancels a token that is no longer stored. Best effort: a failure at GitHub
// must not keep the user from unlinking or linking again.
async function _revokeToken(doc, replacedBy) {
  if (!doc?.encryptedAccessToken) return
  try {
    let { accessToken } = await decryptAccessToken(doc.encryptedAccessToken)
    if (accessToken === replacedBy) return
    if (_needsRefresh(doc) && doc.encryptedRefreshToken) {
      // GitHub finds a grant by a valid access token only
      const { refreshToken } = await decryptAccessToken(doc.encryptedRefreshToken)
      const { dead, body } = await _tokenRequest(refreshToken)
      if (dead) return
      accessToken = body.access_token
    }
    const { apiBase, clientId, clientSecret } = Settings.githubSync
    const res = await fetch(`${apiBase}/applications/${clientId}/token`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/json',
        'User-Agent': 'overleaf-github-sync',
      },
      body: JSON.stringify({ access_token: accessToken }),
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    })
    // GitHub answers 404 for a token that is already invalid
    if (!res.ok && res.status !== 404) throw new Error(`GitHub responded ${res.status}`)
  } catch (err) {
    logger.warn({ err, userId: doc.user_id }, 'failed to revoke GitHub token')
  }
}

async function deleteCredentials(userId) {
  const doc = await getCredentials(userId)
  await GithubSyncUserCredentials.deleteOne({ user_id: userId })
  await _revokeToken(doc)
}

async function touch(userId) {
  await GithubSyncUserCredentials.updateOne(
    { user_id: userId },
    { $set: { lastUsedAt: new Date() } }
  )
}

const GitHubCredentialsManager = {
  REFRESH_AHEAD_MS,
  promises: {
    hasAccess,
    requireAccess,
    encryptAccessToken,
    decryptAccessToken,
    storeCredentials,
    getCredentials,
    getAccessToken,
    markReconnectRequired: _markReconnectRequired,
    deleteCredentials,
    touch,
  },
}

export default GitHubCredentialsManager
