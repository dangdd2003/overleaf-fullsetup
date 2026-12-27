import globalProviderStore from './AiAssistGlobalProviderStore.mjs'
import registry from './AiAssistRequestRegistry.mjs'
import { MAX_OUTPUT_TOKENS } from './AiAssistMeteredProvider.mjs'
import { createRequestClientFactory } from './AiAssistRequestClient.mjs'
import { getCredits as defaultGetCredits } from './AiAssistCredits.mjs'
import { getAdminFeatureOverrides } from '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'
import { resolveRunCapabilities } from './AiAssistCapabilities.mjs'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import './ModuleSettings.mjs'
import {
  REASONING_EFFORTS,
  createProviderClient,
  normalizeProviderBaseUrl,
  validateSafeProviderBaseUrl,
} from './AiAssistProviders.mjs'
import { ProviderError } from './AiAssistErrors.mjs'
import { adminErrorMessage } from './connectors/ConnectorCrypto.mjs'
import defaultUserSettingsStore, {
  MASKED_SECRET,
  canReuseStoredProviderSecret,
} from './AiAssistUserSettingsStore.mjs'
import { streamWithRetry } from './AiAssistRetry.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import {
  bindStoredWebSearchCredentials,
  normalizeWebSearchSettings,
  testWebSearch,
} from './AiAssistWebTools.mjs'
import {
  hasImages,
  imageProblem,
  imageStats,
  isImageRejection,
} from './AiAssistImages.mjs'

/**
 * Every request to an LLM provider leaves from this server, never from the
 * browser. Providers commonly live on a private network (Ollama on the LAN,
 * an internal gateway), which a page served from a public HTTPS domain cannot
 * reach: mixed content, Private Network Access and CORS all block it.
 */

/** What the page shows in place of a stored API key it must not see again. */

function errorPayload(err) {
  return {
    code:
      err?.code && typeof err.code === 'string' ? err.code : 'providerError',
    message: err?.message || 'The provider request failed.',
    ...(err?.hint ? { hint: err.hint } : {}),
  }
}

function settingsErrorPayload(req, err) {
  const message = err?.i18nKey && req.i18n
    ? req.i18n.translate(err.i18nKey, err.i18nValues)
    : adminErrorMessage(req, err)
  return { ...errorPayload(err), message }
}

function sendMissingProviderSettings(res) {
  return res.status(400).json({
    error: errorPayload(
      new ProviderError('Missing providerSettings', {
        code: 'invalidProviderSettings',
        status: 400,
      })
    ),
  })
}

const TEST_MAX_TOKENS = 64
const TEST_TIMEOUT_MS = 30000

function httpStatusFor(err) {
  if (err?.code === 'aiCreditsExhausted' || err?.status === 402) {
    return 402
  }
  if (
    err?.code === 'invalidProviderSettings' ||
    err?.code === 'invalidProviderUrl' ||
    err?.code === 'restrictedProviderUrl' ||
    err?.code === 'invalidWebSearchSettings' ||
    err?.code === 'providerKeyMismatch' ||
    // Not a 5xx: a proxy such as Cloudflare replaces the body of a 502, and
    // the admin has to read that the key must be entered again
    err?.code === 'SECRET_UNAVAILABLE' ||
    err?.code === 'SECRET_NOT_CONFIGURED'
  ) {
    return 400
  }
  // Upstream auth failures must not surface as 401/403 from Overleaf itself.
  return 502
}

function abortOnDisconnect(req, res) {
  const controller = new AbortController()
  const onClose = () => {
    if (!res.writableEnded) controller.abort()
  }
  res.on?.('close', onClose)
  return {
    controller,
    signal: req.aiRequestSignal
      ? AbortSignal.any([controller.signal, req.aiRequestSignal])
      : controller.signal,
  }
}

/** What the editor's text-only route passes on: no tool calls, no thinking. */
const EDITOR_CHUNKS = new Set(['text', 'stop'])
const EDITOR_FEATURES = new Set(['completion', 'language', 'writing', 'texgpt', 'equation', 'table'])

// Editor completions are short and shown inline: their limits are tight
const EDITOR_MAX_TOKENS = 4096
const EDITOR_CONNECT_MS = 20000
const EDITOR_IDLE_MS = 30000
const EDITOR_TOTAL_MS = 90000
const EDITOR_MAX_CONCURRENT = 4
// Chat panel and Error Assist streams: a few tabs, never a fan-out
const CHAT_MAX_CONCURRENT = 4

// Streams in progress, per user, in this process
const editorStreamsByUser = new Map()
const chatStreamsByUser = new Map()

/** A slot for one stream, or null when the user already has the maximum. */
function acquireStream(streamsByUser, max, userId) {
  const key = userId || ''
  const count = streamsByUser.get(key) ?? 0
  if (count >= max) return null
  streamsByUser.set(key, count + 1)
  return () => {
    const left = (streamsByUser.get(key) ?? 1) - 1
    if (left > 0) streamsByUser.set(key, left)
    else streamsByUser.delete(key)
  }
}

// The retry policies a page may ask the relay for; anything else gets the default
const RELAY_RETRY_POLICIES = new Set(['interactive', 'background', 'inline'])

/** Starts an NDJSON response; returns the line writer. */
function openNdjson(res) {
  res.status(200)
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders?.()
  return chunk => {
    if (!res.writableEnded) res.write(`${JSON.stringify(chunk)}\n`)
  }
}

export class AiAssistProviderController {
  constructor({
    clientFactory = createProviderClient,
    webSearchTester = testWebSearch,
    userSettingsStore = defaultUserSettingsStore,
    providerStore = globalProviderStore,
    creditService = { getCredits: defaultGetCredits },
  } = {}) {
    this.createAdminTransport = clientFactory
    this.createRequestClient = createRequestClientFactory(clientFactory)
    this.webSearchTester = webSearchTester
    this.userSettingsStore = userSettingsStore
    this.providerStore = providerStore
    this.creditService = creditService
  }

  async _resolveProviderSettings(req, { forceSlot } = {}) {
    const slot = forceSlot ?? (req?.body?.slot === 'fast' ? 'fast' : 'primary')
    const secretSlot =
      req?.body?.secretSlot === 'primary'
        ? 'primary'
        : req?.body?.secretSlot === 'fast'
          ? 'fast'
          : slot
    const draft = req?.body?.useDraft === true ? req?.body?.providerSettings : null
    if (draft && typeof draft === 'object') {
      if (!draft.type || typeof draft.type !== 'string') {
        throw new ProviderError('Select a provider type first.', {
          code: 'invalidProviderSettings',
          status: 400,
        })
      }
      const baseUrl = normalizeProviderBaseUrl(draft.type, draft.baseUrl || '')
      validateSafeProviderBaseUrl(baseUrl)
      let apiKey = typeof draft.apiKey === 'string' ? draft.apiKey.trim() : ''
      if (apiKey === MASKED_SECRET) {
        const stored = await this.providerStore.getInternal({
          fast: secretSlot === 'fast',
        })
        if (!canReuseStoredProviderSecret({ ...draft, baseUrl }, stored)) {
          throw new ProviderError(
            'Enter a new API key when changing provider or endpoint.',
            { code: 'invalidProviderSettings', status: 400 }
          )
        }
        apiKey = stored?.apiKey || ''
      }
      return {
        ...draft,
        baseUrl,
        apiKey,
        model: typeof draft.model === 'string' ? draft.model.trim() : '',
      }
    }
    return this.providerStore.getInternal({ fast: slot === 'fast' })
  }

  /** One small search through every configured provider, or only through `provider`. */
  testWebSearch = async (req, res) => {
    let settings
    try {
      const draft = req.body?.webSearchSettings
      const clientSettings = draft == null
        ? await this.providerStore.getInternalWebSearch()
        : await this.providerStore.resolveWebSearchDraft(draft)

      if (
        (!clientSettings || clientSettings.sourceMode === 'server') &&
        Settings.aiAssist?.serverWebSearch?.enabled
      ) {
        settings = Settings.aiAssist.serverWebSearch
      } else if (clientSettings?.sourceMode === 'server') {
        throw new ProviderError('Server web search is not enabled.', {
          code: 'serverWebSearchDisabled',
          status: 400,
        })
      } else {
        settings = normalizeWebSearchSettings(clientSettings, {
          allowConfiguredOnly: true,
        })
      }
      if (!settings) {
        throw new ProviderError('No web search providers are configured.', {
          code: 'invalidWebSearchSettings',
          status: 400,
        })
      }
    } catch (err) {
      return res.status(400).json({ error: settingsErrorPayload(req, err) })
    }
    const { controller, signal } = abortOnDisconnect(req, res)
    try {
      const outcome = await this.webSearchTester(settings, {
        signal,
        only: req.body?.provider,
      })
      res.json(outcome)
    } catch (err) {
      if (controller.signal.aborted) return
      logger.debug({ type: settings.type }, '[AiAssist] web search test failed')
      res.status(httpStatusFor(err)).json({ error: { code: 'webSearchTestFailed', message: 'The web search test failed.' } })
    }
  }

  listModels = async (req, res) => {
    let providerSettings
    try {
      providerSettings = await this._resolveProviderSettings(req)
    } catch (err) {
      return res
        .status(httpStatusFor(err))
        .json({ error: settingsErrorPayload(req, err) })
    }
    if (!providerSettings) return sendMissingProviderSettings(res)
    const { controller, signal } = abortOnDisconnect(req, res)
    try {
      const client = this.createAdminTransport(providerSettings)
      const models = await client.listModels({ signal })
      res.json({ models })
    } catch (err) {
      if (controller.signal.aborted) return
      logger.debug(
        { err, type: providerSettings.type },
        '[AiAssist] listing models failed'
      )
      res.status(httpStatusFor(err)).json({ error: errorPayload(err) })
    }
  }

  async _runConnectionTest(req, res, { forceSlot } = {}) {
    const slot = forceSlot ?? (req?.body?.slot === 'fast' ? 'fast' : 'primary')
    let providerSettings
    try {
      providerSettings = await this._resolveProviderSettings(req, {
        forceSlot: slot,
      })
    } catch (err) {
      return res
        .status(httpStatusFor(err))
        .json({ error: settingsErrorPayload(req, err) })
    }
    if (!providerSettings) return sendMissingProviderSettings(res)
    if (
      !providerSettings.model ||
      typeof providerSettings.model !== 'string' ||
      !providerSettings.model.trim()
    ) {
      return res.status(400).json({
        error: errorPayload(
          new ProviderError('A model ID is required to test the connection.', {
            code: 'invalidProviderSettings',
            status: 400,
          })
        ),
      })
    }

    const { controller, signal } = abortOnDisconnect(req, res)
    const timeoutController = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      timeoutController.abort()
    }, TEST_TIMEOUT_MS)
    timer.unref?.()
    const combinedSignal = AbortSignal.any([
      signal,
      timeoutController.signal,
    ])
    const startedAt = Date.now()
    try {
      // Admin diagnostics are not personal AI usage.
      const client = this.createAdminTransport({
        ...providerSettings,
        connectTimeoutMs: TEST_TIMEOUT_MS,
        streamIdleTimeoutMs: TEST_TIMEOUT_MS,
      })

      let ttftMs = null
      let receivedContent = false
      for await (const chunk of client.streamChat({
        system: 'Reply with ok.',
        messages: [{ role: 'user', content: 'ok' }],
        maxTokens: TEST_MAX_TOKENS,
        tools: [],
        signal: combinedSignal,
      })) {
        const isContent =
          (chunk?.type === 'text' || chunk?.type === 'thinking') &&
          typeof chunk.text === 'string' &&
          chunk.text.length > 0
        if (isContent) {
          ttftMs = Date.now() - startedAt
          receivedContent = true
          break
        }
      }
      if (!receivedContent) {
        throw new ProviderError(
          'The model responded without returning any text.',
          { code: 'providerEmptyResponse', status: 502 }
        )
      }
      res.json({
        ok: true,
        slot,
        model: providerSettings.model,
        latencyMs: Date.now() - startedAt,
        ttftMs,
      })
    } catch (err) {
      if (controller.signal.aborted) return
      if (timedOut) {
        return res.status(502).json({
          error: errorPayload(
            new ProviderError('Connection test timed out after 30 seconds.', {
              code: 'providerTimeout',
              status: 502,
            })
          ),
        })
      }
      logger.debug(
        { err, type: providerSettings.type, slot },
        '[AiAssist] provider test failed'
      )
      res.status(httpStatusFor(err)).json({ error: errorPayload(err) })
    } finally {
      clearTimeout(timer)
    }
  }

  test = (req, res) => this._runConnectionTest(req, res)

  testPrimary = (req, res) =>
    this._runConnectionTest(req, res, { forceSlot: 'primary' })

  testFast = (req, res) =>
    this._runConnectionTest(req, res, { forceSlot: 'fast' })

  /**
   * Streams one model turn as newline-delimited JSON chunks. The agent loop
   * and its editor tools stay in the page; only the provider call moves here.
   * Used by the chat panel and Error Assist, the two features with tools.
   */
  chat = (req, res) => this.relayChat(req, res, { tools: true })

  /**
   * The same for the AI inside the editor (completion, language suggestions,
   * writing tools, TeXGPT, the table and equation generators): text in, text
   * out. Tools are refused, and any tool call or thinking the model sends is
   * dropped, so text in the document can never make one of these features
   * act beyond the editor, whatever it asks the model to do.
   */
  editorText = (req, res) =>
    this.relayChat(req, res, { tools: false, editor: true })

  relayChat = async (req, res, { tools: toolsAllowed, editor = false }) => {
    const userId = req.session ? SessionManager.getLoggedInUserId(req.session) : null
    const modelOverride = req.body?.modelOverride
    if (modelOverride !== undefined && modelOverride !== 'fast' && modelOverride !== 'advanced') {
      return res.status(400).json({
        error: { code: 'invalidRequest', message: 'Invalid model override' },
      })
    }
    const feature = req.body?.editorFeature === undefined ? 'completion' : req.body.editorFeature
    if (editor && !EDITOR_FEATURES.has(feature)) {
      return res.status(400).json({
        error: { code: 'invalidRequest', message: 'Invalid editor feature' },
      })
    }
    if (editor) registry.editorFeature(feature)
    // The page may request a role, never a model ID, endpoint or capacity.
    const advancedPreferred = modelOverride !== 'fast' && (
      editor
        ? feature !== 'completion' && (feature !== 'language' || req.body?.chatModel === 'advanced')
        : true
    )
    const fast = modelOverride === 'fast' || (editor
      ? feature === 'completion' ||
        (feature === 'language' && req.body?.chatModel !== 'advanced')
      : false)
    let primarySettings = await this.providerStore.getInternal({
      fast,
      strictFast: fast && (editor || modelOverride === 'fast'),
    })
    // Advanced requests can still run when only Fast is configured.
    let fallbackFrom = null
    if (!fast && !primarySettings) {
      primarySettings = await this.providerStore.getInternal({ fast: true, strictFast: true })
      if (primarySettings && advancedPreferred) {
        fallbackFrom = 'advanced'
      }
    }
    if (!primarySettings) {
      return sendMissingProviderSettings(res)
    }

    const requested = req.body?.providerSettings
    let effectiveSettings = primarySettings
    if (editor) {
      if (primarySettings.type === 'openai') {
        const effort = requested?.reasoningEffort
        if (effort === 'none' || effort === 'low') {
          effectiveSettings = { ...primarySettings, reasoningEffort: effort }
        }
      } else if (requested?.thinking === false) {
        effectiveSettings = { ...primarySettings, thinking: false }
      }
    } else {
      const allowed = REASONING_EFFORTS[primarySettings.type]
      const rawEffort = req.body?.reasoningEffort ?? requested?.reasoningEffort
      const rawThinking = req.body?.thinking ?? requested?.thinking
      const reasoningEffort =
        Array.isArray(allowed) &&
        typeof rawEffort === 'string' &&
        allowed.includes(rawEffort)
          ? rawEffort
          : undefined
      const thinking = typeof rawThinking === 'boolean' ? rawThinking : undefined
      if (reasoningEffort !== undefined || thinking !== undefined) {
        effectiveSettings = {
          ...primarySettings,
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          ...(thinking !== undefined ? { thinking } : {}),
        }
      }
    }

    const request = req.body?.request
    if (
      !request ||
      typeof request !== 'object' ||
      !Array.isArray(request.messages)
    ) {
      return res.status(400).json({
        error: { code: 'invalidRequest', message: 'Missing chat request' },
      })
    }
    const maxBytes = Settings.aiAssist?.maxTranscriptBytes ?? 32 * 1024 * 1024
    if (Buffer.byteLength(JSON.stringify(request.messages)) > maxBytes) {
      return res.status(400).json({
        error: {
          code: 'contextExhausted',
          message: 'Conversation is too large to send',
        },
      })
    }

    const problem = imageProblem(request.messages)
    if (problem) {
      return res.status(400).json({
        error: { code: 'invalidRequest', message: problem },
      })
    }
    const withImages = hasImages(request.messages)
    const tools = Array.isArray(request.tools) ? request.tools : []
    // The page offers tools; the site admin's switches decide which ones the
    // model sees
    const capabilities = resolveRunCapabilities({
      switches: tools.length > 0 ? await getAdminFeatureOverrides(userId) : {},
    })
    const permittedTools = tools.filter(tool => capabilities.permitsTool(tool?.name))
    const contextWindow =
      Number(primarySettings.contextWindow) > 0 ? Number(primarySettings.contextWindow) : undefined
    if (!toolsAllowed && tools.length > 0) {
      return res.status(400).json({
        error: {
          code: 'invalidRequest',
          message: 'Editor features cannot use tools',
        },
      })
    }

    if (userId) {
      const credits = await this.creditService.getCredits(userId)
      const remaining = credits?.remaining
      if (remaining !== null && (remaining ?? 0) <= 0) {
        return res.status(402).json({
          error: {
            code: 'aiCreditsExhausted',
            message: 'Your AI credits have been exhausted',
          },
          credits,
        })
      }
    }

    const releaseStream = editor
      ? acquireStream(editorStreamsByUser, EDITOR_MAX_CONCURRENT, userId)
      : acquireStream(chatStreamsByUser, CHAT_MAX_CONCURRENT, userId)
    if (!releaseStream) {
      return res.status(429).json({
        error: errorPayload(
          new ProviderError('Too many AI requests are running. Try again shortly.', {
            code: 'providerBusy',
            status: 429,
          })
        ),
      })
    }

    const { controller, signal } = abortOnDisconnect(req, res)
    // The editor's whole reply is bounded in time; the timer reports as a timeout
    let timedOut = false
    const totalTimer = editor
      ? setTimeout(() => {
          timedOut = true
          controller.abort()
        }, EDITOR_TOTAL_MS)
      : null
    res.setHeader('X-AI-Model-Slot', fast || fallbackFrom ? 'fast' : 'advanced')
    if (fallbackFrom) {
      res.setHeader('X-AI-Fallback-From', fallbackFrom)
    }
    const write = openNdjson(res)
    let emittedAny = false
    // The chat panel shows a status line while it waits; editor features run unseen
    const retryPolicy = RELAY_RETRY_POLICIES.has(req.body?.retryPolicy)
      ? req.body.retryPolicy
      : toolsAllowed
        ? 'interactive'
        : 'background'

    const tryStream = async settings => {
      const client = this.createRequestClient(
        editor
          ? {
              ...settings,
              connectTimeoutMs: EDITOR_CONNECT_MS,
              streamIdleTimeoutMs: EDITOR_IDLE_MS,
            }
          : settings,
        userId,
        editor ? 'editor' : 'chat',
        editor ? feature : 'chat'
      )
      const operationMax = editor ? Math.min(EDITOR_MAX_TOKENS, MAX_OUTPUT_TOKENS) : MAX_OUTPUT_TOKENS
      const configuredMax = Number.isSafeInteger(settings.maxOutputTokens) && settings.maxOutputTokens > 0 ? settings.maxOutputTokens : operationMax
      const requestedMax = Number.isSafeInteger(request.maxTokens) && request.maxTokens > 0 ? request.maxTokens : operationMax
      const maxTokens = Math.min(operationMax, configuredMax, requestedMax)
      // A failure is retried only while nothing has reached the page yet
      const relayed = streamWithRetry(
        async function* () {
          for await (const chunk of client.streamChat({
            system: typeof request.system === 'string' ? request.system : '',
            messages: request.messages,
            maxTokens,
            contextWindow,
            tools: toolsAllowed ? permittedTools : [],
            cacheHints: request.cacheHints,
            signal,
          })) {
            if (!toolsAllowed && !EDITOR_CHUNKS.has(chunk?.type)) continue
            yield chunk
          }
        },
        {
          policy: retryPolicy,
          signal,
          canRetry: () => !emittedAny,
          onRetry: event => write(event),
        }
      )
      for await (const chunk of relayed) {
        emittedAny = true
        write(chunk)
      }
    }

    try {
      await tryStream(effectiveSettings)
      write({ type: 'done' })
    } catch (err) {
      if (timedOut) {
        write({
          type: 'error',
          error: errorPayload(
            new ProviderError('The provider took too long to answer.', {
              code: 'providerTimeout',
            })
          ),
        })
      } else if (!controller.signal.aborted) {
        // A text-only model refusing the picture gets its own code: the
        // page tells the author to pick a vision model
        const error =
          withImages && isImageRejection(err)
            ? new ProviderError("This model can't read images.", {
                code: 'imageUnsupported',
                status: err.status,
              })
            : err
        logger.debug(
          {
            err,
            type: primarySettings.type,
            ...(withImages ? { images: imageStats(request.messages) } : {}),
          },
          '[AiAssist] provider chat failed'
        )
        // The reply is already a 200, so the provider's status goes in the line:
        // the page words a rate limit or an outage by it
        write({
          type: 'error',
          error: { ...errorPayload(error), status: error?.status },
        })
      }
    } finally {
      clearTimeout(totalTimer)
      releaseStream()
      if (!res.writableEnded) res.end()
    }
  }
}

export default new AiAssistProviderController()
