import './app/src/ModuleSettings.mjs'
import Settings from '@overleaf/settings'
import { createCloudProjects } from '../file-sync/app/src/CloudProjects.mjs'
import { createChangeHooks } from '../file-sync/app/src/ProjectChanges.mjs'
import { createOwnerChangeHook } from '../file-sync/app/src/OwnerChange.mjs'
import {
  NextcloudCredentials,
  ensureIndexes,
} from './app/src/models/NextcloudSyncModels.mjs'
import NextcloudAccount from './app/src/NextcloudAccount.mjs'
import NextcloudRouter from './app/src/NextcloudRouter.mjs'
import { createNextcloudDav } from './app/src/NextcloudDav.mjs'

const identityOf = doc => JSON.stringify([doc.serverUrl, doc.loginName])
const projects = createCloudProjects({
  id: 'nextcloud',
  label: 'Nextcloud',
  account: {
    hasAccess: NextcloudAccount.hasAccess,
    async identity(userId) {
      const doc = await NextcloudCredentials.findOne({ user_id: userId })
      return doc && !doc.reconnectRequired ? identityOf(doc) : null
    },
  },
  async remote(userId, folder, signal, checkpoint, identity) {
    const session = await NextcloudAccount.session(userId)
    if (identityOf(session) !== identity) throw new Error('account_changed')
    return createNextcloudDav(session, folder, signal)
  },
  reconnect: NextcloudAccount.markReconnectRequired,
})

const changeHooks = createChangeHooks({
  source: 'nextcloud',
  isEnabled: () => Boolean(Settings.enableNextcloudSync),
  check: projects.checkChanges,
})

const ownerChangeHook = createOwnerChangeHook({
  source: 'nextcloud',
  isEnabled: () => Boolean(Settings.enableNextcloudSync),
  unlink: projects.removeProject,
})

export default {
  name: 'nextcloud-sync',
  router: {
    apply(webRouter) {
      if (!Settings.enableNextcloudSync) return
      NextcloudRouter.apply(webRouter)
      projects.apply(webRouter)
    },
  },
  async start() {
    if (!Settings.enableNextcloudSync) return
    // The api process starts modules too, but one set of timers is enough.
    if (!Settings.enabledServices?.includes('web')) return
    await ensureIndexes()
    await projects.start()
  },
  hooks: {
    promises: {
      ...changeHooks,
      ...ownerChangeHook,
      async projectModified({ projectId }) {
        if (Settings.enableNextcloudSync) await projects.modified(projectId)
      },
      async projectExpired(projectId) {
        if (Settings.enableNextcloudSync)
          await projects.removeProject(projectId)
      },
      async deleteUser(userId) {
        if (!Settings.enableNextcloudSync) return
        await projects.removeUser(userId)
        await NextcloudAccount.unlink(userId)
      },
    },
  },
}
