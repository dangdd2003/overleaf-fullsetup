import logger from '@overleaf/logger'
import globalProviderStore from './AiAssistGlobalProviderStore.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'

export class AiAssistUserSettingsController {
  constructor({ providerStore = globalProviderStore } = {}) {
    this.providerStore = providerStore
  }

  get = async (req, res) => {
    const userId = String(SessionManager.getLoggedInUserId(req.session) || '')
    if (!userId) return res.status(401).json({ error: 'unauthorized' })
    try {
      res.json(await this.providerStore.getPublicSettings())
    } catch (err) {
      logger.error({ err, userId }, '[AiAssist] read public provider failed')
      res.status(500).json({ error: 'Failed to read AI settings' })
    }
  }

  save = async (req, res) => {
    return res
      .status(403)
      .json({ error: 'AI configuration is managed by administrators' })
  }
}

export default new AiAssistUserSettingsController()
