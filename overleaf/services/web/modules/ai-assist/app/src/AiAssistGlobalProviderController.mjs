import Path from 'node:path'
import Settings from '@overleaf/settings'
import store from './AiAssistGlobalProviderStore.mjs'
import { adminErrorMessage } from './connectors/ConnectorCrypto.mjs'

const ADMIN_VIEW = Path.resolve(import.meta.dirname, '../views/admin')

export class AiAssistGlobalProviderController {
  constructor({ providerStore = store } = {}) {
    this.store = providerStore
  }

  adminPage = async (req, res) => res.render(ADMIN_VIEW, { title: 'ai_assist_admin_page_title' })

  getConfig = async (req, res) => res.json(await this.store.getAdminConfig())

  saveConfig = async (req, res) => {
    const body = req.body ?? {}
    if (!Object.hasOwn(body, 'provider') && !Object.hasOwn(body, 'fastProvider')) {
      return res.status(400).json({ error: 'Missing provider' })
    }
    try {
      res.json(await this.store.saveConfig({ provider: body.provider, fastProvider: body.fastProvider }))
    } catch (err) {
      res.status(400).json({ error: adminErrorMessage(req, err) })
    }
  }

  webToolsResponse = webSearch => ({
    webSearch,
    webToolsEnabled: Boolean(Settings.aiAssist?.webToolsEnabled),
    serverSearchEnabled: Boolean(Settings.aiAssist?.serverWebSearch?.enabled),
  })

  getWebTools = async (req, res) => res.json({
    ...this.webToolsResponse(await this.store.getAdminWebSearch()),
    secretsUnreadable: await this.store.hasUnreadableWebSearch(),
  })

  saveWebTools = async (req, res) => {
    if (!req.body || !Object.hasOwn(req.body, 'webSearch')) return res.status(400).json({ error: 'Missing webSearch' })
    try {
      return res.json(this.webToolsResponse(await this.store.saveWebSearch(req.body.webSearch)))
    } catch (err) {
      return res.status(400).json({ error: adminErrorMessage(req, err) })
    }
  }
}

export default new AiAssistGlobalProviderController()
