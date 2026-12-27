import { isDeepStrictEqual } from 'node:util'
import mongoose from 'mongoose'
import { SettingCache } from '../../../../app/src/infrastructure/SettingCache.mjs'
import { createCapacityResolver } from './AiAssistModelCapacity.mjs'
import { seal, open, upgradeStored } from './connectors/ConnectorCrypto.mjs'
import {
  MASKED_SECRET,
  canReuseStoredProviderSecret,
} from './AiAssistUserSettingsStore.mjs'
import {
  normalizeProviderBaseUrl,
  validateSafeProviderBaseUrl,
} from './AiAssistProviders.mjs'
import {
  assertWebSearchOptions,
  normalizeWebSearchSettings,
} from './AiAssistWebTools.mjs'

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
const KEY_PATHS = {
  [PRIMARY_KEY_CONTEXT]: 'provider.apiKey',
  [FAST_KEY_CONTEXT]: 'fastProvider.apiKey',
}
const TYPES = new Set(['openai', 'anthropic', 'google', 'ollama'])

function positiveInt(value, name, max = 10000000) {
  if (value === '' || value == null) return null
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) {
    throw new Error(`Invalid ${name}`)
  }
  return n
}

function positiveRate(value, name) {
  if (value === '' || value == null) return null
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0 || n > 1000000) {
    throw new Error(`Invalid ${name}`)
  }
  return n
}

function optionalMultiplier(value, name, max) {
  if (value === '' || value == null) return null
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0 || n > max) {
    throw new Error(`Invalid ${name}`)
  }
  return Math.round(n * 1000) / 1000
}

async function validateProviderInput(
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

  if (
    input.inputUsdPerMillion === '' ||
    input.inputUsdPerMillion == null ||
    input.outputUsdPerMillion === '' ||
    input.outputUsdPerMillion == null
  ) {
    throw new Error('Main input and output rates are required')
  }

  let apiKey = null
  if (input.apiKey === MASKED_SECRET) {
    if (!canReuseStoredProviderSecret({ ...input, baseUrl }, previous)) {
      throw new Error(
        'Enter a new API key when changing provider or endpoint',
      )
    }
    apiKey = previous.apiKey || null
    // A key that can no longer be opened has to be entered again
    await open(apiKey, cryptoContext)
  } else if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    apiKey = await seal(input.apiKey.trim(), cryptoContext)
  }

  const normalized = {
    inputUsdPerMillion: positiveRate(input.inputUsdPerMillion, 'input rate'),
    outputUsdPerMillion: positiveRate(input.outputUsdPerMillion, 'output rate'),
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
      10000000,
    ),
    cacheReadMultiplier: optionalMultiplier(
      input.cacheReadMultiplier,
      'cache read multiplier',
      2,
    ),
    cacheCreationMultiplier: optionalMultiplier(
      input.cacheCreationMultiplier,
      'cache creation multiplier',
      4,
    ),
  }
  if (allowFastModel) {
    normalized.fastInputUsdPerMillion = positiveRate(
      input.fastInputUsdPerMillion,
      'fast input rate',
    )
    normalized.fastOutputUsdPerMillion = positiveRate(
      input.fastOutputUsdPerMillion,
      'fast output rate',
    )
    normalized.fastModel =
      typeof input.fastModel === 'string' ? input.fastModel.trim() : ''
    if (normalized.fastModel && normalized.fastModel !== normalized.model) {
      normalized.fastContextWindow = positiveInt(input.fastContextWindow, 'fast context window')
      normalized.fastMaxOutputTokens = positiveInt(input.fastMaxOutputTokens, 'fast maximum output tokens', 10000000)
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

// The key is masked, so the page has to be told when it needs entering again
async function maskSavedForAdmin(provider, keyContext) {
  const masked = maskForAdmin(provider)
  if (!masked?.hasApiKey) return masked
  try {
    await open(provider.apiKey, keyContext)
    return masked
  } catch {
    return { ...masked, apiKeyUnreadable: true }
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
        inputUsdPerMillion:
          provider.fastInputUsdPerMillion ?? provider.inputUsdPerMillion,
        outputUsdPerMillion:
          provider.fastOutputUsdPerMillion ?? provider.outputUsdPerMillion,
      },
    }
  }
  if (fast && strictFast) return null
  return { provider, slot: 'main', keyContext: PRIMARY_KEY_CONTEXT }
}

/**
 * Which saved API key a masked one stands for: MASKED_SECRET is the key in the
 * same place, MASKED_SECRET#2 the third saved key wherever it is now, so that
 * removing a key from the list keeps the others. Null for a new key.
 */
function maskedKeyIndex(value, index) {
  if (value === MASKED_SECRET) return index
  const [mask, saved, ...rest] = value.split('#')
  return mask === MASKED_SECRET && rest.length === 0 && /^\d+$/.test(saved) ? Number(saved) : null
}

/** A masked saved key that was partly deleted: neither the old one nor new. */
function assertWholeSecret(value) {
  if (!value.includes(MASKED_SECRET[0]) && !/^\(\d+\)$/.test(value)) return
  const error = new Error('A saved key was changed. Enter the whole key again.')
  error.i18nKey = 'ai_assist_ws_error_damaged_key'
  throw error
}

/** The place a header had when it was saved: names tell headers apart. */
function savedHeaderIndex(header, old, index) {
  if (!Array.isArray(old) || old[index]?.key === header?.key) return index
  const saved = old.findIndex(entry => entry?.key === header?.key)
  return saved === -1 ? index : saved
}

// All header values are treated as secrets, not just well-known authorization headers.
async function transformWebSearch(input, previous, mode, onOpen = null) {
  if (input === null) return null
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid web search settings')
  const urls = obj => JSON.stringify(['type', 'baseUrl', 'baseUrls', 'serverUrls'].map(k => obj?.[k] ?? null))
  // Sealing and opening are async: null keeps the field's place until they run
  const pending = []
  const later = (target, key, run) => {
    target[key] = null
    pending.push(async () => {
      target[key] = await run()
    })
  }
  const openSecret = async (sealed, path, context) => {
    const value = await open(sealed, context)
    await onOpen?.(sealed, `webSearch.${path.join('.')}`, context)
    return value
  }
  const contextOf = path => `aiAssistGlobalProvider:webSearch:${path.join(':')}`
  // A sealed secret is bound to its place, so one that moved is sealed again
  const keep = (target, key, sealed, savedPath, path) => {
    if (contextOf(savedPath) === contextOf(path)) target[key] = sealed
    else later(target, key, async () => seal(await open(sealed, contextOf(savedPath)), contextOf(path)))
  }
  const visit = (value, old, path, reusable, savedPath = path) => {
    if (Array.isArray(value)) {
      return value.map((v, i) => {
        const saved = path.at(-1) === 'headers' ? savedHeaderIndex(v, old, i) : i
        return visit(v, old?.[saved], [...path, String(i)], reusable, [...savedPath, String(saved)])
      })
    }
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
        else if (mode === 'open') {
          if (v) later(result, key, () => openSecret(v, next, context))
          else result[key] = v
        }
        else if (v === MASKED_SECRET) {
          if (!reusable || !old?.[key]) throw new Error('Enter new credentials when changing web search endpoint')
          keep(result, key, old[key], [...savedPath, key], next)
        } else if (v) {
          assertWholeSecret(v)
          later(result, key, () => seal(v, context))
        } else result[key] = v
      } else if (key === 'apiKeys') {
        if (!Array.isArray(v) || v.some(item => typeof item !== 'string')) throw new Error('Invalid web search credentials')
        const items = [...v]
        result[key] = items
        v.forEach((item, i) => {
          if (!item) return
          const itemPath = [...next, String(i)]
          const context = `aiAssistGlobalProvider:webSearch:${itemPath.join(':')}`
          if (mode === 'mask') items[i] = MASKED_SECRET
          else if (mode === 'open') later(items, i, () => openSecret(item, itemPath, context))
          else {
            const saved = maskedKeyIndex(item, i)
            if (saved === null) {
              assertWholeSecret(item)
              return later(items, i, () => seal(item, context))
            }
            if (!reusable || !old?.[key]?.[saved]) throw new Error('Enter new credentials when changing web search endpoint')
            keep(items, i, old[key][saved], [...savedPath, key, String(saved)], itemPath)
          }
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
  const result = visit(input, previous, [], true)
  await Promise.all(pending.map(run => run()))
  return result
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
        } catch (err) {
          const error = new Error('Invalid web search URL; credentials and query strings are not allowed')
          error.i18nKey = err.message === 'credentials'
            ? 'ai_assist_ws_error_url_extras'
            : 'ai_assist_admin_error_base_url_invalid'
          throw error
        }
      }
    }
  }
  // Validate even disabled configurations, so re-enabling cannot break chats.
  try {
    normalizeWebSearchSettings(input, { allowConfiguredOnly: true })
  } catch (err) {
    const error = new Error('Invalid web search settings or provider URL')
    // Why the address was refused, to be said in the admin's language
    error.i18nKey = {
      restrictedProviderUrl: 'ai_assist_ws_error_url_restricted',
      invalidProviderUrl: 'ai_assist_admin_error_base_url_invalid',
    }[err?.code]
    throw error
  }
}

/** Whether the saved providers are only kept for later. */
function keepsProvidersUnused(webSearch) {
  return webSearch?.sourceMode === 'server' || webSearch?.sourceMode === 'disabled'
}

/** The providers and preferences that differ from the saved ones. */
function changedWebSearch(webSearch, previous) {
  const preferences = Object.entries(webSearch).filter(
    ([key, value]) => key !== 'providers' && value !== previous?.[key]
  )
  return {
    ...Object.fromEntries(preferences),
    providers: withChangedProviders(webSearch, previous).providers,
  }
}

/** The settings with only the providers that differ from the saved ones. */
function withChangedProviders(webSearch, previous) {
  if (!webSearch.providers || Array.isArray(webSearch.providers)) return webSearch
  const changed = Object.entries(webSearch.providers)
    .filter(([name, config]) => !isDeepStrictEqual(config, previous?.providers?.[name]))
  return { ...webSearch, providers: Object.fromEntries(changed) }
}

export class AiAssistGlobalProviderStore {
  constructor({ model = Model, resolveCapacity = createCapacityResolver(), publicCache = null } = {}) {
    this.model = model
    // Only for getPublicSettings: requests are charged by the rates in this document
    this.publicCache = publicCache
    this.resolveCapacity = resolveCapacity
  }
  async load(projection) {
    return this.model.findById('provider', projection).lean().exec()
  }
  async getInternal({ fast = false, strictFast = false } = {}) {
    return this.withCapacity(resolveProvider(await this.load(), fast, strictFast))
  }
  async update(filter, set, upsert) {
    try {
      return await this.model
        .findOneAndUpdate(filter, { $set: set }, { upsert, new: true })
        .lean()
        .exec()
    } finally {
      this.publicCache?.invalidate()
    }
  }
  async withCapacity(resolved) {
    if (!resolved) return null
    const { provider, keyContext } = resolved
    const apiKey = provider.apiKey ? await open(provider.apiKey, keyContext) : ''
    await this.upgradeSecret(provider.apiKey, KEY_PATHS[keyContext], keyContext)
    return this.resolveCapacity({ ...provider, apiKey })
  }
  upgradeSecret = async (sealed, path, context) => {
    if (await upgradeStored(this.model, { _id: 'provider' }, path, sealed, context)) {
      this.publicCache?.invalidate()
    }
  }
  async getAdmin() {
    return maskForAdmin((await this.load())?.provider)
  }
  async getAdminConfig() {
    const doc = await this.load()
    return {
      provider: await maskSavedForAdmin(doc?.provider, PRIMARY_KEY_CONTEXT),
      fastProvider: await maskSavedForAdmin(doc?.fastProvider, FAST_KEY_CONTEXT),
    }
  }
  async getInternalWebSearch() {
    const webSearch = (await this.load())?.webSearch ?? null
    // A key that cannot be read must not stop chats that do not use it
    if (keepsProvidersUnused(webSearch)) return { sourceMode: webSearch.sourceMode, providers: {} }
    return transformWebSearch(webSearch, null, 'open', this.upgradeSecret)
  }
  async getAdminWebSearch() {
    return transformWebSearch((await this.load())?.webSearch ?? null, null, 'mask')
  }
  /** Whether a saved web search secret has to be entered again. */
  async hasUnreadableWebSearch() {
    const webSearch = (await this.load())?.webSearch ?? null
    try {
      await transformWebSearch(webSearch, null, 'open', this.upgradeSecret)
      return false
    } catch {
      return true
    }
  }
  async resolveWebSearchDraft(input) {
    const previous = (await this.load())?.webSearch ?? null
    const draft = await transformWebSearch(await transformWebSearch(input, previous, 'seal'), null, 'open')
    validateWebSearchDraft(draft)
    if (draft) assertWebSearchOptions(draft)
    return draft
  }
  async saveWebSearch(input) {
    const previous = (await this.load())?.webSearch ?? null
    const webSearch = await transformWebSearch(input, previous, 'seal')
    // Providers can be switched off, and repaired one by one, while their
    // saved keys cannot be read. Using them again opens every key.
    const checked = keepsProvidersUnused(webSearch) ? withChangedProviders(webSearch, previous) : webSearch
    validateWebSearchDraft(await transformWebSearch(checked, null, 'open'))
    // Only what changes, so one saved provider never blocks mending another
    if (webSearch) assertWebSearchOptions(changedWebSearch(webSearch, previous))
    const usesMasked = JSON.stringify(input).includes(MASKED_SECRET)
    const filter = { _id: 'provider', ...(usesMasked ? { webSearch: previous } : {}) }
    const saved = await this.update(filter, { webSearch }, !usesMasked)
    if (!saved) throw new Error('Web search settings changed; reload and try again')
    return transformWebSearch(saved.webSearch, null, 'mask')
  }
  async getPublicSettings() {
    const doc = await (this.publicCache ? this.publicCache.read() : this.load())
    const editor = resolveProvider(doc, true, true)
    const editorSettings = this.withCapacity(editor)
    const [main, editorProvider] = await Promise.all([
      this.withCapacity(resolveProvider(doc, false)),
      editorSettings,
    ])
    return {
      provider: publicProvider(main),
      editorProvider: editorProvider ? { ...publicProvider(editorProvider), slot: editor.slot } : null,
      fastProvider: publicProvider(editorProvider),
    }
  }
  async save(input) {
    const previous = (await this.load())?.provider || null
    const provider = await validateProviderInput(
      input,
      previous,
      PRIMARY_KEY_CONTEXT,
      { allowFastModel: true },
    )
    // A conditional update prevents a stale masked-key edit from restoring an old secret.
    const filter = { _id: 'provider' }
    if (input?.apiKey === MASKED_SECRET) {
      filter['provider.apiKey'] = previous?.apiKey || null
    }
    const saved = await this.update(filter, { provider }, input?.apiKey !== MASKED_SECRET)
    if (!saved) throw new Error('Provider changed; reload and try again')
    return maskForAdmin(saved.provider)
  }
  async saveConfig({ provider, fastProvider } = {}) {
    const doc = await this.load()
    const set = {}
    const filter = { _id: 'provider' }
    let usesMaskedSecret = false

    if (provider !== undefined) {
      const prevPrimary = doc?.provider || null
      set.provider = await validateProviderInput(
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
      set.fastProvider = await validateProviderInput(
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

    const saved = await this.update(filter, set, !doc && !usesMaskedSecret)
    if (!saved) throw new Error('Provider changed; reload and try again')
    return {
      provider: maskForAdmin(saved.provider),
      fastProvider: maskForAdmin(saved.fastProvider),
    }
  }
}
export default new AiAssistGlobalProviderStore({
  publicCache: new SettingCache('ai-global-provider', () => Model.findById('provider').lean().exec()),
})
