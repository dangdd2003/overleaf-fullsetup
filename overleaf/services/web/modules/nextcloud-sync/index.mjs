import './app/src/ModuleSettings.mjs'
import Settings from '@overleaf/settings'
import { projects } from './app/src/NextcloudProjects.mjs'
import NextcloudAccount from './app/src/NextcloudAccount.mjs'
import NextcloudRouter from './app/src/NextcloudRouter.mjs'
import { ensureIndexes } from './app/src/models/NextcloudSyncModels.mjs'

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
  stop() {
    projects.stop()
  },
  hooks: {
    promises: {
      ...projects.hooks,
      async deleteUser(userId) {
        if (!Settings.enableNextcloudSync) return
        await projects.removeUser(userId)
        await NextcloudAccount.unlink(userId)
      },
    },
  },
}
