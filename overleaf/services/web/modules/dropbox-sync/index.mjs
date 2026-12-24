import './app/src/ModuleSettings.mjs'
import express from 'express'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import DropboxRouter from './app/src/DropboxRouter.mjs'
import { projects } from './app/src/DropboxProjects.mjs'
import { createChangeHooks } from '../file-sync/app/src/ProjectChanges.mjs'
import { createOwnerChangeHook } from '../file-sync/app/src/OwnerChange.mjs'
import dropboxPollScheduler from './app/src/DropboxPollScheduler.mjs'

/**
 * @import { WebModule } from "../../types/web-module"
 */

// Always listed so the frontend slots resolve at build time. With
// DROPBOX_ENABLED unset it adds no routes, no middleware and no database work.
function isEnabled() {
  return Boolean(Settings.enableDropboxSync)
}

const changeHooks = createChangeHooks({
  source: 'dropbox',
  isEnabled,
  check: projects.checkChanges,
})

const ownerChangeHook = createOwnerChangeHook({
  source: 'dropbox',
  isEnabled,
  unlink: projects.removeProject,
})

/** @type {WebModule} */
const DropboxSyncModule = {
  name: 'dropbox-sync',
  appMiddleware(app) {
    if (!isEnabled()) return
    // The webhook signature covers the exact bytes, so this route keeps the raw body.
    // It runs before the global JSON parser, which then skips the request.
    app.post(
      '/dropbox/webhook',
      express.raw({ type: '*/*', limit: '1mb' })
    )
  },
  router: {
    apply(webRouter, privateApiRouter, publicApiRouter) {
      if (!isEnabled()) return
      DropboxRouter.apply(webRouter, privateApiRouter, publicApiRouter)
      projects.apply(webRouter)
    },
  },
  async start() {
    if (!isEnabled()) return
    // The api process starts modules too, but one set of timers is enough.
    if (!Settings.enabledServices?.includes('web')) return
    dropboxPollScheduler.setPollHandler(async accountId => {
      const { DropboxSyncUserCredentials } = await import('./app/src/models/DropboxSyncModels.mjs')
      const users = await DropboxSyncUserCredentials.find({ dropboxAccountId: accountId }).select('user_id').lean()
      for (const user of users) {
        await import('./app/src/DropboxProjects.mjs').then(m => m.projects.pollUser(user.user_id))
      }
    })
    await projects.start()
    const { ensureIndexes } = await import('./app/src/models/DropboxSyncModels.mjs')
    ensureIndexes().catch(err => {
      logger.error({ err }, 'dropbox-sync: could not create collection indexes')
    })
  },
  get hooks() {
    return {
      promises: {
        ...changeHooks,
        ...ownerChangeHook,
        projectModified: async ({ projectId }) => {
          if (isEnabled()) await projects.modified(projectId)
        },
        projectExpired: async projectId => {
          if (isEnabled()) await projects.removeProject(projectId)
        },
        deleteUser: async userId => {
          if (!isEnabled()) return
          await projects.removeUser(userId)
          const { default: DropboxCredentialsManager } = await import(
            './app/src/DropboxCredentialsManager.mjs'
          )
          await DropboxCredentialsManager.deleteCredentials(userId)
        },
        expireDeletedUser: async userId => {
          if (!isEnabled()) return
          await projects.removeUser(userId)
          const { default: DropboxCredentialsManager } = await import(
            './app/src/DropboxCredentialsManager.mjs'
          )
          await DropboxCredentialsManager.deleteCredentials(userId)
        },
      },
    }
  },
}

export const start = DropboxSyncModule.start
export { isEnabled }
export default DropboxSyncModule
