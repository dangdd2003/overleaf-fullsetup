import mongoose from '../../../../../app/src/infrastructure/Mongoose.mjs'

const { Schema } = mongoose
const { ObjectId } = Schema

export const DropboxSyncUserCredentialsSchema = new Schema(
  {
    user_id: { type: ObjectId, ref: 'User', required: true, unique: true },
    dropboxAccountId: { type: String },
    dropboxEmail: { type: String },
    dropboxDisplayName: { type: String },
    encryptedAccessToken: { type: String },
    encryptedRefreshToken: { type: String },
    accessTokenExpiresAt: { type: Date },
    scope: { type: String },
    reconnectRequired: { type: Boolean, default: false },
    linkedAt: { type: Date, default: Date.now },
    lastUsedAt: { type: Date },
    // Last webhook for this account; a recent one lets account checks run less often
    lastWebhookAt: { type: Date },
    updatedAt: { type: Date },
  },
  { collection: 'dropboxSyncUserCredentials', minimize: false }
)

// Keyed by Dropbox account id so a webhook can find every linked user
DropboxSyncUserCredentialsSchema.index({ dropboxAccountId: 1 }, { sparse: true })

export const DropboxSyncUserCredentials = mongoose.model(
  'DropboxSyncUserCredentials',
  DropboxSyncUserCredentialsSchema
)
// Mongoose autoIndex is off in this app, so indexes are created explicitly
export async function ensureIndexes() {
  await DropboxSyncUserCredentials.createIndexes()
}
