import './app/src/ModuleSettings.mjs'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { addOptionalCleanupHandlerBeforeStoppingTraffic } from '../../app/src/infrastructure/GracefulShutdown.mjs'
import GoogleDriveRouter from './app/src/GoogleDriveRouter.mjs'
import { projects } from './app/src/GoogleDriveProjects.mjs'
import GoogleDriveOAuthManager from './app/src/GoogleDriveOAuthManager.mjs'

/**
 * @import { WebModule } from "../../types/web-module"
 */

// Always listed so the frontend slots resolve at build time. With
// GOOGLE_DRIVE_ENABLED unset it adds no routes, no hooks and no database work.
function isEnabled() {
  return Boolean(Settings.enableGoogleDriveSync)
}

/** @type {WebModule} */
const GoogleDriveSyncModule = {
  name: 'google-drive-sync',
  router: {
    apply(webRouter, privateApiRouter, publicApiRouter) {
      if (!isEnabled()) return
      GoogleDriveRouter.apply(webRouter, privateApiRouter, publicApiRouter)
      projects.apply(webRouter)
    },
  },
  async start() {
    if (!isEnabled()) return
    // The api process starts modules too, but one set of timers is enough
    if (!Settings.enabledServices?.includes('web')) return
    await projects.start()
    addOptionalCleanupHandlerBeforeStoppingTraffic('google-drive-sync', () =>
      projects.stop()
    )
    const { ensureIndexes } = await import('./app/src/models/GoogleDriveSyncModels.mjs')
    ensureIndexes().catch(err => {
      logger.error({ err }, 'google-drive-sync: could not create collection indexes')
    })
  },
  get hooks() {
    return {
      promises: {
        ...(isEnabled() ? projects.hooks : {}),
        deleteUser: async userId => {
          if (!isEnabled()) return
          await projects.removeUser(userId)
          await GoogleDriveOAuthManager.unlinkAccount(userId)
        },
        expireDeletedUser: async userId => {
          if (!isEnabled()) return
          await projects.removeUser(userId)
          await GoogleDriveOAuthManager.unlinkAccount(userId)
        },
      },
    }
  },
}

export const start = GoogleDriveSyncModule.start
export { isEnabled }
export default GoogleDriveSyncModule
