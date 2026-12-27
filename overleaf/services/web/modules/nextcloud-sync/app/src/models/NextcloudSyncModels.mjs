import mongoose from '../../../../../app/src/infrastructure/Mongoose.mjs'

const { Schema } = mongoose

export const NextcloudCredentialsSchema = new Schema(
  {
    user_id: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    serverUrl: { type: String, required: true },
    loginName: { type: String, required: true },
    remoteUserId: { type: String },
    encryptedAppPassword: { type: String, required: true },
    reconnectRequired: { type: Boolean, default: false },
    linkedAt: { type: Date, default: Date.now },
    updatedAt: { type: Date },
  },
  { collection: 'nextcloudCredentials', minimize: false }
)

export const NextcloudCredentials = mongoose.model(
  'NextcloudCredentials',
  NextcloudCredentialsSchema
)

export async function ensureIndexes() {
  await NextcloudCredentials.createIndexes()
}
