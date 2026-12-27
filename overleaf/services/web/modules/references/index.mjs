import './app/src/ModuleSettings.mjs'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { deferLibraryBody } from './app/src/LibraryBodyParser.mjs'

/**
 * @import { WebModule } from "../../types/web-module"
 */

// The module stays in moduleImportSequence so that its frontend slots resolve
// at webpack build time. Everything it does at runtime is gated here, so an
// instance without REFERENCES_ENABLED behaves like upstream Overleaf CE.

/** @type {WebModule} */
const ReferencesModule = {
  name: 'references',
  appMiddleware(app) {
    if (Settings.enableReferences) deferLibraryBody(app)
  },
  router: {
    async apply(webRouter) {
      if (!Settings.enableReferences) return
      const { default: ReferencesRouter } = await import(
        './app/src/ReferencesRouter.mjs'
      )
      await ReferencesRouter.apply(webRouter)
    },
  },
  async start() {
    if (!Settings.enableReferences) return
    const { ensureIndexes } = await import('./app/src/LibraryModels.mjs')
    ensureIndexes().catch(err => {
      logger.error({ err }, 'references: could not create collection indexes')
    })
  },
  linkedFileAgents: {
    zotero: () => linkedFileAgent('zotero'),
    mendeley: () => linkedFileAgent('mendeley'),
  },
  hooks: {
    promises: {
      // Not on deleteUser: an admin can still restore the account until then
      expireDeletedUser: async userId => {
        const { deleteUserReferences } = await import(
          './app/src/LibraryModels.mjs'
        )
        await deleteUserReferences(userId)
      },
    },
  },
}

// Core calls the agent factory synchronously, so the provider clients are
// loaded on the first import or refresh instead of at boot.
function linkedFileAgent(provider) {
  const load = async () => {
    const { createAgent } = await import(
      './app/src/ReferencesLinkedFileAgent.mjs'
    )
    return createAgent(provider)
  }
  return {
    promises: {
      createLinkedFile: async (...args) =>
        await (await load()).promises.createLinkedFile(...args),
      refreshLinkedFile: async (...args) =>
        await (await load()).promises.refreshLinkedFile(...args),
    },
  }
}

export default ReferencesModule
