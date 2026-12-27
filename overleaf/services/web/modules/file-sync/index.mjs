import { apply, exposeSyncManagement, isEnabled } from './app/src/SyncManagement.mjs'

/**
 * @import { WebModule } from "../../types/web-module"
 */

// The sync management page. The sync itself is started by the module of each service.
/** @type {WebModule} */
const FileSyncModule = {
  name: 'file-sync',
  localsMiddleware(webRouter) {
    if (isEnabled()) webRouter.use(exposeSyncManagement)
  },
  router: {
    apply(webRouter) {
      if (isEnabled()) apply(webRouter)
    },
  },
}

export default FileSyncModule
