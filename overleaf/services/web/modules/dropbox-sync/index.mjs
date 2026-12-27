import './app/src/ModuleSettings.mjs'
import express from 'express'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import DropboxRouter from './app/src/DropboxRouter.mjs'
import { projects } from './app/src/DropboxProjects.mjs'
import dropboxPollScheduler from './app/src/DropboxPollScheduler.mjs'
import {
  DropboxSyncUserCredentials,
  ensureIndexes,
} from './app/src/models/DropboxSyncModels.mjs'
import DropboxCredentialsManager from './app/src/DropboxCredentialsManager.mjs'

/**
 * @import { WebModule } from "../../types/web-module"
 */

// Always listed so the frontend slots resolve at build time. With
// DROPBOX_ENABLED unset it adds no routes, no middleware and no database work.
function isEnabled() {
  return Boolean(Settings.enableDropboxSync)
}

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
      const users = await DropboxSyncUserCredentials.find({ dropboxAccountId: accountId }).select('user_id').lean()
      await DropboxSyncUserCredentials.updateMany(
        { dropboxAccountId: accountId },
        { $set: { lastWebhookAt: new Date() } }
      )
      await Promise.allSettled(users.map(user => projects.pollUser(user.user_id)))
    })
    await ensureIndexes().catch(err => {
      logger.error({ err }, 'dropbox-sync: could not create collection indexes')
    })
    await projects.start()
  },
  stop() {
    dropboxPollScheduler.stop()
    projects.stop()
  },
  get hooks() {
    return {
      promises: {
        ...projects.hooks,
        deleteUser: async userId => {
          if (!isEnabled()) return
          await projects.removeUser(userId)
          await DropboxCredentialsManager.deleteCredentials(userId)
        },
        expireDeletedUser: async userId => {
          if (!isEnabled()) return
          await projects.removeUser(userId)
          await DropboxCredentialsManager.deleteCredentials(userId)
        },
      },
    }
  },
}

export const start = DropboxSyncModule.start
export { isEnabled }
export default DropboxSyncModule
