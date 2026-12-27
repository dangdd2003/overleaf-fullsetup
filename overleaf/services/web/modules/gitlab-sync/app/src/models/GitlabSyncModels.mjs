import mongoose from '../../../../../app/src/infrastructure/Mongoose.mjs'

const { Schema } = mongoose
const { ObjectId } = Schema

export const GitlabSyncUserCredentialsSchema = new Schema(
  {
    user_id: { type: ObjectId, ref: 'User', required: true, unique: true },
    gitlabUserId: { type: Number, required: true },
    gitlabUsername: { type: String, required: true },
    email: { type: String, required: true },
    // The user's own server. Not set for an account linked by the GitLab.com sign-in
    serverUrl: { type: String },
    // { accessToken, refreshToken } encrypted together; an own server has no refresh token
    encryptedTokens: { type: String, required: true },
    accessTokenExpiresAt: { type: Date },
    scope: { type: [String], default: [] },
    // Single-flight lease for refreshing across processes
    refreshLeaseExpiresAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
    lastUsedAt: { type: Date },
    reconnectRequired: { type: Boolean, default: false },
  },
  { collection: 'gitlabSyncUserCredentials', minimize: false }
)

export const GitlabSyncProjectStatesSchema = new Schema(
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
      token: { type: String },
      lockedAt: { type: Date },
      expiresAt: { type: Date },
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
      mergeRequestUrl: { type: String },
    },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date },
  },
  { collection: 'gitlabSyncProjectStates', minimize: false }
)

export const GitlabSyncUserCredentials = mongoose.model(
  'GitlabSyncUserCredentials',
  GitlabSyncUserCredentialsSchema
)

export const GitlabSyncProjectStates = mongoose.model(
  'GitlabSyncProjectStates',
  GitlabSyncProjectStatesSchema
)
