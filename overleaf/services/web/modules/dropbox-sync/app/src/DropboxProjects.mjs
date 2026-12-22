import { createCloudProjects } from '../../../file-sync/app/src/CloudProjects.mjs'
import { createDropboxAdapter } from './DropboxAdapter.mjs'
import { getCredentials, hasAccess } from './DropboxCredentialsManager.mjs'
import { DropboxSyncUserCredentials } from './models/DropboxSyncModels.mjs'

export const projects = createCloudProjects({
  id: 'dropbox',
  label: 'Dropbox',
  account: {
    hasAccess,
    async identity(userId) {
      const doc = await getCredentials(userId)
      return doc && !doc.reconnectRequired ? doc.dropboxAccountId : null
    },
  },
  remote: createDropboxAdapter,
  reconnect: userId =>
    DropboxSyncUserCredentials.updateOne(
      { user_id: userId },
      { $set: { reconnectRequired: true } }
    ),
})
