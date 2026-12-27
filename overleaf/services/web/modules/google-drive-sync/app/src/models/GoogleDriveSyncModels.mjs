import mongoose from '../../../../../app/src/infrastructure/Mongoose.mjs'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'

const { Schema } = mongoose
const { ObjectId } = Schema

export const GoogleDriveUserCredentialsSchema = new Schema(
  {
    user_id: { type: ObjectId, ref: 'User', required: true, unique: true },
    googleEmail: { type: String },
    googleUserId: { type: String },
    encryptedAccessToken: { type: String },
    encryptedRefreshToken: { type: String },
    tokenExpiry: { type: Date },
    // The Overleaf folder id, cached so runs do not look it up
    rootFolderId: { type: String },
    reconnectRequired: { type: Boolean, default: false },
    watchChannelId: { type: String },
    watchResourceId: { type: String },
    watchChannelToken: { type: String },
    watchExpiresAt: { type: Date },
    linkedAt: { type: Date, default: Date.now },
    updatedAt: { type: Date },
  },
  { collection: 'googleDriveUserCredentials', minimize: false }
)

// Mongoose autoIndex is off in this app, so the indexes are created explicitly.
// The webhook resolves the user from the channel id Google sends.
export async function ensureIndexes() {
  await db.googleDriveUserCredentials.createIndex(
    { user_id: 1 },
    { name: 'user_id_1', unique: true }
  )
  await db.googleDriveUserCredentials.createIndex(
    { watchChannelId: 1 },
    { name: 'watchChannelId_1' }
  )
}
