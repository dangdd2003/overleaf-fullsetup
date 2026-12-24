import './app/src/ModuleSettings.mjs'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import GitBridgeRouter from './app/src/GitBridgeRouter.mjs'
import GitBridgeSnapshotManager from './app/src/GitBridgeSnapshotManager.mjs'

/**
 * @import { WebModule } from "../../types/web-module"
 */

function isEnabled() {
  return Boolean(Settings.enableGitBridge)
}

/** @type {WebModule} */
const GitBridgeModule = {
  name: 'git-bridge',
  router: {
    apply(webRouter, privateApiRouter, publicApiRouter) {
      if (!isEnabled()) return
      GitBridgeRouter.apply(webRouter, privateApiRouter, publicApiRouter)
    },
  },
  hooks: {
    promises: {
      // A purged project never comes back, so its repository goes too. An
      // unreachable git-bridge must not stop the purge.
      projectExpired: async projectId => {
        if (!isEnabled()) return
        try {
          await GitBridgeSnapshotManager.deleteRepository(projectId)
        } catch (err) {
          logger.warn({ err, projectId }, 'failed to delete the git-bridge repository')
        }
      },
    },
  },
}

export default GitBridgeModule
