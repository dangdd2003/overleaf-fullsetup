import mongoose from 'mongoose'
import { createCapacityResolver } from './AiAssistModelCapacity.mjs'
import { seal, open } from './connectors/ConnectorCrypto.mjs'
import {
  MASKED_SECRET,
  canReuseStoredProviderSecret,
} from './AiAssistUserSettingsStore.mjs'
import {
  normalizeProviderBaseUrl,
  validateSafeProviderBaseUrl,
} from './AiAssistProviders.mjs'
import { normalizeWebSearchSettings } from './AiAssistWebTools.mjs'

const schema = new mongoose.Schema(
  {
    _id: { type: String, default: 'provider' },
    provider: { type: mongoose.Schema.Types.Mixed, default: null },
    fastProvider: { type: mongoose.Schema.Types.Mixed, default: null },
    webSearch: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { collection: 'aiAssistGlobalProvider', bufferCommands: false },
)
const Model =
  mongoose.models.AiAssistGlobalProvider ||
  mongoose.model('AiAssistGlobalProvider', schema)

const PRIMARY_KEY_CONTEXT = 'aiAssistGlobalProvider:provider:apiKey'
const FAST_KEY_CONTEXT = 'aiAssistGlobalProvider:fastProvider:apiKey'
const TYPES = new Set(['openai', 'anthropic', 'google', 'ollama'])

function positiveInt(value, name, max = 10000000) {
  if (value === '' || value == null) return null
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) {
    throw new Error(`Invalid ${name}`)
  }
  return n
}

function validateProviderInput(
  input,
  previous,
  cryptoContext,
  { allowFastModel = false } = {},
) {
  if (input === null) return null
  if (
    !input ||
    typeof input !== 'object' ||
    !TYPES.has(input.type) ||
    typeof input.model !== 'string' ||
    !input.model.trim()
  ) {
    throw new Error('A valid provider type and model are required')
  }
  const baseUrl = normalizeProviderBaseUrl(input.type, input.baseUrl || '')
  validateSafeProviderBaseUrl(baseUrl)

  let apiKey = null
  if (input.apiKey === MASKED_SECRET) {
    if (!canReuseStoredProviderSecret({ ...input, baseUrl }, previous)) {
      throw new Error(
        'Enter a new API key when changing provider or endpoint',
      )
    }
    apiKey = previous.apiKey || null
  } else if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    apiKey = seal(input.apiKey.trim(), cryptoContext)
  }

  const normalized = {
    type: input.type,
    baseUrl,
    apiKey,
    model: input.model.trim(),
    modelName:
      typeof input.modelName === 'string' ? input.modelName.trim() : '',
    contextWindow: positiveInt(input.contextWindow, 'context window'),
    maxOutputTokens: positiveInt(
      input.maxOutputTokens,
      'maximum output tokens',
      128000,
    ),
  }
  if (allowFastModel) {
    normalized.fastModel =
      typeof input.fastModel === 'string' ? input.fastModel.trim() : ''
    if (normalized.fastModel && normalized.fastModel !== normalized.model) {
      normalized.fastContextWindow = positiveInt(input.fastContextWindow, 'fast context window')
      normalized.fastMaxOutputTokens = positiveInt(input.fastMaxOutputTokens, 'fast maximum output tokens', 128000)
    }
  }
  return normalized
}

function maskForAdmin(provider) {
  if (!provider) return null
  return {
    ...provider,
    apiKey: provider.apiKey ? MASKED_SECRET : '',
    hasApiKey: Boolean(provider.apiKey),
  }
}

function publicProvider(provider) {
  if (!provider) return null
  const { type, model, modelName, contextWindow, maxOutputTokens } = provider
  return { type, model, modelName, contextWindow, maxOutputTokens, ...(provider.supportsImages === true && { supportsImages: true }) }
}

function resolveProvider(doc, fast, strictFast = false) {
  if (fast && doc?.fastProvider) {
    return { provider: doc.fastProvider, slot: 'fast', keyContext: FAST_KEY_CONTEXT }
  }

  const provider = doc?.provider
  if (!provider) return null
  if (fast && provider.fastModel) {
    return {
      slot: 'fast',
      keyContext: PRIMARY_KEY_CONTEXT,
      provider: {
        ...provider,
        model: provider.fastModel,
        modelName: provider.fastModel === provider.model ? provider.modelName : '',
        // Sharing a credential and endpoint does not share a model's limits.
        contextWindow: provider.fastModel === provider.model ? provider.contextWindow : provider.fastContextWindow,
        maxOutputTokens: provider.fastModel === provider.model ? provider.maxOutputTokens : provider.fastMaxOutputTokens,
      },
    }
  }
  if (fast && strictFast) return null
  return { provider, slot: 'main', keyContext: PRIMARY_KEY_CONTEXT }
}

// All header values are treated as secrets, not just well-known authorization headers.
function transformWebSearch(input, previous, mode) {
  if (input === null) return null
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid web search settings')
  const urls = obj => JSON.stringify(['type', 'baseUrl', 'baseUrls', 'serverUrls'].map(k => obj?.[k] ?? null))
  const visit = (value, old, path, reusable) => {
    if (Array.isArray(value)) return value.map((v, i) => visit(v, old?.[i], [...path, String(i)], reusable))
    if (!value || typeof value !== 'object') return value
    if (path.length === 0 || path.at(-2) === 'providers') reusable = reusable && urls(value) === urls(old)
    if (path.at(-2) === 'headers') reusable = reusable && value.key === old?.key
    const result = {}
    for (const [key, v] of Object.entries(value)) {
      const next = [...path, key]
      const secret = key === 'apiKey' || key === 'bearerToken' || (key === 'value' && path.includes('headers'))
      if (secret || (path.at(-1) === 'apiKeys' && typeof v === 'string')) {
        if (v != null && typeof v !== 'string') throw new Error('Invalid web search credential')
        const context = `aiAssistGlobalProvider:webSearch:${next.join(':')}`
        if (mode === 'mask') result[key] = v ? MASKED_SECRET : v
        else if (mode === 'open') result[key] = v ? open(v, context) : v
        else if (v === MASKED_SECRET) {
          if (!reusable || !old?.[key]) throw new Error('Enter new credentials when changing web search endpoint')
          result[key] = old[key]
        } else result[key] = typeof v === 'string' && v ? seal(v, context) : v
      } else if (key === 'apiKeys') {
        if (!Array.isArray(v) || v.some(item => typeof item !== 'string')) throw new Error('Invalid web search credentials')
        result[key] = v.map((item, i) => {
          const context = `aiAssistGlobalProvider:webSearch:${[...next, String(i)].join(':')}`
          if (mode === 'mask') return item ? MASKED_SECRET : item
          if (mode === 'open') return item ? open(item, context) : item
          if (item === MASKED_SECRET) {
            if (!reusable || !old?.[key]?.[i]) throw new Error('Enter new credentials when changing web search endpoint')
            return old[key][i]
          }
          return item ? seal(item, context) : item
        })
      } else {
        let allowed = reusable
        // Bind each provider's secrets to its full configured URL set.
        if (path.at(-1) === 'providers' || path.length === 0) {
          if (v && typeof v === 'object' && !Array.isArray(v) && path.at(-1) === 'providers') allowed = urls(v) === urls(old?.[key])
          if (path.length === 0) allowed = urls(value) === urls(old)
        }
        result[key] = visit(v, old?.[key], next, allowed)
      }
    }
    return result
  }
  return visit(input, previous, [], true)
}

function validateWebSearchDraft(input) {
  if (input === null) return
  if (input.sourceMode && !['custom', 'server', 'disabled'].includes(input.sourceMode)) {
    throw new Error('Invalid web search source mode')
  }
  if (!input.type && (!input.providers || typeof input.providers !== 'object' || Array.isArray(input.providers))) {
    throw new Error('Invalid web search providers')
  }
  if (input.providers) {
    const names = new Set(['searxng', 'ollama', 'websearchapi', 'tavily', 'firecrawl', 'firecrawlSelfHosted', 'jina', 'langsearch', 'exa', 'tinyfish', 'parallel', 'mcp'])
    if (Object.keys(input.providers).some(name => !names.has(name))) throw new Error('Invalid web search provider')
  }
  // URLs are returned to the admin as configuration, so never accept secrets
  // in userinfo or query strings. Credentials belong in the sealed fields.
  const configs = input.type ? [input] : Object.values(input.providers)
  for (const config of configs) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid web search provider')
    for (const field of ['baseUrl', 'baseUrls', 'serverUrls']) {
      const urls = config[field] == null ? [] : Array.isArray(config[field]) ? config[field] : [config[field]]
      for (const value of urls) {
        if (typeof value !== 'string') throw new Error('Invalid web search URL')
        try {
          const url = new URL(value)
          if (url.username || url.password || url.search || url.hash) throw new Error('credentials')
        } catch {
          throw new Error('Invalid web search URL; credentials and query strings are not allowed')
        }
      }
    }
  }
  // Validate even disabled configurations, so re-enabling cannot break chats.
  try {
    normalizeWebSearchSettings(input, { allowConfiguredOnly: true })
  } catch {
    throw new Error('Invalid web search settings or provider URL')
  }
}

export class AiAssistGlobalProviderStore {
  constructor({ model = Model, resolveCapacity = createCapacityResolver() } = {}) {
    this.model = model
    this.resolveCapacity = resolveCapacity
  }
  async load(projection) {
    return this.model.findById('provider', projection).lean().exec()
  }
  async getInternal({ fast = false, strictFast = false } = {}) {
    return this.withCapacity(resolveProvider(await this.load(), fast, strictFast))
  }
  async withCapacity(resolved) {
    if (!resolved) return null
    const { provider, keyContext } = resolved
    return this.resolveCapacity({
      ...provider,
      apiKey: provider.apiKey ? open(provider.apiKey, keyContext) : '',
    })
  }
  async getAdminConfig() {
    const doc = await this.load()
    return {
      provider: maskForAdmin(doc?.provider),
      fastProvider: maskForAdmin(doc?.fastProvider),
    }
  }
  async getInternalWebSearch() {
    return transformWebSearch((await this.load())?.webSearch ?? null, null, 'open')
  }
  async getAdminWebSearch() {
    return transformWebSearch((await this.load())?.webSearch ?? null, null, 'mask')
  }
  async resolveWebSearchDraft(input) {
    const previous = (await this.load())?.webSearch ?? null
    const draft = transformWebSearch(transformWebSearch(input, previous, 'seal'), null, 'open')
    validateWebSearchDraft(draft)
    return draft
  }
  async saveWebSearch(input) {
    const previous = (await this.load())?.webSearch ?? null
    const webSearch = transformWebSearch(input, previous, 'seal')
    validateWebSearchDraft(transformWebSearch(webSearch, null, 'open'))
    const usesMasked = JSON.stringify(input).includes(MASKED_SECRET)
    const filter = { _id: 'provider', ...(usesMasked ? { webSearch: previous } : {}) }
    const saved = await this.model.findOneAndUpdate(filter, { $set: { webSearch } }, { upsert: !usesMasked, new: true }).lean().exec()
    if (!saved) throw new Error('Web search settings changed; reload and try again')
    return transformWebSearch(saved.webSearch, null, 'mask')
  }
  async getPublicSettings() {
    const doc = await this.load()
    const editor = resolveProvider(doc, true, true)
    const [main, editorProvider] = await Promise.all([
      this.withCapacity(resolveProvider(doc, false)),
      this.withCapacity(editor),
    ])
    return {
      provider: publicProvider(main),
      editorProvider: editorProvider ? { ...publicProvider(editorProvider), slot: editor.slot } : null,
      fastProvider: publicProvider(editorProvider),
    }
  }
  async saveConfig({ provider, fastProvider } = {}) {
    const doc = await this.load()
    const set = {}
    const filter = { _id: 'provider' }
    // A conditional update prevents a stale masked-key edit from restoring an old secret.
    let usesMaskedSecret = false

    if (provider !== undefined) {
      const prevPrimary = doc?.provider || null
      set.provider = validateProviderInput(
        provider,
        prevPrimary,
        PRIMARY_KEY_CONTEXT,
        { allowFastModel: true },
      )
      if (provider?.apiKey === MASKED_SECRET) {
        filter['provider.apiKey'] = prevPrimary?.apiKey || null
        usesMaskedSecret = true
      }
    }

    if (fastProvider !== undefined) {
      const prevFast = doc?.fastProvider || null
      set.fastProvider = validateProviderInput(
        fastProvider,
        prevFast,
        FAST_KEY_CONTEXT,
        { allowFastModel: false },
      )
      if (fastProvider?.apiKey === MASKED_SECRET) {
        filter['fastProvider.apiKey'] = prevFast?.apiKey || null
        usesMaskedSecret = true
      }
    }

    if (Object.keys(set).length === 0) {
      return this.getAdminConfig()
    }

    const saved = await this.model
      .findOneAndUpdate(filter, { $set: set }, { upsert: !doc && !usesMaskedSecret, new: true })
      .lean()
      .exec()
    if (!saved) throw new Error('Provider changed; reload and try again')
    return {
      provider: maskForAdmin(saved.provider),
      fastProvider: maskForAdmin(saved.fastProvider),
    }
  }
}
export default new AiAssistGlobalProviderStore()
