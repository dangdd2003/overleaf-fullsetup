import './app/src/ModuleSettings.mjs'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import GitHubOAuthRouter from './app/src/GitHubOAuthRouter.mjs'
import GitHubSyncRouter from './app/src/GitHubSyncRouter.mjs'
import { createChangeHooks } from '../file-sync/app/src/ProjectChanges.mjs'
import { createOwnerChangeHook } from '../file-sync/app/src/OwnerChange.mjs'

/**
 * @import { WebModule } from "../../types/web-module"
 */

// The module is always present in moduleImportSequence so that its frontend
// slot registrations resolve at webpack build time. Everything it does at
// runtime is gated here, so an instance without GITHUB_SYNC_ENABLED, GITHUB_CLIENT_ID
// and GITHUB_CLIENT_SECRET behaves
// exactly like upstream Overleaf CE: no routes, no hooks, no database work.
function isEnabled() {
  return Boolean(Settings.enableGithubSync)
}

const changeHooks = createChangeHooks({
  source: 'github',
  isEnabled,
  async check(projectId, changes) {
    const { default: GitHubSyncManager } = await import('./app/src/GitHubSyncManager.mjs')
    return GitHubSyncManager.promises.checkProjectChanges(projectId, changes)
  },
})

const ownerChangeHook = createOwnerChangeHook({
  source: 'github',
  isEnabled,
  async unlink(projectId) {
    const { default: GitHubSyncManager } = await import('./app/src/GitHubSyncManager.mjs')
    await GitHubSyncManager.promises.removeProjectLink(projectId)
  },
})

/** @type {WebModule} */
const GithubSyncModule = {
  name: 'github-sync',
  router: {
    // Modules.mjs awaits router.apply() but NOT router.applyNonCsrfRouter() —
    // both must stay synchronous (route registration only, no dynamic
    // import/await) or the non-CSRF routes can still be registering when the
    // server starts accepting requests.
    apply(webRouter, privateApiRouter, publicApiRouter) {
      if (!isEnabled()) return
      GitHubOAuthRouter.apply(webRouter)
      GitHubSyncRouter.apply(webRouter)
    },
    applyNonCsrfRouter(webRouter, privateApiRouter, publicApiRouter) {
      if (!isEnabled()) return
      GitHubOAuthRouter.applyNonCsrfRouter(webRouter)
    },
  },
  // Invoked by app.mjs via Modules.start() at boot
  async start() {
    if (!isEnabled()) return
    // Never throws: Modules.start() skips every later module on an error
    try {
      const { ensureGithubSyncIndexes } = await import(
        './app/src/GithubSyncIndexes.mjs'
      )
      await ensureGithubSyncIndexes()
    } catch (err) {
      logger.error({ err }, '[GitHubSync] index setup failed')
    }
  },
  hooks: {
    async passportSetup(passport, callback) {
      // GitHub uses its own OAuth flow, not a passport strategy
      callback()
    },
    promises: {
      ...changeHooks,
      ...ownerChangeHook,
      // projectModified fires with a single object payload — QueueWorkers.mjs:114
      projectModified: async ({ projectId }) => {
        if (!isEnabled()) return
        const { default: GitHubSyncManager } = await import('./app/src/GitHubSyncManager.mjs')
        await GitHubSyncManager.promises.markProjectModified(projectId)
      },
      listSyncedProjects: async userId => {
        if (!isEnabled()) return []
        const { default: GitHubSyncManager } = await import('./app/src/GitHubSyncManager.mjs')
        return GitHubSyncManager.promises.listProjects(userId)
      },
      removeGithub: async userId => {
        if (!isEnabled()) return
        const { default: GitHubSyncManager } = await import('./app/src/GitHubSyncManager.mjs')
        await GitHubSyncManager.promises.unlinkAccount(userId)
      },
      deleteUser: async userId => {
        if (!isEnabled()) return
        const { default: GitHubSyncManager } = await import('./app/src/GitHubSyncManager.mjs')
        await GitHubSyncManager.promises.onUserRemoved(userId)
      },
      expireDeletedUser: async userId => {
        if (!isEnabled()) return
        const { default: GitHubSyncManager } = await import('./app/src/GitHubSyncManager.mjs')
        await GitHubSyncManager.promises.onUserRemoved(userId)
      },
      deactivateProject: async projectId => {
        if (!isEnabled()) return
        const { default: GitHubSyncManager } = await import('./app/src/GitHubSyncManager.mjs')
        await GitHubSyncManager.promises.onProjectInactive(projectId)
      },
      projectExpired: async projectId => {
        if (!isEnabled()) return
        const { default: GitHubSyncManager } = await import('./app/src/GitHubSyncManager.mjs')
        await GitHubSyncManager.promises.removeProjectLink(projectId)
      },
    },
  },
}

export default GithubSyncModule
