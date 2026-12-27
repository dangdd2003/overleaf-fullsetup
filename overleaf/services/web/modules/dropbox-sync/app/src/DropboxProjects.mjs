import Settings from '@overleaf/settings'
import { createCloudProjects } from '../../../file-sync/app/src/CloudProjects.mjs'
import { createDropboxAdapter } from './DropboxAdapter.mjs'
import { openDropboxAccount } from './DropboxAccount.mjs'
import { getCredentials, hasAccess } from './DropboxCredentialsManager.mjs'
import { DropboxSyncUserCredentials } from './models/DropboxSyncModels.mjs'

// A relink made after the run started is not marked broken, as with Nextcloud
export async function markReconnectRequired(userId, since = new Date()) {
  await DropboxSyncUserCredentials.updateOne(
    { user_id: userId, updatedAt: { $not: { $gt: since } } },
    { $set: { reconnectRequired: true } }
  )
}

export const projects = createCloudProjects({
  id: 'dropbox',
  label: 'Dropbox',
  links: 'dropboxProjectLinks',
  feature: 'dropboxSync',
  isEnabled: () => Boolean(Settings.enableDropboxSync),
  account: {
    hasAccess,
    async identity(userId) {
      const doc = await getCredentials(userId)
      return doc && !doc.reconnectRequired ? doc.dropboxAccountId : null
    },
    isLinked: async userId => Boolean(await getCredentials(userId)),
  },
  remote: createDropboxAdapter,
  openAccount: openDropboxAccount,
  reconnect: markReconnectRequired,
  folderUrl(identity, folder) {
    const { appName } = Settings.dropboxSync
    if (!appName) return undefined
    const path = [appName, ...folder.split('/')].map(encodeURIComponent).join('/')
    return `https://www.dropbox.com/home/Apps/${path}`
  },
})
