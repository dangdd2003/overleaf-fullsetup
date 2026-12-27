import Path from 'node:path'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import store from './AiAssistGlobalProviderStore.mjs'
import { adminErrorMessage } from './connectors/ConnectorCrypto.mjs'
import creditsConfigStore from './AiAssistCreditsConfigStore.mjs'
import { creditListPage } from './AiAssistCreditPagination.mjs'
import * as defaultCreditService from './AiAssistCredits.mjs'
import defaultRequestService from './AiAssistCreditRequests.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import { User } from '../../../../app/src/models/User.mjs'

const ADMIN_VIEW = Path.resolve(import.meta.dirname, '../views/admin')
const OBJECT_ID = /^[a-f\d]{24}$/i

// Known client errors carry a 4xx status; anything else is internal and
// must not leak driver text or look like a permanent client error.
export function sendCreditError(res, err) {
  const status = Number(err?.status)
  if (status >= 400 && status < 500) {
    return res.status(status).json({ error: err.message, code: err?.code })
  }
  logger.err({ err }, 'ai-assist credit request failed')
  return res.status(500).json({ error: 'Internal server error' })
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export class AiAssistGlobalProviderController {
  constructor({
    providerStore = store,
    configStore = creditsConfigStore,
    creditService = defaultCreditService,
    requestService = defaultRequestService,
    auditLog = UserAuditLogHandler,
    userModel = User,
  } = {}) {
    this.store = providerStore
    this.configStore = configStore
    this.creditService = creditService
    this.requestService = requestService
    this.auditLog = auditLog
    this.userModel = userModel
  }

  adminPage = async (req, res) => res.render(ADMIN_VIEW, { title: 'ai_assist_admin_page_title' })

  legacyPage = async (req, res) => res.redirect(302, '/admin/ai')

  get = async (req, res) => res.json({ provider: await this.store.getAdmin() })

  save = async (req, res) => {
    if (!req.body || !Object.hasOwn(req.body, 'provider')) {
      return res.status(400).json({ error: 'Missing provider' })
    }
    try {
      res.json({ provider: await this.store.save(req.body.provider) })
    } catch (err) {
      res.status(400).json({ error: adminErrorMessage(req, err) })
    }
  }

  getConfig = async (req, res) => res.json({
    ...await this.store.getAdminConfig(),
    creditsConfig: await this.configStore.getCreditsConfig(),
  })

  saveConfig = async (req, res) => {
    const body = req.body ?? {}
    const credits = Object.hasOwn(body, 'creditsConfig')
    const provider = Object.hasOwn(body, 'provider') || Object.hasOwn(body, 'fastProvider')
    if (credits === provider) {
      return res.status(400).json({ error: 'Submit provider or credit settings separately' })
    }
    // The two tabs already send separate patches and expect a combined response.
    try {
      if (credits) {
        const creditsConfig = await this.configStore.saveCreditsConfig(body.creditsConfig)
        return res.json({ ...await this.store.getAdminConfig(), creditsConfig })
      }
      const providers = await this.store.saveConfig({ provider: body.provider, fastProvider: body.fastProvider })
      res.json({ ...providers, creditsConfig: await this.configStore.getCreditsConfig() })
    } catch (err) {
      res.status(400).json({ error: adminErrorMessage(req, err) })
    }
  }

  webToolsResponse = async webSearch => ({
    webSearch,
    webToolsEnabled: Boolean(Settings.aiAssist?.webToolsEnabled),
    serverProviders: Object.entries(Settings.aiAssist?.serverWebSearch?.providers ?? {})
      .filter(([, config]) => config.enabled)
      .map(([type, config]) => ({
        type,
        credentials: (config.apiKeys ?? config.baseUrls ?? config.serverUrls ?? []).length,
      })),
    secretsUnreadable: await this.store.hasUnreadableWebSearch(),
  })

  getWebTools = async (req, res) =>
    res.json(await this.webToolsResponse(await this.store.getAdminWebSearch()))

  saveWebTools = async (req, res) => {
    if (!req.body || !Object.hasOwn(req.body, 'webSearch')) return res.status(400).json({ error: 'Missing webSearch' })
    try {
      return res.json(await this.webToolsResponse(await this.store.saveWebSearch(req.body.webSearch)))
    } catch (err) {
      return res.status(400).json({
        error: err.i18nKey && req.i18n
          ? req.i18n.translate(err.i18nKey, err.i18nValues)
          : adminErrorMessage(req, err),
      })
    }
  }

  listCredits = async (req, res) => {
    const rawQuery = typeof req.query?.q === 'string' ? req.query.q.trim() : ''
    const filter = {}
    if (rawQuery) {
      filter.$or = [
        { email: { $regex: escapeRegex(rawQuery), $options: 'i' } },
        ...(OBJECT_ID.test(rawQuery) ? [{ _id: rawQuery }] : []),
      ]
    }

    // Without a search, the collection's metadata has the count: no scan
    const total = await (rawQuery
      ? this.userModel.countDocuments(filter)
      : this.userModel.estimatedDocumentCount()
    ).exec()
    const pagination = creditListPage(req.query ?? {}, total)
    const users = await this.userModel
      .find(filter, { _id: 1, email: 1, first_name: 1, last_name: 1 })
      .sort({ _id: -1 })
      .skip((pagination.page - 1) * pagination.limit)
      .limit(pagination.limit)
      .lean()
      .exec()

    const balances = await this.creditService.getCreditsForUsers(users.map(user => String(user._id)))

    res.json({
      users: users.map((user, i) => ({
        userId: String(user._id),
        email: user.email || '',
        name: [user.first_name, user.last_name].filter(Boolean).join(' '),
        ...balances[i],
      })),
      ...pagination,
    })
  }

  adjustCredits = async (req, res) => {
    const userId = String(req.params?.userId || '')
    if (!OBJECT_ID.test(userId)) {
      return res.status(400).json({ error: 'Invalid user ID' })
    }
    const action = req.body?.action
    const actorId = SessionManager.getLoggedInUserId(req.session) ?? null
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 200) : ''
    try {
      let balance
      if (action === 'grant') {
        const amount = Number(req.body?.amount)
        if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
          return res.status(400).json({ error: 'Invalid credit grant amount' })
        }
        const bucket = req.body?.bucket === 'topup' ? 'topup' : 'cycle'
        const rawExpiry = req.body?.expiryDays
        let expiryDays
        if (rawExpiry === null || rawExpiry === '') {
          expiryDays = null
        } else if (rawExpiry !== undefined) {
          expiryDays = Number(rawExpiry)
          if ((typeof rawExpiry !== 'number' && typeof rawExpiry !== 'string') ||
              !Number.isSafeInteger(expiryDays) || expiryDays < 1 || expiryDays > 3650) {
            return res.status(400).json({ error: 'Invalid top-up expiry days' })
          }
        }
        balance = await this.creditService.grantCredits(userId, amount, {
          bucket,
          expiryDays,
          actorId,
          note,
        })
      } else if (action === 'deduct') {
        const amount = Number(req.body?.amount)
        if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
          return res.status(400).json({ error: 'Invalid credit deduction amount' })
        }
        const bucket = req.body?.bucket === 'cycle' ? 'cycle' : 'topup'
        balance = await this.creditService.deductCredits(userId, amount, {
          bucket,
          actorId,
          note,
        })
      } else if (action === 'reset') {
        balance = await this.creditService.resetCredits(userId, { actorId, note })
      } else if (action === 'allowance') {
        // null goes back to the site default
        balance = await this.creditService.setMonthlyAllowance(userId, req.body?.amount ?? null)
      } else {
        return res.status(400).json({ error: 'Invalid adjustment action' })
      }
      res.json({ balance })
    } catch (err) {
      sendCreditError(res, err)
    }
  }

  getUserCreditHistory = async (req, res) => {
    const userId = String(req.params?.userId || '')
    if (!OBJECT_ID.test(userId)) {
      return res.status(400).json({ error: 'Invalid user ID' })
    }
    const limit = Number.parseInt(String(req.query?.limit ?? '50'), 10)
    try {
      const history = await this.creditService.getCreditHistory(userId, { limit })
      res.json(history)
    } catch (err) {
      sendCreditError(res, err)
    }
  }

  listCreditRequests = async (req, res) => {
    const text = value => (typeof value === 'string' ? value.trim() : '')
    try {
      res.json(await this.requestService.listRequests({
        status: text(req.query?.status), q: text(req.query?.q).slice(0, 254),
        page: req.query?.page, limit: req.query?.limit,
      }))
    } catch (err) {
      sendCreditError(res, err)
    }
  }

  #decide = async (req, res, action, decide) => {
    const actorId = SessionManager.getLoggedInUserId(req.session) ?? null
    try {
      const { userId, ...request } = await decide({ actorId })
      this.auditLog.addEntryInBackground(userId, 'admin-ai-credits-request', actorId, req.ip, {
        action, ...(request.credits ? { amount: request.credits } : {}),
      })
      res.json({ request })
    } catch (err) {
      sendCreditError(res, err)
    }
  }

  approveCreditRequest = (req, res) => this.#decide(req, res, 'approve', options =>
    this.requestService.approveRequest(req.params.requestId, req.body?.credits, options))

  declineCreditRequest = (req, res) => this.#decide(req, res, 'decline', options =>
    this.requestService.declineRequest(req.params.requestId, options))
}

export default new AiAssistGlobalProviderController()
