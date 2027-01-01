import './app/src/ModuleSettings.mjs'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import Router from './app/src/GiteaRouter.mjs'
import { createChangeHooks } from '../file-sync/app/src/ProjectChanges.mjs'
import { createOwnerChangeHook } from '../file-sync/app/src/OwnerChange.mjs'

/**
 * @import { WebModule } from "../../types/web-module"
 */

// Always present in moduleImportSequence; everything runtime is gated on
// GITEA_SYNC_ENABLED, so an instance without it behaves like upstream CE.
function isEnabled() {
  return Boolean(Settings.enableGiteaSync)
}

async function _provider() {
  return (await import('./app/src/GiteaSyncProvider.mjs')).default
}

const changeHooks = createChangeHooks({
  source: 'gitea',
  isEnabled,
  async check(projectId, changes) {
    return (await _provider()).manager.promises.checkProjectChanges(projectId, changes)
  },
})

const ownerChangeHook = createOwnerChangeHook({
  source: 'gitea',
  isEnabled,
  async unlink(projectId) {
    await (await _provider()).manager.promises.removeProjectLink(projectId)
  },
})

/** @type {WebModule} */
const GiteaSyncModule = {
  name: 'gitea-sync',
  router: {
    apply(webRouter, privateApiRouter, publicApiRouter) {
      if (!isEnabled()) return
      Router.apply(webRouter)
    },
    applyNonCsrfRouter(webRouter, privateApiRouter, publicApiRouter) {
      if (!isEnabled()) return
      Router.applyNonCsrfRouter(webRouter)
    },
  },
  async start() {
    if (!isEnabled()) return
    try {
      const { ensureGiteaSyncIndexes } = await import(
        './app/src/GiteaSyncIndexes.mjs'
      )
      await ensureGiteaSyncIndexes()
    } catch (err) {
      logger.error({ err }, '[GiteaSync] index setup failed')
    }
  },
  hooks: {
    async passportSetup(passport, callback) {
      // Gitea uses its own OAuth flow, not a passport strategy
      callback()
    },
    promises: {
      ...changeHooks,
      ...ownerChangeHook,
      projectModified: async ({ projectId }) => {
        if (!isEnabled()) return
        await (await _provider()).manager.promises.markProjectModified(projectId)
      },
      listSyncedProjects: async userId => {
        if (!isEnabled()) return []
        return (await _provider()).manager.promises.listProjects(userId)
      },
      removeGitea: async userId => {
        if (!isEnabled()) return
        await (await _provider()).manager.promises.unlinkAccount(userId)
      },
      deleteUser: async userId => {
        if (!isEnabled()) return
        await (await _provider()).manager.promises.onUserRemoved(userId)
      },
      expireDeletedUser: async userId => {
        if (!isEnabled()) return
        await (await _provider()).manager.promises.onUserRemoved(userId)
      },
      deactivateProject: async projectId => {
        if (!isEnabled()) return
        await (await _provider()).manager.promises.onProjectInactive(projectId)
      },
      projectExpired: async projectId => {
        if (!isEnabled()) return
        await (await _provider()).manager.promises.removeProjectLink(projectId)
      },
    },
  },
}

export default GiteaSyncModule
