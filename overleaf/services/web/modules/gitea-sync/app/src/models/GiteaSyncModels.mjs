import mongoose from '../../../../../app/src/infrastructure/Mongoose.mjs'

const { Schema } = mongoose
const { ObjectId } = Schema

export const GiteaSyncUserCredentialsSchema = new Schema(
  {
    user_id: { type: ObjectId, ref: 'User', required: true, unique: true },
    giteaUserId: { type: Number, required: true },
    giteaUsername: { type: String, required: true },
    email: { type: String },
    // Server address the token belongs to; changing it needs a new token
    serverUrl: { type: String, required: true },
    encryptedAccessToken: { type: String, required: true },
    createdAt: { type: Date, default: Date.now },
    lastUsedAt: { type: Date },
    reconnectRequired: { type: Boolean, default: false },
  },
  { collection: 'giteaSyncUserCredentials', minimize: false }
)

export const GiteaSyncProjectStatesSchema = new Schema(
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
  { collection: 'giteaSyncProjectStates', minimize: false }
)

export const GiteaSyncUserCredentials = mongoose.model(
  'GiteaSyncUserCredentials',
  GiteaSyncUserCredentialsSchema
)

export const GiteaSyncProjectStates = mongoose.model(
  'GiteaSyncProjectStates',
  GiteaSyncProjectStatesSchema
)
