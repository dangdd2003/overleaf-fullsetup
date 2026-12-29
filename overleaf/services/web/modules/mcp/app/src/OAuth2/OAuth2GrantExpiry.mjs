import logger from '@overleaf/logger'
import { db, waitForDb } from '../../../../../app/src/infrastructure/mongodb.mjs'

// The refresh_token grant finds the grant by its refreshToken on every refresh.
// Same options as the upstream oauth_refresh_tokens_index migration: any
// difference conflicts with the index it already built and fails at every boot.
const REFRESH_TOKEN_INDEX = {
  key: { refreshToken: 1 },
  name: 'refreshToken_1',
  unique: true,
  partialFilterExpression: { refreshToken: { $exists: true } },
}

// MCP grants live until 90 days past their last refresh (refreshTokenExpiresAt).
// Only MCP grants carry that field, so this touches no other OAuth record.
const IDLE_EXPIRY_INDEX = {
  key: { refreshTokenExpiresAt: 1 },
  name: 'refreshTokenExpiresAt_1',
  partialFilterExpression: { refreshTokenExpiresAt: { $exists: true } },
  expireAfterSeconds: 0,
}

// Finds the grant that superseded a refresh token, to detect its reuse.
const SUPERSEDED_HASH_INDEX = {
  key: { 'supersededRefreshTokens.hash': 1 },
  name: 'supersededRefreshTokens.hash_1',
  partialFilterExpression: {
    'supersededRefreshTokens.hash': { $exists: true },
  },
}

// Upstream declares no indexes on oauthAccessTokens, so the MCP module owns these.
export const GRANT_INDEXES = [
  REFRESH_TOKEN_INDEX,
  IDLE_EXPIRY_INDEX,
  SUPERSEDED_HASH_INDEX,
]

// Mongoose autoIndex is off in production, so the module builds these too.
export const APPLICATION_INDEXES = [
  {
    key: { id: 1 },
    name: 'id_1',
    unique: true,
    sparse: true,
  },
  {
    key: { name: 1 },
    name: 'name_1',
    sparse: true,
  },
]

export const AUTHORIZATION_CODE_INDEXES = [
  {
    key: { authorizationCode: 1 },
    name: 'authorizationCode_1',
    unique: true,
  },
  // Same options as the upstream oauth_tokens_ttl migration: any difference
  // conflicts with the index it already built and fails at every boot.
  {
    key: { expiresAt: 1 },
    name: 'expiresAt_1',
    partialFilterExpression: { expiresAt: { $exists: true } },
    expireAfterSeconds: 0,
  },
]

const COLLECTION_INDEXES = [
  ['oauthAccessTokens', GRANT_INDEXES],
  ['oauthApplications', APPLICATION_INDEXES],
  ['oauthAuthorizationCodes', AUTHORIZATION_CODE_INDEXES],
]

/**
 * Creates the OAuth2 indexes. Each is a no-op once it exists. Only the enabled
 * module calls this.
 */
export async function ensureGrantExpiry() {
  await waitForDb()
  for (const [collectionName, indexes] of COLLECTION_INDEXES) {
    for (const { key, ...options } of indexes) {
      try {
        await db[collectionName].createIndex(key, options)
      } catch (err) {
        logger.error(
          { err, collection: collectionName, index: options.name },
          '[MCP] OAuth2 index not created'
        )
      }
    }
  }
  // Runs at each startup. Grants written before accessTokenExpiresAt was
  // dropped would be deleted by upstream's TTL on that field, refresh token
  // included, so clear the stale field. Idempotent.
  await db.oauthAccessTokens.updateMany(
    {
      refreshTokenExpiresAt: { $exists: true },
      accessTokenExpiresAt: { $exists: true },
    },
    { $unset: { accessTokenExpiresAt: '' } }
  )
}
