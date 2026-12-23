import { beforeEach, afterEach, describe, it } from 'vitest'
import { expect } from 'chai'
import Settings from '@overleaf/settings'
import { AiAssistGlobalProviderStore } from '../../../app/src/AiAssistGlobalProviderStore.mjs'
import { MASKED_SECRET } from '../../../app/src/AiAssistUserSettingsStore.mjs'
import { encryptorOptions, legacySeal } from './helpers/aiSecrets.mjs'

const SESSION_SECRET = 'test-global-provider-secret'

const initial = {
  type: 'openai',
  model: 'main',
  fastModel: 'fast',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'secret-value',
  inputUsdPerMillion: 5,
  outputUsdPerMillion: 10,
  fastInputUsdPerMillion: 1,
  fastOutputUsdPerMillion: 2,
}

describe('global AI provider settings', function () {
  let store
  const save = provider => store.saveConfig({ provider })
  let doc
  let originalSecurity
  const originalOptions = Settings.aiAssistEncryptorOptions
  beforeEach(function () {
    originalSecurity = Settings.security
    Settings.security = {
      ...Settings.security,
      sessionSecret: SESSION_SECRET,
    }
    Settings.aiAssistEncryptorOptions = encryptorOptions('test-ai-secret-0123456789')
    doc = null
    const exec = (value) => ({ lean: () => ({ exec: async () => value }) })
    const model = {
      findById: () => exec(doc),
      findOneAndUpdate: (filter, update) => {
        if (
          'provider.apiKey' in filter &&
          filter['provider.apiKey'] !== (doc?.provider?.apiKey || null)
        )
          return exec(null)
        if (
          'fastProvider.apiKey' in filter &&
          filter['fastProvider.apiKey'] !== (doc?.fastProvider?.apiKey || null)
        )
          return exec(null)
        doc = { _id: 'provider', ...(doc || {}), ...update.$set }
        return exec(doc)
      },
    }
    store = new AiAssistGlobalProviderStore({ model, resolveCapacity: provider => provider })
  })

  afterEach(function () {
    Settings.security = originalSecurity
    Settings.aiAssistEncryptorOptions = originalOptions
  })

  it('does not fall back to the primary model when strict fast is requested', async function () {
    await save({ ...initial, fastModel: '' })
    expect(await store.getInternal({ fast: true, strictFast: true })).to.equal(null)
    expect((await store.getInternal({ fast: true })).model).to.equal('main')
    await save(initial)
    expect((await store.getInternal({ fast: true, strictFast: true })).model).to.equal('fast')
  })

  it('resolves the same model-specific limits for public settings and internal requests', async function () {
    const main = { ...initial, contextWindow: 1000000, maxOutputTokens: 64000 }
    const fast = { model: 'fast', contextWindow: 128000, maxOutputTokens: 8192 }
    await save({ ...main, fastContextWindow: '128000', fastMaxOutputTokens: '8192' })
    expect(await store.getInternal({ fast: true })).to.include(fast)
    expect((await store.getPublicSettings()).editorProvider).to.include(fast)
    expect((await store.getPublicSettings()).provider).to.include({ model: 'main', contextWindow: 1000000 })

    await save(main)
    const unknown = { model: 'fast', contextWindow: null, maxOutputTokens: null }
    expect(await store.getInternal({ fast: true })).to.include(unknown)
    expect((await store.getPublicSettings()).editorProvider).to.include(unknown)

    await save({ ...main, fastModel: main.model })
    expect(await store.getInternal({ fast: true })).to.include({ model: 'main', contextWindow: 1000000, maxOutputTokens: 64000 })

    await store.saveConfig({fastProvider: { ...main, model: 'dedicated', contextWindow: 65536, maxOutputTokens: 1024 }})
    const dedicated = { model: 'dedicated', contextWindow: 65536, maxOutputTokens: 1024 }
    expect(await store.getInternal({ fast: true })).to.include(dedicated)
    expect((await store.getPublicSettings()).editorProvider).to.include(dedicated)
  })

  it('encrypts global search credentials, preserves unrelated fields and rejects changed endpoints', async function () {
    await save(initial)
    const settings = { sourceMode: 'custom', providers: { mcp: { serverUrls: ['https://search.example'], bearerToken: 'token', apiKeys: ['key'], headers: [{ key: 'X-Secret', value: 'header-secret' }] } } }
    const masked = await store.saveWebSearch(settings)
    expect(JSON.stringify(doc.webSearch)).not.to.include('header-secret')
    expect(masked.providers.mcp.headers[0].value).to.equal(MASKED_SECRET)
    expect(await store.getInternalWebSearch()).to.deep.equal(settings)
    expect(doc.provider.model).to.equal('main')
    await store.saveWebSearch(masked)
    expect(await store.getInternalWebSearch()).to.deep.equal(settings)
    masked.providers.mcp.serverUrls = ['https://evil.example']
    let error
    try { await store.saveWebSearch(masked) } catch (err) { error = err }
    expect(error?.message).to.match(/new credentials/)
    await store.saveWebSearch(null)
    expect(await store.getInternalWebSearch()).to.equal(null)
    expect(doc.provider.model).to.equal('main')
  })

  it('round-trips academic search without provider credentials', async function () {
    const input = { sourceMode: 'custom', providers: {}, academicSearch: true }
    expect(await store.saveWebSearch(input)).to.deep.equal(input)
    expect(await store.getInternalWebSearch()).to.deep.equal(input)
    expect(await store.resolveWebSearchDraft(input)).to.deep.equal(input)
    await store.saveWebSearch({ ...input, academicSearch: false })
    expect((await store.getInternalWebSearch()).academicSearch).to.equal(false)
  })

  it('round-trips all twelve provider form payloads and disabled settings', async function () {
    const keyed = ['ollama', 'websearchapi', 'tavily', 'firecrawl', 'jina', 'langsearch', 'exa', 'tinyfish', 'parallel']
    const providers = Object.fromEntries(keyed.map(name => [name, { enabled: true, apiKeys: [`${name}-secret-1`, `${name}-secret-2`] }]))
    providers.searxng = { enabled: true, baseUrls: ['https://searx.example'] }
    providers.firecrawlSelfHosted = { enabled: true, baseUrls: ['https://firecrawl.example'] }
    providers.mcp = { enabled: true, serverUrls: ['https://mcp.example'], bearerToken: 'bearer-secret', headers: [{ key: 'X-Secret', value: 'header-secret' }] }
    const input = { sourceMode: 'custom', providers, primaryProvider: 'tavily', rotationStrategy: 'round-robin' }
    const masked = await store.saveWebSearch(input)
    for (const name of keyed) {
      expect(masked.providers[name].apiKeys).to.deep.equal([MASKED_SECRET, MASKED_SECRET])
      expect(JSON.stringify(doc.webSearch)).not.to.include(`${name}-secret`)
    }
    expect(JSON.stringify(masked)).not.to.include('bearer-secret')
    expect(JSON.stringify(masked)).not.to.include('header-secret')
    expect(await store.resolveWebSearchDraft(masked)).to.deep.equal(input)
    await store.saveWebSearch({ ...masked, sourceMode: 'disabled' })
    expect((await store.getInternalWebSearch()).providers).to.deep.equal(providers)
    await store.saveWebSearch({ ...(await store.getAdminWebSearch()), sourceMode: 'custom' })
    expect(await store.getInternalWebSearch()).to.deep.equal(input)
  })

  it('rejects unsafe URL drafts and refuses masked secrets on endpoint or header changes', async function () {
    const input = { sourceMode: 'custom', providers: { mcp: { enabled: true, serverUrls: ['https://mcp.example'], bearerToken: 'secret', headers: [{ key: 'X-Secret', value: 'value' }] } } }
    const masked = await store.saveWebSearch(input)
    for (const change of [
      { serverUrls: ['file:///etc/passwd'] },
      { serverUrls: ['https://other.example'] },
      { headers: [{ key: 'X-Other', value: MASKED_SECRET }] },
    ]) {
      let error
      try { await store.saveWebSearch({ ...masked, providers: { mcp: { ...masked.providers.mcp, ...change } } }) } catch (err) { error = err }
      expect(error).to.be.instanceOf(Error)
      expect(await store.getInternalWebSearch()).to.deep.equal(input)
    }
    let error
    try { await store.saveWebSearch({ sourceMode: 'custom', providers: { searxng: { enabled: true, baseUrls: ['file:///etc/passwd'] } } }) } catch (err) { error = err }
    expect(error).to.be.instanceOf(Error)
    expect(await store.getInternalWebSearch()).to.deep.equal(input)
  })

  it('encrypts and masks the key, exposing only safe public metadata', async function () {
    await save(initial)
    expect(doc.provider.apiKey).not.to.equal(initial.apiKey)
    expect((await store.getAdminConfig()).provider.apiKey).to.equal(MASKED_SECRET)
    const { provider, editorProvider } = await store.getPublicSettings()
    for (const metadata of [provider, editorProvider]) {
      expect(metadata).not.to.have.property('apiKey')
      expect(metadata).not.to.have.property('baseUrl')
      expect(metadata).not.to.have.property('inputUsdPerMillion')
      expect(metadata).not.to.have.property('outputUsdPerMillion')
    }
    expect((await store.getInternal()).apiKey).to.equal(initial.apiKey)
  })

  it('uses the fast model only when selected by the server', async function () {
    await save({ ...initial, modelName: 'Main model name' })
    expect((await store.getInternal()).model).to.equal('main')
    const fast = await store.getInternal({ fast: true })
    expect(fast.model).to.equal('fast')
    expect(fast.inputUsdPerMillion).to.equal(1)
    expect(fast.outputUsdPerMillion).to.equal(2)
    const { provider, editorProvider, fastProvider } = await store.getPublicSettings()
    expect(provider).to.include({ model: 'main', modelName: 'Main model name' })
    expect(editorProvider).to.include({ slot: 'fast', model: fast.model, modelName: '' })
    expect(fastProvider).to.include({ model: fast.model, modelName: '' })
    expect(fastProvider).not.to.have.property('apiKey')
    expect(fastProvider).not.to.have.property('baseUrl')
    expect(fastProvider).not.to.have.property('inputUsdPerMillion')
    expect(provider).not.to.have.property('outputUsdPerMillion')

    await save({ ...initial, fastModel: '', apiKey: MASKED_SECRET })
    expect((await store.getInternal({ fast: true })).model).to.equal('main')
    // Editor completion requires a configured Fast model.
    expect((await store.getPublicSettings()).editorProvider).to.equal(null)
  })

  it('exposes Fast without claiming Advanced is configured', async function () {
    await store.saveConfig({ fastProvider: { ...initial, model: 'small' } })
    const settings = await store.getPublicSettings()
    expect(settings.provider).to.equal(null)
    expect(settings.fastProvider).to.include({ model: 'small' })
  })

  it('reports unavailable editor routing when neither provider is configured', async function () {
    expect(await store.getPublicSettings()).to.deep.equal({
      provider: null,
      editorProvider: null,
      fastProvider: null,
    })
  })

  it('never reuses a masked key for another endpoint', async function () {
    await save(initial)
    let error
    try {
      await save({
        ...initial,
        baseUrl: 'https://other.example/v1',
        apiKey: MASKED_SECRET,
      })
    } catch (err) {
      error = err
    }
    expect(error?.message).to.match(/new API key/)
    expect((await store.getInternal()).apiKey).to.equal(initial.apiKey)
  })

  it('rejects invalid limits and rates, and supports explicit deletion', async function () {
    for (const [change, message] of [
      [{ contextWindow: 0 }, /context window/],
      [{ inputUsdPerMillion: 0 }, /rate/],
    ]) {
      let error
      try {
        await save({ ...initial, ...change })
      } catch (err) {
        error = err
      }
      expect(error?.message).to.match(message)
    }
    await save(initial)
    await save(null)
    expect(await store.getInternal()).to.equal(null)
  })

  it('saves a separate fast provider with its own key', async function () {
    const saved = await store.saveConfig({
      provider: initial,
      fastProvider: {
        type: 'ollama',
        baseUrl: 'https://ollama.example.com',
        model: 'qwen2.5:7b',
        modelName: 'Qwen',
        contextWindow: 8192,
        maxOutputTokens: 2048,
        apiKey: 'fast-secret',
        inputUsdPerMillion: 0.2,
        outputUsdPerMillion: 0.4,
      },
      creditsConfig: {
        monthlyAllowance: 100,
        topUpExpiryDays: 365,
      },
    })

    expect(saved.provider.apiKey).to.equal(MASKED_SECRET)
    expect(saved.fastProvider.apiKey).to.equal(MASKED_SECRET)
    expect(saved.fastProvider.model).to.equal('qwen2.5:7b')
    expect(saved).not.to.have.property('creditsConfig')
    expect(doc).not.to.have.property('creditsConfig')

    const fastInternal = await store.getInternal({ fast: true })
    expect(fastInternal.type).to.equal('ollama')
    expect(fastInternal.model).to.equal('qwen2.5:7b')
    expect(fastInternal.apiKey).to.equal('fast-secret')

    const primaryInternal = await store.getInternal({ fast: false })
    expect(primaryInternal.model).to.equal('main')
    expect(primaryInternal.apiKey).to.equal('secret-value')

    const metadata = await store.getPublicSettings()
    expect(metadata.provider).to.include({ type: 'openai', model: 'main' })
    expect(metadata.editorProvider).to.deep.equal({
      slot: 'fast',
      type: 'ollama',
      model: fastInternal.model,
      modelName: 'Qwen',
      contextWindow: 8192,
      maxOutputTokens: 2048,
    })

    await save(null)
    expect(await store.getPublicSettings()).to.deep.equal({
      provider: null,
      editorProvider: metadata.editorProvider,
      fastProvider: metadata.fastProvider,
    })
    expect((await store.getInternal({ fast: true })).model).to.equal(fastInternal.model)
  })

  it('caches only the public settings, and drops them on every save, even a failed one', async function () {
    let version = 0
    const cached = { read: async () => ({ provider: { type: 'openai', model: `cached-${version}` } }), invalidate: () => version++ }
    const model = store.model
    store = new AiAssistGlobalProviderStore({ model, resolveCapacity: provider => provider, publicCache: cached })
    await store.saveConfig({ provider: initial })
    expect((await store.getPublicSettings()).provider.model).to.equal('cached-1')
    expect((await store.getInternal()).model).to.equal('main')
    await store.saveConfig({ provider: initial })
    await store.saveWebSearch(null)
    expect(version).to.equal(3)
    store.model = { ...model, findOneAndUpdate: () => ({ lean: () => ({ exec: async () => { throw new Error('unknown result') } }) }) }
    expect((await store.saveConfig({ provider: initial }).catch(err => err)).message).to.equal('unknown result')
    expect(version).to.equal(4)
  })

  describe('secrets saved with the session secret', function () {
    const get = (value, path) => path.split('.').reduce((v, key) => v?.[key], value)
    let writes

    // Applies { $set: { 'a.b.0': value } } only when every filter path matches
    function updateOne(filter, { $set }) {
      return {
        exec: async () => {
          writes++
          if (Object.entries(filter).some(([path, value]) => get(doc, path) !== value)) return
          doc = structuredClone(doc)
          for (const [path, value] of Object.entries($set)) {
            const keys = path.split('.')
            const last = keys.pop()
            get(doc, keys.join('.'))[last] = value
          }
        },
      }
    }

    beforeEach(function () {
      writes = 0
      store.model.updateOne = updateOne
      const key = (value, field) => legacySeal(value, `aiAssistGlobalProvider:${field}`, SESSION_SECRET)
      doc = {
        _id: 'provider',
        provider: { ...initial, apiKey: key('main-key', 'provider:apiKey') },
        fastProvider: { ...initial, model: 'small', apiKey: key('fast-key', 'fastProvider:apiKey') },
        webSearch: {
          sourceMode: 'custom',
          providers: {
            tavily: { enabled: true, apiKeys: [key('t1', 'webSearch:providers:tavily:apiKeys:0'), key('t2', 'webSearch:providers:tavily:apiKeys:1')] },
            mcp: { enabled: true, serverUrls: ['https://mcp.example'], bearerToken: key('b', 'webSearch:providers:mcp:bearerToken'), headers: [{ key: 'X', value: key('h', 'webSearch:providers:mcp:headers:0:value') }] },
          },
        },
      }
    })

    function newContainer() {
      Settings.security = { sessionSecret: 'random-secret-of-the-new-container' }
    }

    it('are read once with it, and then survive a new container', async function () {
      const read = async () => [
        (await store.getInternal()).apiKey,
        (await store.getInternal({ fast: true })).apiKey,
        await store.getInternalWebSearch(),
      ]
      const before = await read()
      expect(before.slice(0, 2)).to.deep.equal(['main-key', 'fast-key'])
      expect(before[2].providers.tavily.apiKeys).to.deep.equal(['t1', 't2'])
      expect(before[2].providers.mcp).to.include({ bearerToken: 'b' })
      expect(before[2].providers.mcp.headers).to.deep.equal([{ key: 'X', value: 'h' }])
      expect(JSON.stringify(doc)).to.not.include('v2:')
      expect(writes).to.equal(6)

      newContainer()
      expect(await read()).to.deep.equal(before)
      expect(writes).to.equal(6)
    })

    it('are not overwritten when a new key was saved meanwhile, and refresh the public cache', async function () {
      let invalidated = 0
      store.publicCache = { read: async () => doc, invalidate: () => invalidated++ }
      const stale = structuredClone(doc)
      await save({ ...initial, apiKey: 'newer' })
      const { apiKey } = doc.provider
      invalidated = 0
      store.publicCache.read = async () => stale
      await store.getPublicSettings()
      expect(doc.provider.apiKey).to.equal(apiKey)
      expect(invalidated).to.be.above(0)
    })

    it('are asked for again when nothing opens them any more', async function () {
      newContainer()
      const config = await store.getAdminConfig()
      expect(config.provider).to.include({ apiKey: MASKED_SECRET, hasApiKey: true, apiKeyUnreadable: true })
      expect(config.fastProvider.apiKeyUnreadable).to.equal(true)
      expect(await store.hasUnreadableWebSearch()).to.equal(true)
      const { load } = store
      store.load = async () => { throw new Error('mongo down') }
      expect(await store.hasUnreadableWebSearch().catch(e => e.message)).to.equal('mongo down')
      store.load = load
      const web = await store.getAdminWebSearch()

      for (const attempt of [
        () => store.getInternal(),
        () => save({ ...initial, apiKey: MASKED_SECRET }),
        () => store.saveConfig({ fastProvider: { ...initial, apiKey: MASKED_SECRET } }),
        () => store.saveWebSearch(web),
        () => store.resolveWebSearchDraft(web),
      ]) {
        const err = await attempt().then(() => null, e => e)
        expect(err?.code).to.equal('SECRET_UNAVAILABLE')
      }

      await store.saveConfig({ provider: initial, fastProvider: { ...initial, model: 'small' } })
      await store.saveWebSearch({ sourceMode: 'custom', providers: { tavily: { enabled: true, apiKeys: ['again'] } } })
      const entered = await store.getAdminConfig()
      expect(entered.provider).to.not.have.property('apiKeyUnreadable')
      expect(entered.fastProvider).to.not.have.property('apiKeyUnreadable')
      expect(await store.hasUnreadableWebSearch()).to.equal(false)
    })
  })
})
