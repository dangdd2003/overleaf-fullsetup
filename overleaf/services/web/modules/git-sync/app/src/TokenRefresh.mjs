// Refresh when the access token has less than this left
const REFRESH_EARLY_MS = 5 * 60 * 1000
// Lease length for a refresh in progress; a crashed holder frees it after this
const REFRESH_LEASE_MS = 30 * 1000
const LEASE_WAIT_MS = 500
const LEASE_WAIT_TRIES = 20

function _error(code, status, message) {
  const err = new Error(message)
  err.code = code
  err.status = status
  return err
}

/**
 * Refreshes expiring OAuth token pairs. Model is the provider's credentials
 * model; tokenField holds { accessToken, refreshToken } encrypted together. An
 * account with a serverUrl has an access token made by the user, which is never
 * refreshed.
 */
export function createTokenRefresher({
  label,
  codePrefix,
  Model,
  tokenField,
  encrypt,
  decrypt,
  refreshTokens,
  markReconnectRequired,
}) {
  function isFresh(doc) {
    return Boolean(
      doc.accessTokenExpiresAt &&
        doc.accessTokenExpiresAt.getTime() - Date.now() > REFRESH_EARLY_MS
    )
  }

  async function _tryAcquireLease(userId) {
    const now = new Date()
    const lease = new Date(now.getTime() + REFRESH_LEASE_MS)
    const res = await Model.updateOne(
      {
        user_id: userId,
        $or: [
          { refreshLeaseExpiresAt: null },
          { refreshLeaseExpiresAt: { $exists: false } },
          { refreshLeaseExpiresAt: { $lt: now } },
        ],
      },
      { $set: { refreshLeaseExpiresAt: lease } }
    )
    return res.modifiedCount === 1 ? lease : null
  }

  async function _releaseLease(userId, lease) {
    await Model.updateOne(
      { user_id: userId, refreshLeaseExpiresAt: lease },
      { $set: { refreshLeaseExpiresAt: null } }
    )
  }

  async function _refresh(userId, lease) {
    const doc = await Model.findOne({ user_id: userId })
    if (!doc) throw _error('reconnect_required', 401, `${label} account not linked`)
    // Linked to the user's own server meanwhile: its token must not reach the cloud
    if (doc.serverUrl) throw _error('busy', 409, `the ${label} account was linked again`)
    const stored = await decrypt(doc[tokenField])
    if (isFresh(doc)) return stored.accessToken
    let next
    try {
      next = await refreshTokens(stored.refreshToken)
    } catch (err) {
      if (err.configError) {
        throw _error(`${codePrefix}_config_error`, 500, `${label} sync client credentials are misconfigured`)
      }
      if (err.dead) {
        await markReconnectRequired(userId)
        throw _error('reconnect_required', 401, `${label} authorization expired`)
      }
      throw _error(`${codePrefix}_unavailable`, 502, `${label} token refresh failed`)
    }
    // Rotated refresh token is saved before the access token is used
    const encrypted = await encrypt({
      accessToken: next.accessToken,
      refreshToken: next.refreshToken,
    })
    const saved = await Model.updateOne(
      { user_id: userId, refreshLeaseExpiresAt: lease },
      {
        $set: {
          [tokenField]: encrypted,
          accessTokenExpiresAt: new Date(Date.now() + next.expiresIn * 1000),
        },
      }
    )
    if (!saved.modifiedCount) throw _error('busy', 409, `${label} refresh lease lost`)
    return next.accessToken
  }

  // Refreshes the token pair once across processes: the lease serialises
  // holders, and a waiter re-reads the stored pair instead of refreshing again
  // with a refresh token that the provider has already rotated.
  async function refresh(userId) {
    for (let attempt = 0; attempt < LEASE_WAIT_TRIES; attempt++) {
      const lease = await _tryAcquireLease(userId)
      if (lease) {
        try {
          return await _refresh(userId, lease)
        } finally {
          await _releaseLease(userId, lease)
        }
      }
      await new Promise(resolve => setTimeout(resolve, LEASE_WAIT_MS))
      const doc = await Model.findOne({ user_id: userId })
      if (doc && isFresh(doc)) {
        return (await decrypt(doc[tokenField])).accessToken
      }
    }
    throw _error('busy', 409, `${label} token refresh is in progress, try again`)
  }

  return { isFresh, refresh }
}
