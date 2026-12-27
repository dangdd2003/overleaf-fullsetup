import './app/src/ModuleSettings.mjs'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import Router from './app/src/GitLabRouter.mjs'
import { createChangeHooks } from '../file-sync/app/src/ProjectChanges.mjs'
import { createOwnerChangeHook } from '../file-sync/app/src/OwnerChange.mjs'

/**
 * @import { WebModule } from "../../types/web-module"
 */

// Always present in moduleImportSequence; everything runtime is gated on
// GITLAB_SYNC_ENABLED, so an instance without it behaves like upstream CE.
function isEnabled() {
  return Boolean(Settings.enableGitlabSync)
}

async function _provider() {
  return (await import('./app/src/GitLabSyncProvider.mjs')).default
}

const changeHooks = createChangeHooks({
  source: 'gitlab',
  isEnabled,
  async check(projectId, changes) {
    return (await _provider()).manager.promises.checkProjectChanges(projectId, changes)
  },
})

const ownerChangeHook = createOwnerChangeHook({
  source: 'gitlab',
  isEnabled,
  async unlink(projectId) {
    await (await _provider()).manager.promises.removeProjectLink(projectId)
  },
})

/** @type {WebModule} */
const GitlabSyncModule = {
  name: 'gitlab-sync',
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
      const { ensureGitlabSyncIndexes } = await import(
        './app/src/GitlabSyncIndexes.mjs'
      )
      await ensureGitlabSyncIndexes()
    } catch (err) {
      logger.error({ err }, '[GitLabSync] index setup failed')
    }
  },
  hooks: {
    async passportSetup(passport, callback) {
      // GitLab uses its own OAuth flow, not a passport strategy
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
      removeGitlab: async userId => {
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

export default GitlabSyncModule
