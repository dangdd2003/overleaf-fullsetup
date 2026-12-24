import mongoose from '../../../../../app/src/infrastructure/Mongoose.mjs'

const { Schema } = mongoose
const { ObjectId } = Schema

export const GithubSyncUserCredentialsSchema = new Schema(
  {
    user_id: { type: ObjectId, ref: 'User', required: true, unique: true },
    githubUserId: { type: Number, required: true },
    githubUsername: { type: String, required: true },
    email: { type: String, required: true },
    encryptedAccessToken: { type: String, required: true },
    // Absent for tokens that never expire (classic OAuth apps). Refresh tokens
    // are single use, so each refresh stores the rotated one.
    encryptedRefreshToken: { type: String },
    accessTokenExpiresAt: { type: Date },
    refreshTokenExpiresAt: { type: Date },
    // Set when the grant is dead (refresh rejected or the provider revoked the
    // token). Cleared by linking again.
    reconnectRequired: { type: Boolean, default: false },
    // Mongo lease that makes refreshes single-flight across processes
    refreshLease: {
      token: { type: String },
      expiresAt: { type: Date },
    },
    scope: { type: [String], default: [] },
    createdAt: { type: Date, default: Date.now },
    lastUsedAt: { type: Date },
  },
  { collection: 'githubSyncUserCredentials', minimize: false }
)

export const GithubSyncProjectStatesSchema = new Schema(
  {
    project_id: {
      type: ObjectId,
      ref: 'Project',
      required: true,
      unique: true,
    },
    user_id: { type: ObjectId, ref: 'User', required: true },
    repo: {
      owner: { type: String, required: true },
      name: { type: String, required: true },
    },
    repoDefaultBranch: { type: String, required: true },
    // Server the link was made against; a changed server needs a new link
    serverUrl: { type: String },
    lastSyncedCommitSha: { type: String },
    syncState: {
      type: String,
      enum: ['idle', 'syncing', 'conflict', 'error'],
      default: 'idle',
    },
    refusedPaths: { type: [String], default: [] },
    syncLock: {
      outgoingBefore: { type: Boolean },
      lockedAt: { type: Date },
      expiresAt: { type: Date },
      // Fences renewals and releases to the sync that took the lock
      token: { type: String },
    },
    outgoing: { type: Boolean, default: false },
    // Project content at the last sync: { readAt, docs: { docId: content hash } }
    localBase: { type: Object, select: false },
    status: {
      incomingCommits: { type: Number },
      checkedAt: { type: Date },
    },
    lastError: {
      code: { type: String },
      message: { type: String },
      at: { type: Date },
      retryAt: { type: Date },
      // For a conflict: the commit pushed to its branch, and origin at that time
      sha: { type: String },
      remoteSha: { type: String },
    },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date },
  },
  { collection: 'githubSyncProjectStates', minimize: false }
)

export const GithubSyncUserCredentials = mongoose.model(
  'GithubSyncUserCredentials',
  GithubSyncUserCredentialsSchema
)

export const GithubSyncProjectStates = mongoose.model(
  'GithubSyncProjectStates',
  GithubSyncProjectStatesSchema
)
