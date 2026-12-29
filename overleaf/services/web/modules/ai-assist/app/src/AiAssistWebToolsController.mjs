import { replaySearch, SearchReceiptError } from './web-fetch/search-receipt.mjs'
import { getAdminFeatureOverrides } from '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'
import { TURNED_OFF_BY_ADMIN } from './AiAssistCapabilities.mjs'
import logger from '@overleaf/logger'
import './ModuleSettings.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import {
  AiAssistWebTools,
  PREFETCH_RESULTS,
  WEB_TOOL_NAMES,
} from './AiAssistWebTools.mjs'
import { renderToolResult } from './AiAssistToolRender.mjs'
import { resolveWebSearchSettings } from './AiAssistWebSettings.mjs'
import globalProviderStore from './AiAssistGlobalProviderStore.mjs'
import {
  isUpstreamAiSearchSupported,
  upstreamAiSearchCacheIdentity,
} from './web-fetch/upstream-ai-search.mjs'

// Earlier web calls of one fix run; a fix is capped far below this
const MAX_KNOWN_CALLS = 50

function pickResultFields(result) {
  if (!result || typeof result !== 'object') return result
  const picked = {}
  for (const key of [
    'error',
    'source',
    'url',
    'title',
    'snippet',
    'published',
    'page',
    'totalPages',
    'liveSearchFailed',
  ]) {
    if (result[key] !== undefined) picked[key] = result[key]
  }
  if (Array.isArray(result.results)) {
    picked.results = result.results.map(r => pickResultFields(r))
  }
  return picked
}

function knownCallsFrom(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      call =>
        call &&
        typeof call === 'object' &&
        WEB_TOOL_NAMES.has(call.name) &&
        call.result &&
        typeof call.result === 'object'
    )
    .slice(-MAX_KNOWN_CALLS)
    .map(call => ({
      name: call.name,
      args: call.args ?? {},
      result: pickResultFields(call.result),
    }))
}

/**
 * web_search and web_fetch for runs that execute in the browser (the
 * compile-log fix). The chat's server runs call AiAssistWebTools directly.
 */
export class AiAssistWebToolsController {
  constructor({
    providerStore = globalProviderStore,
    webToolsFactory = (
      settings,
      { userId, contextWindow, upstreamProvider, upstreamProviders } = {},
    ) =>
      new AiAssistWebTools(settings, {
        cacheOwner: userId,
        userId: userId ?? '',
        contextWindow,
        upstreamProvider,
        upstreamProviders,
        prefetch: PREFETCH_RESULTS,
      }),
  } = {}) {
    this.providerStore = providerStore
    this.webToolsFactory = webToolsFactory
  }

  async _tools(req, res, { availabilityOnly = false } = {}) {
    const loggedIn = SessionManager.getLoggedInUserId(req.session)
    const userId =
      loggedIn && /^[0-9a-f]{24}$/i.test(String(loggedIn))
        ? String(loggedIn)
        : null
    let settings
    try {
      settings = await resolveWebSearchSettings(req.body?.webSearchSettings, this.providerStore)
    } catch (err) {
      res.status(503).json({ error: 'Web tool configuration is unavailable.' })
      return null
    }
    if (!settings) {
      if (availabilityOnly) res.json({ available: false })
      else res.status(403).json({ error: 'Web search is turned off.' })
      return null
    }
    const contextWindow =
      Number(req.body?.contextWindow) > 0
        ? Number(req.body.contextWindow)
        : undefined
    const switches = await getAdminFeatureOverrides(userId)
    if (switches.webTools === false) {
      if (availabilityOnly) res.json({ available: false })
      else res.status(403).json({ error: TURNED_OFF_BY_ADMIN })
      return null
    }
    const maxUpstreams = []
    if (typeof this.providerStore?.getInternal === 'function') {
      const [primary, fast] = await Promise.all([
        this.providerStore.getInternal({ fast: false }).catch(() => null),
        this.providerStore.getInternal({ fast: true, strictFast: true }).catch(() => null),
      ])
      const seen = new Set()
      for (const candidate of [primary, fast]) {
        if (!isUpstreamAiSearchSupported(candidate)) continue
        const idKey = JSON.stringify(upstreamAiSearchCacheIdentity(candidate))
        if (seen.has(idKey)) continue
        seen.add(idKey)
        maxUpstreams.push(candidate)
      }
    }
    return this.webToolsFactory(settings, {
      userId,
      contextWindow,
      ...(maxUpstreams.length > 0 ? { upstreamProvider: maxUpstreams[0] } : {}),
      ...(maxUpstreams.length > 1 ? { upstreamProviders: maxUpstreams } : {}),
    })
  }

  // Reading the composer menu must not start a fix turn or run a search.
  searchAvailability = async (req, res) => {
    res.set?.('Cache-Control', 'private, no-store')
    const tools = await this._tools(req, res, { availabilityOnly: true })
    if (tools) res.json({ available: tools.getToolSpecs().some(spec => spec.name === 'web_search') })
  }

  specs = async (req, res) => {
    const tools = await this._tools(req, res)
    if (!tools) return
    res.json({ specs: tools.getToolSpecs() })
  }

  execute = async (req, res) => {
    const name = req.params.name
    if (!WEB_TOOL_NAMES.has(name)) {
      return res.status(404).json({ error: 'Unknown web tool.' })
    }
    const tools = await this._tools(req, res)
    if (!tools) return
    tools.rememberSources?.([
      { role: 'assistant', toolCalls: knownCallsFrom(req.body?.knownCalls) },
    ])
    const controller = new AbortController()
    req.on?.('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    try {
      const args =
        req.body?.args && typeof req.body.args === 'object' ? req.body.args : {}
      const result = await tools.execute(name, args, {
        ...(name === 'web_search' && {
          replay: run => replaySearch({
            userId: tools.userId, projectId: req.params.Project_id, requestId: req.body?.requestId,
            query: args.query, source: args.source,
          }, run),
        }),
        signal: req.aiRequestSignal
          ? AbortSignal.any([controller.signal, req.aiRequestSignal])
          : controller.signal,
        source: 'suggest-fix',
      })
      res.json({ result, text: renderToolResult(name, result) })
    } catch (err) {
      if (err instanceof SearchReceiptError) return res.status(err.status).json({ error: err.message })
      logger.warn({ err, name }, '[AiAssist] Web tool failed')
      res.status(500).json({ error: 'The web request failed.' })
    }
  }
}

export default new AiAssistWebToolsController()
