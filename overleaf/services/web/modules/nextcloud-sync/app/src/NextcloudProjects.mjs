import Settings from '@overleaf/settings'
import { createCloudProjects } from '../../../file-sync/app/src/CloudProjects.mjs'
import NextcloudAccount from './NextcloudAccount.mjs'
import { createNextcloudDav } from './NextcloudDav.mjs'
import { NextcloudCredentials } from './models/NextcloudSyncModels.mjs'

const ROOT = 'Overleaf'
const identityOf = doc => JSON.stringify([doc.serverUrl, doc.loginName])

/**
 * Account check: one PROPFIND of the Overleaf folder. The cursor maps each project
 * folder's file id to its name and ETag, so an unchanged folder is not listed.
 */
export async function openNextcloudAccount(userId, { identity, signal }) {
  const session = await NextcloudAccount.session(userId)
  if (identityOf(session) !== identity) throw new Error('account_changed')
  const dav = createNextcloudDav(session, { folder: ROOT, signal })
  return {
    async checkAccount({ cursor, links }) {
      const listing = await dav.listChildFolders()
      const next = Object.fromEntries(
        listing.map(folder => [folder.id, { name: folder.name, etag: folder.version }])
      )
      if (!cursor) return { cursor: next, changes: new Map(), moved: [], newFolders: [] }

      const before = new Map(Object.entries(cursor))
      const now = new Map(listing.map(folder => [folder.id, folder]))
      const changes = new Map()
      const moved = []
      const linked = new Set()
      for (const link of links) {
        linked.add(link.folderId)
        const was = before.get(link.folderId)
        const folder = now.get(link.folderId)
        if (!folder) {
          // Also when it was created after the last check. Without a file id the
          // folder cannot be recognised in the listing.
          if (link.folderId) changes.set(link.projectId, null)
          continue
        }
        if (!was) {
          changes.set(link.projectId, null)
          continue
        }
        const name = link.folder.split('/').pop()
        if (folder.name.toLowerCase() !== name.toLowerCase()) {
          moved.push({ projectId: link.projectId, folder: `${ROOT}/${folder.name}`, folderId: link.folderId })
          changes.set(link.projectId, null)
        } else if (folder.version !== was.etag) {
          changes.set(link.projectId, null)
        }
      }
      const newFolders = listing
        .filter(folder => !before.has(folder.id) && !linked.has(folder.id))
        .map(folder => ({ id: folder.id, name: folder.name }))
      return { cursor: next, changes, moved, newFolders }
    },
    async listProjectFolders() {
      const folders = await dav.listChildFolders()
      return folders.map(({ id, name }) => ({ id, name }))
    },
  }
}

export const projects = createCloudProjects({
  id: 'nextcloud',
  label: 'Nextcloud',
  root: ROOT,
  links: 'nextcloudProjectLinks',
  feature: 'nextcloudSync',
  isEnabled: () => Boolean(Settings.enableNextcloudSync),
  account: {
    hasAccess: NextcloudAccount.hasAccess,
    async identity(userId) {
      const doc = await NextcloudCredentials.findOne({ user_id: userId })
      return doc && !doc.reconnectRequired ? identityOf(doc) : null
    },
    isLinked: async userId => Boolean(await NextcloudCredentials.findOne({ user_id: userId })),
  },
  async remote(userId, { folder, folderId, checkpoint, identity, full, signal }) {
    const session = await NextcloudAccount.session(userId)
    if (identityOf(session) !== identity) throw new Error('account_changed')
    return createNextcloudDav(session, { folder, folderId, checkpoint, full, signal })
  },
  openAccount: openNextcloudAccount,
  reconnect: NextcloudAccount.markReconnectRequired,
  folderUrl(identity, folder) {
    const [serverUrl] = JSON.parse(identity)
    return `${serverUrl}/index.php/apps/files/?dir=/${folder.split('/').map(encodeURIComponent).join('/')}`
  },
})
