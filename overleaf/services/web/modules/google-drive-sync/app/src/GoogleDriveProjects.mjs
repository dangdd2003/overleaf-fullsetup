import Settings from '@overleaf/settings'
import { createCloudProjects } from '../../../file-sync/app/src/CloudProjects.mjs'
import { hasGoogleDriveAccess } from './GoogleDriveAccess.mjs'
import { createDriveClient } from './GoogleDriveClient.mjs'
import { createGoogleDriveAdapter } from './GoogleDriveAdapter.mjs'
import { createGoogleDriveAccount } from './GoogleDriveAccount.mjs'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { hasLinkedAccount, isLinkedIdentity } from './GoogleDriveIdentity.mjs'

const toObjectId = id =>
  typeof id === 'string' && ObjectId.isValid(id) ? new ObjectId(id) : id

// A relink made after the run started is not marked broken, as with Nextcloud
export async function markReconnectRequired(userId, since = new Date()) {
  await db.googleDriveUserCredentials.updateOne(
    { user_id: toObjectId(userId), updatedAt: { $not: { $gt: since } } },
    { $set: { reconnectRequired: true } }
  )
}

export const projects = createCloudProjects({
  id: 'google-drive',
  label: 'Google Drive',
  links: 'googleDriveProjectLinks',
  feature: 'googleDrive',
  root: Settings.googleDrive.folderName,
  account: {
    hasAccess: userId => hasGoogleDriveAccess(userId),
    identity: userId => isLinkedIdentity(userId),
    isLinked: userId => hasLinkedAccount(userId),
  },
  reconnect: markReconnectRequired,
  remote: (userId, options) =>
    createGoogleDriveAdapter(options, createDriveClient(userId)),
  openAccount: (userId, options) =>
    createGoogleDriveAccount(userId, options, createDriveClient(userId)),
  folderUrl: (identity, folder, folderId) =>
    folderId
      ? `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`
      : undefined,
  isEnabled: () => Boolean(Settings.enableGoogleDriveSync),
})
