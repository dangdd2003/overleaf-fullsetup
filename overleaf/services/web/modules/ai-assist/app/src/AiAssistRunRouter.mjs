import Settings from '@overleaf/settings'
import { expressify } from '@overleaf/promise-utils'
import control from './AiAssistRunControl.mjs'
import registry from './AiAssistRequestRegistry.mjs'

function runFeature(body) {
  if (body?.kind === 'compact') return 'compact'
  return body?.source === 'suggest-fix' ? 'suggest-fix' : 'chat'
}

export default {
  applyNonCsrfRouter(webRouter) {
    if (!Settings.aiAssist?.enabled) {
      return
    }
    // Loaded on the first callback, so a disabled instance loads no connector code
    webRouter.get('/ai-assist/connectors/oauth/callback', (req, res, next) =>
      import('./connectors/ConnectorController.mjs')
        .then(({ default: ConnectorController }) =>
          ConnectorController.oauthCallback(req, res, next)
        )
        .catch(next)
    )
  },

  async apply(webRouter) {
    if (!Settings.aiAssist?.enabled) return

    const { default: AiAssistRunController } =
      await import('./AiAssistRunController.mjs')
    const { default: AuthenticationController } =
      await import('../../../../app/src/Features/Authentication/AuthenticationController.mjs')
    const { default: AuthorizationMiddleware } =
      await import('../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs')

    const { requireAiEnabled } = await import('./AiAssistPreference.mjs')
    const { default: GlobalProviderController, sendCreditError } = await import('./AiAssistGlobalProviderController.mjs')
    const { default: SessionManager } = await import('../../../../app/src/Features/Authentication/SessionManager.mjs')
    // Check before allocating a run or reserving credits. History, stop and credits
    // remain available. Provider endpoints use a structured error, runs use text.
    function whenOpen(handler, { provider = false, unavailable, feature } = {}) {
      return expressify(async (req, res) => {
        req.aiRequestSignal = await control.requestSignal()
        if (!req.aiRequestSignal) {
          if (unavailable) {
            res.set('Cache-Control', 'private, no-store')
            return res.json(unavailable)
          }
          const code = 'aiRequestsClosed'
          const message = req.i18n.translate('ai_assist_error_no_provider')
          return res.status(503).json({
            code,
            error: provider ? { code, message } : message,
          })
        }
        if (!feature) return handler(req, res)
        const userId = String(SessionManager.getLoggedInUserId(req.session) ?? '')
        const operation = feature === 'run' ? runFeature(req.body) : feature
        return registry.operation(userId, operation, req.aiRequestSignal, signal => {
          req.aiRequestSignal = signal
          return handler(req, res)
        })
      })
    }

    const { default: AdminAuthorizationHelper } = await import('../../../../app/src/Features/Helpers/AdminAuthorizationHelper.mjs')
    const admin = AuthorizationMiddleware.ensureUserIsSiteAdmin
    const { default: AuthorizationManager } = await import('../../../../app/src/Features/Authorization/AuthorizationManager.mjs')
    const requireSiteAdminJson = expressify(async (req, res, next) => {
      if (!SessionManager.isUserLoggedIn(req.session)) {
        return res.status(401).json({ error: 'Authentication required' })
      }
      const user = SessionManager.getSessionUser(req.session)
      // The session copy of isAdmin can outlive a demotion made outside the admin UI
      if (!AdminAuthorizationHelper.hasAdminAccess(user) ||
        !(await AuthorizationManager.promises.isUserSiteAdmin(user._id))) {
        return res.status(403).json({ error: 'Admin access required' })
      }
      return next()
    })
    if (!Settings.overleaf) {
      const setClosed = closed => expressify(async (req, res) => {
        await control.setRequestsClosed(closed)
        res.redirect('/admin#open-close-editor')
      })
      webRouter.post('/admin/close-ai', admin, setClosed(true))
      webRouter.post('/admin/open-ai', admin, setClosed(false))

      const { default: monitor } = await import('./AiAssistMonitorController.mjs')
      webRouter.get('/admin/ai/api/requests', requireSiteAdminJson, admin, expressify(monitor.list))
      webRouter.post('/admin/ai/api/requests/:requestId/stop', requireSiteAdminJson, admin, expressify(monitor.stop))
      webRouter.post('/admin/ai/api/requests/stop-all', requireSiteAdminJson, admin, expressify(monitor.stopAll))
    }
    webRouter.get('/admin/ai', AuthenticationController.requireLogin(), admin, expressify(GlobalProviderController.adminPage))
    webRouter.get('/admin/ai/api/config', requireSiteAdminJson, expressify(GlobalProviderController.getConfig))
    webRouter.put('/admin/ai/api/config', requireSiteAdminJson, expressify(GlobalProviderController.saveConfig))
    webRouter.get('/admin/ai/api/web-tools', requireSiteAdminJson, expressify(GlobalProviderController.getWebTools))
    webRouter.put('/admin/ai/api/web-tools', requireSiteAdminJson, expressify(GlobalProviderController.saveWebTools))
    webRouter.get('/admin/ai/api/credits', requireSiteAdminJson, expressify(GlobalProviderController.listCredits))
    webRouter.get('/admin/ai/api/credits/:userId/history', requireSiteAdminJson, expressify(GlobalProviderController.getUserCreditHistory))
    webRouter.post('/admin/ai/api/credits/:userId/adjust', requireSiteAdminJson, expressify(GlobalProviderController.adjustCredits))
    webRouter.get('/admin/ai/api/credit-requests', requireSiteAdminJson, expressify(GlobalProviderController.listCreditRequests))
    webRouter.post('/admin/ai/api/credit-requests/:requestId/approve', requireSiteAdminJson, expressify(GlobalProviderController.approveCreditRequest))
    webRouter.post('/admin/ai/api/credit-requests/:requestId/decline', requireSiteAdminJson, expressify(GlobalProviderController.declineCreditRequest))
    webRouter.get('/ai-assist/admin/provider', AuthenticationController.requireLogin(), admin, expressify(GlobalProviderController.legacyPage))
    webRouter.get('/ai-assist/admin/provider/config', AuthenticationController.requireLogin(), admin, expressify(GlobalProviderController.get))
    webRouter.put('/ai-assist/admin/provider/config', AuthenticationController.requireLogin(), admin, expressify(GlobalProviderController.save))
    const { getCredits, getCreditHistory } = await import('./AiAssistCredits.mjs')
    const { default: creditRequests } = await import('./AiAssistCreditRequests.mjs')
    webRouter.get('/ai-assist/credits', AuthenticationController.requireLogin(), expressify(async (req, res) => {
      const uid = String(SessionManager.getLoggedInUserId(req.session))
      const [credits, request] = await Promise.all([getCredits(uid), creditRequests.latestRequest(uid)])
      res.json({ ...credits, request })
    }))
    webRouter.get('/ai-assist/credits/history', AuthenticationController.requireLogin(), expressify(async (req, res) => {
      const uid = String(SessionManager.getLoggedInUserId(req.session))
      const limit = Number.parseInt(String(req.query?.limit ?? '50'), 10)
      res.json(await getCreditHistory(uid, { limit }))
    }))

    // Limits per user. Loaded here, not at import: the limiters connect to Redis.
    // A run is a long, paid model conversation; each provider call is one model
    // step of it, and a chat turn is a few of them, so those allow far more.
    const { default: RateLimiterMiddleware } =
      await import('../../../../app/src/Features/Security/RateLimiterMiddleware.mjs')
    const { RateLimiter } =
      await import('../../../../app/src/infrastructure/RateLimiter.mjs')
    const runLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-runs', { points: 20, duration: 60 })
    )
    const providerLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-providers', { points: 300, duration: 60 })
    )
    const faviconLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-favicon', { points: 240, duration: 60 })
    )
    const connectorIconLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-connector-icon', { points: 240, duration: 60 })
    )
    const connectorProbeLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-connector-probe', { points: 20, duration: 60 })
    )
    // Web tools run once per tool call of a fix; a page of them is many calls
    const webToolsLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-web-tools', { points: 300, duration: 60 })
    )
    // Connector changes start OAuth flows and outbound MCP connections
    const connectorWriteLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-connector-write', { points: 30, duration: 60 })
    )
    const languageLookupLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-language-lookup', { points: 60, duration: 60 })
    )
    const languageSaveLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-language-save', { points: 30, duration: 60 })
    )
    const chatWriteLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-chat-write', { points: 60, duration: 60 })
    )
    const creditRequestLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-credit-requests', { points: 5, duration: 3600 })
    )

    webRouter.post(
      '/ai-assist/credits/requests',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      creditRequestLimit,
      expressify(async (req, res) => {
        const uid = String(SessionManager.getLoggedInUserId(req.session))
        try {
          res.status(201).json({ request: await creditRequests.createRequest(uid, req.body?.reason) })
        } catch (err) {
          sendCreditError(res, err)
        }
      })
    )

    // 0. Provider requests (model list, connection test, in-page agent turns)
    // are made from the server so internal providers work behind a public domain.
    const { default: AiAssistProviderController } =
      await import('./AiAssistProviderController.mjs')

    webRouter.post(
      '/ai-assist/providers/models',
      AuthenticationController.requireLogin(),
      admin,
      providerLimit,
      whenOpen(AiAssistProviderController.listModels, { provider: true, feature: 'models' })
    )

    webRouter.post(
      '/ai-assist/providers/test',
      AuthenticationController.requireLogin(),
      admin,
      providerLimit,
      whenOpen(AiAssistProviderController.test, { provider: true, feature: 'test' })
    )

    webRouter.post(
      '/ai-assist/providers/test/primary',
      AuthenticationController.requireLogin(),
      admin,
      providerLimit,
      whenOpen(AiAssistProviderController.testPrimary, { provider: true, feature: 'test' })
    )

    webRouter.post(
      '/ai-assist/providers/test/fast',
      AuthenticationController.requireLogin(),
      admin,
      providerLimit,
      whenOpen(AiAssistProviderController.testFast, { provider: true, feature: 'test' })
    )

    webRouter.post(
      '/ai-assist/providers/chat',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      providerLimit,
      whenOpen(AiAssistProviderController.chat, { provider: true, feature: 'chat' })
    )

    // Text only: the AI inside the editor, which never gets tools
    webRouter.post(
      '/ai-assist/providers/editor',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      providerLimit,
      whenOpen(AiAssistProviderController.editorText, { provider: true, feature: 'completion' })
    )

    if (Settings.aiAssist?.webToolsEnabled) {
      webRouter.post(
        '/ai-assist/web-search/test',
        AuthenticationController.requireLogin(),
        admin,
        providerLimit,
        whenOpen(AiAssistProviderController.testWebSearch, { provider: true, feature: 'web_search' })
      )

      // Site icons for web result rows, fetched here because most sites only
      // name theirs in the home page's HTML.
      const { default: AiAssistFavicon } = await import('./AiAssistFavicon.mjs')
      webRouter.get(
        '/ai-assist/favicon',
        AuthenticationController.requireLogin(),
      requireAiEnabled,
        faviconLimit,
        expressify(AiAssistFavicon.serve)
      )

      // web_search / web_fetch for the compile-log fix, which runs in the page
      const { default: AiAssistWebToolsController } =
        await import('./AiAssistWebToolsController.mjs')
      webRouter.get(
        '/ai-assist/projects/:Project_id/web-tools/search-availability',
        AuthenticationController.requireLogin(),
        requireAiEnabled,
        AuthorizationMiddleware.ensureUserCanReadProject,
        webToolsLimit,
        whenOpen(AiAssistWebToolsController.searchAvailability, {
          feature: 'models',
          unavailable: { available: false },
        })
      )
      webRouter.post(
        '/ai-assist/projects/:Project_id/web-tools',
        AuthenticationController.requireLogin(),
      requireAiEnabled,
        AuthorizationMiddleware.ensureUserCanReadProject,
        webToolsLimit,
        whenOpen(AiAssistWebToolsController.specs, { feature: 'models' })
      )
      webRouter.post(
        '/ai-assist/projects/:Project_id/web-tools/:name',
        AuthenticationController.requireLogin(),
      requireAiEnabled,
        AuthorizationMiddleware.ensureUserCanReadProject,
        webToolsLimit,
        whenOpen(AiAssistWebToolsController.execute, { feature: 'web_search' })
      )
    }

    // 1. Primary project-scoped routes with strict authorization. Everyone who
    // can open the project may run the chat. The run of a Reviewer or a viewer
    // has no tool that edits the project (reviewOnly, viewOnly), and the
    // gateway checks every write.
    webRouter.post(
      '/ai-assist/projects/:Project_id/runs',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      runLimit,
      whenOpen(AiAssistRunController.createRun, { feature: 'run' })
    )

    webRouter.get(
      '/ai-assist/projects/:Project_id/runs/:runId/stream',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      expressify(AiAssistRunController.streamRun)
    )

    webRouter.post(
      '/ai-assist/projects/:Project_id/runs/:runId/stop',
      AuthenticationController.requireLogin(),
      AuthorizationMiddleware.ensureUserCanReadProject,
      expressify(AiAssistRunController.stopRun)
    )

    webRouter.post(
      '/ai-assist/projects/:Project_id/runs/:runId/approve',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      whenOpen(AiAssistRunController.approve)
    )

    // A message typed while the run is still going: injected into the live run
    // rather than starting a second one.
    webRouter.post(
      '/ai-assist/projects/:Project_id/runs/:runId/message',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      chatWriteLimit,
      whenOpen(AiAssistRunController.queueMessage)
    )

    // Takes such a message back before the run has read it
    webRouter.delete(
      '/ai-assist/projects/:Project_id/runs/:runId/message/:messageId',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      expressify(AiAssistRunController.unqueueMessage)
    )

    // Has the run answer such a message now, cutting short the reply it is
    // streaming
    webRouter.post(
      '/ai-assist/projects/:Project_id/runs/:runId/message/:messageId/now',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      whenOpen(AiAssistRunController.sendQueuedNow)
    )

    webRouter.post(
      '/ai-assist/projects/:Project_id/runs/:runId/mode',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      expressify(AiAssistRunController.setMode)
    )

    // The editor reports the outcome of a compile the run asked it to do.
    webRouter.post(
      '/ai-assist/projects/:Project_id/runs/:runId/compile',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      expressify(AiAssistRunController.compileResult)
    )

    // Chat history: one JSON file per conversation, scoped to the logged-in user.
    const { default: AiAssistChatHistoryController } =
      await import('./AiAssistChatHistoryController.mjs')

    webRouter.get(
      '/ai-assist/projects/:Project_id/chats',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      expressify(AiAssistChatHistoryController.list)
    )

    webRouter.get(
      '/ai-assist/projects/:Project_id/chats/:chatId',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      expressify(AiAssistChatHistoryController.get)
    )

    webRouter.put(
      '/ai-assist/projects/:Project_id/chats/:chatId',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      chatWriteLimit,
      expressify(AiAssistChatHistoryController.save)
    )

    webRouter.delete(
      '/ai-assist/projects/:Project_id/chats/:chatId',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      chatWriteLimit,
      expressify(AiAssistChatHistoryController.delete)
    )

    webRouter.patch(
      '/ai-assist/projects/:Project_id/chats/:chatId',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      chatWriteLimit,
      expressify(AiAssistChatHistoryController.rename)
    )

    webRouter.post(
      '/ai-assist/projects/:Project_id/chats/:chatId/generate-title',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      providerLimit,
      expressify(AiAssistChatHistoryController.generateTitle)
    )

    // Checkpoint & rewind endpoints
    const { default: AiAssistCheckpointController } =
      await import('./AiAssistCheckpointController.mjs')

    webRouter.post(
      '/ai-assist/projects/:Project_id/chats/:chatId/rewind/check',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      expressify(AiAssistCheckpointController.check)
    )

    webRouter.post(
      '/ai-assist/projects/:Project_id/chats/:chatId/rewind',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanWriteProjectContent,
      expressify(AiAssistCheckpointController.rewind)
    )

    // Copies a chat's checkpoints to a forked chat so its code can be rewound
    webRouter.post(
      '/ai-assist/projects/:Project_id/chats/:chatId/checkpoints/fork',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanWriteProjectContent,
      chatWriteLimit,
      expressify(AiAssistCheckpointController.fork)
    )

    // Language suggestions' results, shared by a project's collaborators
    const { default: AiAssistLanguageCheckController } =
      await import('./AiAssistLanguageCheckController.mjs')

    webRouter.post(
      '/ai-assist/projects/:Project_id/language-checks/lookup',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanReadProject,
      languageLookupLimit,
      expressify(AiAssistLanguageCheckController.lookup)
    )

    webRouter.post(
      '/ai-assist/projects/:Project_id/language-checks',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      AuthorizationMiddleware.ensureUserCanWriteProjectContent,
      languageSaveLimit,
      expressify(AiAssistLanguageCheckController.save)
    )

    // Composer preferences (effort level, thinking switch), per user.
    const { default: AiAssistPreferencesController } =
      await import('./AiAssistPreferencesController.mjs')

    webRouter.get(
      '/ai-assist/preferences',
      AuthenticationController.requireLogin(),
      expressify(AiAssistPreferencesController.get)
    )

    // User AI provider and web search settings (encrypted at rest on server)
    const { default: AiAssistUserSettingsController } =
      await import('./AiAssistUserSettingsController.mjs')

    const settingsLimit = RateLimiterMiddleware.rateLimit(
      new RateLimiter('ai-assist-user-settings', { points: 60, duration: 60 })
    )

    webRouter.put(
      '/ai-assist/preferences',
      AuthenticationController.requireLogin(),
      settingsLimit,
      expressify(AiAssistPreferencesController.save)
    )

    webRouter.get(
      '/ai-assist/settings',
      AuthenticationController.requireLogin(),
      whenOpen(AiAssistUserSettingsController.get, {
        feature: 'models',
        unavailable: { provider: null, fastProvider: null, editorProvider: null },
      })
    )

    webRouter.put(
      '/ai-assist/settings',
      AuthenticationController.requireLogin(),
      settingsLimit,
      expressify(AiAssistUserSettingsController.save)
    )

    if (Settings.aiAssist?.enabled) {
      const { default: ConnectorController } =
        await import('./connectors/ConnectorController.mjs')
      const { connectorRefusal } = await import('./connectors/ConnectorAccess.mjs')
      const requireConnectorAccess = expressify(async (req, res, next) => {
        const refusal = await connectorRefusal(req.user?._id)
        if (refusal) return res.status(403).json(refusal)
        next()
      })

      webRouter.get(
        '/ai-assist/connectors',
        AuthenticationController.requireLogin(),
        expressify(ConnectorController.list)
      )

      webRouter.post(
        '/ai-assist/connectors/probe',
        AuthenticationController.requireLogin(),
        requireConnectorAccess,
        connectorProbeLimit,
        expressify(ConnectorController.probe)
      )

      webRouter.post(
        '/ai-assist/connectors',
        AuthenticationController.requireLogin(),
        requireConnectorAccess,
        connectorWriteLimit,
        expressify(ConnectorController.create)
      )

      webRouter.post(
        '/ai-assist/connectors/import',
        AuthenticationController.requireLogin(),
        requireConnectorAccess,
        connectorWriteLimit,
        expressify(ConnectorController.import)
      )

      webRouter.patch(
        '/ai-assist/connectors/:id',
        AuthenticationController.requireLogin(),
        requireConnectorAccess,
        connectorWriteLimit,
        expressify(ConnectorController.update)
      )

      webRouter.delete(
        '/ai-assist/connectors/:id',
        AuthenticationController.requireLogin(),
        connectorWriteLimit,
        expressify(ConnectorController.remove)
      )

      webRouter.post(
        '/ai-assist/connectors/:id/authorize',
        AuthenticationController.requireLogin(),
        requireConnectorAccess,
        connectorWriteLimit,
        expressify(ConnectorController.authorize)
      )

      webRouter.post(
        '/ai-assist/connectors/:id/refresh',
        AuthenticationController.requireLogin(),
        requireConnectorAccess,
        connectorWriteLimit,
        expressify(ConnectorController.refresh)
      )

      webRouter.post(
        '/ai-assist/connectors/:id/disconnect',
        AuthenticationController.requireLogin(),
        expressify(ConnectorController.disconnect)
      )

      webRouter.get(
        '/ai-assist/connectors/oauth/client-metadata.json',
        ConnectorController.clientMetadata
      )

      webRouter.get(
        '/ai-assist/connectors/:connectorId/icon',
        AuthenticationController.requireLogin(),
        requireConnectorAccess,
        connectorIconLimit,
        expressify(ConnectorController.icon)
      )
    }

    // 2. Legacy fallback routes (controller performs inline authorization check)
    webRouter.get(
      '/ai-assist/runs/:runId/stream',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      expressify(AiAssistRunController.streamRun)
    )

    webRouter.post(
      '/ai-assist/runs/:runId/stop',
      AuthenticationController.requireLogin(),
      expressify(AiAssistRunController.stopRun)
    )

    webRouter.post(
      '/ai-assist/runs/:runId/approve',
      AuthenticationController.requireLogin(),
      requireAiEnabled,
      whenOpen(AiAssistRunController.approve)
    )
  },
}
