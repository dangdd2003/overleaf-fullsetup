import { describe, it, beforeEach, afterEach, vi } from 'vitest'

const adminSwitches = vi.hoisted(() => ({ value: {} }))
vi.mock('../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs', async importOriginal => ({
  ...await importOriginal(),
  getAdminFeatureOverrides: async () => adminSwitches.value,
  getAdminFeatureOverride: async (_userId, key) => adminSwitches.value[key],
}))
import globalProviderStore from '../../../app/src/AiAssistGlobalProviderStore.mjs'
vi.mock('../../../app/src/AiAssistMeteredProvider.mjs', () => ({ meteredProvider: client => client, MAX_OUTPUT_TOKENS: 4096 }))
vi.mock('../../../app/src/AiAssistCredits.mjs', () => ({ getCredits: async () => ({ remaining: 100 }) }))
import { expect } from 'chai'
import sinon from 'sinon'
import Settings from '@overleaf/settings'
import { EventEmitter } from 'node:events'
import { AiAssistProviderController } from '../../../app/src/AiAssistProviderController.mjs'
import { createProviderClient } from '../../../app/src/AiAssistProviders.mjs'
import { ProviderError } from '../../../app/src/AiAssistErrors.mjs'
import { ConnectorSecretUnavailableError } from '../../../app/src/connectors/ConnectorCrypto.mjs'

function fakeRes() {
  const res = new EventEmitter()
  res.writableEnded = false
  res.statusCode = 200
  res.body = undefined
  res.written = []
  res.status = sinon.spy(code => {
    res.statusCode = code
    return res
  })
  res.json = sinon.spy(body => {
    res.body = body
    res.writableEnded = true
    return res
  })
  res.setHeader = sinon.spy()
  res.flushHeaders = sinon.spy()
  res.write = sinon.spy(data => {
    res.written.push(data)
    return true
  })
  res.end = sinon.spy(() => {
    res.writableEnded = true
  })
  return res
}

function createMockRes(chunks = []) {
  const res = fakeRes()
  res.write = sinon.spy(data => {
    res.written.push(data)
    try {
      chunks.push(JSON.parse(data))
    } catch {
      chunks.push(data)
    }
    return true
  })
  return res
}

const settings = {
  type: 'ollama',
  baseUrl: 'http://203.0.113.5:11434',
  model: 'qwen3:8b',
}

describe('AiAssistProviderController', function () {
  beforeEach(function () {
    sinon.stub(globalProviderStore, 'getInternal').resolves(settings)
    sinon.stub(globalProviderStore, 'getInternalWebSearch').resolves(null)
    sinon.stub(globalProviderStore, 'resolveWebSearchDraft').callsFake(async draft => draft)
  })
  afterEach(function () { sinon.restore() })
  it('lists models through the server-side client', async function () {
    const client = {
      listModels: sinon
        .stub()
        .resolves([{ id: 'qwen3:8b', label: 'qwen3:8b' }]),
    }
    const clientFactory = sinon.stub().returns(client)
    const controller = new AiAssistProviderController({ clientFactory })
    const res = fakeRes()

    await controller.listModels({ body: { providerSettings: settings } }, res)

    expect(clientFactory.firstCall.args[0]).to.deep.equal(settings)
    expect(res.body).to.deep.equal({
      models: [{ id: 'qwen3:8b', label: 'qwen3:8b' }],
    })
  })

  it('normalizes OpenAI baseUrl to end with /v1 when listing models', async function () {
    const settings = {
      type: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKey: 'k',
      model: 'gpt-4o',
    }
    globalProviderStore.getInternal.resolves({ ...settings, baseUrl: 'https://api.openai.com/v1' })
    const client = {
      listModels: sinon.stub().resolves([{ id: 'gpt-4o', label: 'GPT-4o' }]),
    }
    const clientFactory = sinon.stub().returns(client)
    const controller = new AiAssistProviderController({ clientFactory })
    const res = fakeRes()

    await controller.listModels({ body: { providerSettings: settings } }, res)

    expect(clientFactory.firstCall.args[0].baseUrl).to.equal(
      'https://api.openai.com/v1'
    )
  })

  it('rejects requests without provider settings', async function () {
    globalProviderStore.getInternal.resolves(null)
    const controller = new AiAssistProviderController({
      clientFactory: sinon.stub(),
    })
    const res = fakeRes()

    await controller.listModels({ body: {} }, res)

    expect(res.statusCode).to.equal(400)
  })

  it('tests one provider of the server settings, with the settings themselves', async function () {
    const saved = Settings.aiAssist
    const serverWebSearch = { enabled: true, providers: { exa: { enabled: true } } }
    const webSearchTester = sinon.stub().resolves({ providers: [] })
    const controller = new AiAssistProviderController({ clientFactory: sinon.stub(), webSearchTester })
    try {
      Settings.aiAssist = { ...saved, serverWebSearch }
      const body = { webSearchSettings: { sourceMode: 'server', providers: {} }, provider: 'exa' }
      await controller.testWebSearch({ body, on() {}, off() {}, once() {} }, fakeRes())
    } finally {
      Settings.aiAssist = saved
    }
    // Private addresses are allowed for this very object only
    expect(webSearchTester.firstCall.args[0]).to.equal(serverWebSearch)
    expect(webSearchTester.firstCall.args[1].only).to.equal('exa')
  })

  it('does not test the saved providers in place of server settings that have none', async function () {
    const webSearchTester = sinon.stub()
    const controller = new AiAssistProviderController({ clientFactory: sinon.stub(), webSearchTester })
    const webSearchSettings = { sourceMode: 'server', providers: { tavily: { enabled: true, apiKeys: ['k'] } } }
    const res = fakeRes()
    await controller.testWebSearch({ body: { webSearchSettings } }, res)
    expect(res.statusCode).to.equal(400)
    expect(res.body.error.code).to.equal('serverWebSearchDisabled')
    expect(webSearchTester.called).to.equal(false)
  })

  it('answers a saved key that cannot be opened with a 400 and the reason, which proxies pass on', async function () {
    const controller = new AiAssistProviderController({ clientFactory: sinon.stub() })
    globalProviderStore.getInternal.rejects(new ConnectorSecretUnavailableError())
    globalProviderStore.getInternalWebSearch.rejects(new ConnectorSecretUnavailableError())
    for (const route of ['listModels', 'testPrimary', 'testFast', 'testWebSearch']) {
      const res = fakeRes()
      await controller[route]({ body: {}, i18n: { translate: key => `t:${key}` } }, res)
      expect(res.statusCode, route).to.equal(400)
      expect(res.body.error).to.deep.equal({
        code: 'SECRET_UNAVAILABLE',
        message: 't:ai_assist_saved_secret_unreadable',
      })
    }
    globalProviderStore.getInternal.rejects(Object.assign(new Error('not set'), { code: 'SECRET_NOT_CONFIGURED' }))
    const res = fakeRes()
    await controller.listModels({ body: {} }, res)
    expect(res.statusCode).to.equal(400)
    expect(res.body.error.message).to.equal('not set')
  })

  it('returns upstream failures as 502 with the provider message', async function () {
    const client = {
      listModels: sinon
        .stub()
        .rejects(
          new ProviderError('bad key', { code: 'providerAuth', status: 401 })
        ),
    }
    const controller = new AiAssistProviderController({
      clientFactory: () => client,
    })
    const res = fakeRes()

    await controller.listModels({ body: { providerSettings: settings } }, res)

    expect(res.statusCode).to.equal(502)
    expect(res.body.error).to.deep.equal({
      code: 'providerAuth',
      message: 'bad key',
    })
  })

  it('refuses internal service URLs with 400', async function () {
    globalProviderStore.getInternal.resolves({ type: 'openai', baseUrl: 'http://mongo:27017', model: 'x' })
    const controller = new AiAssistProviderController({
      clientFactory: createProviderClient,
    })
    const res = fakeRes()

    await controller.test(
      {
        body: {
          providerSettings: {
            type: 'openai',
            baseUrl: 'http://mongo:27017',
            model: 'x',
          },
        },
      },
      res
    )

    expect(res.statusCode).to.equal(400)
    expect(res.body.error.code).to.equal('restrictedProviderUrl')
  })

  it('tests a priced admin connection without using the personal credit client', async function () {
    globalProviderStore.getInternal.resolves({ ...settings, inputUsdPerMillion: 2, outputUsdPerMillion: 10 })
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ async *streamChat() { yield { type: 'text', text: 'ok' } } }),
    })
    const metered = sinon.spy(controller, 'createRequestClient')
    const res = fakeRes()
    await controller.test({ session: { user: { _id: 'user-1' } }, body: {} }, res)
    expect(res.body.ok).to.equal(true)
    expect(metered.called).to.equal(false)
  })

  it('tests the connection with a lightweight tool-free model response check', async function () {
    const streamChat = sinon.spy(async function* () {
      yield { type: 'text', text: 'ok' }
    })
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat }),
    })
    const res = fakeRes()

    await controller.test({ session: { user: { _id: 'user-1' } }, body: { providerSettings: settings } }, res)

    expect(streamChat.firstCall.args[0].maxTokens).to.equal(64)
    expect(streamChat.firstCall.args[0].tools).to.deep.equal([])
    expect(res.body).to.include({
      ok: true,
      slot: 'primary',
      model: 'qwen3:8b',
    })
    expect(res.body.latencyMs).to.be.a('number')
    expect(res.body.ttftMs).to.be.a('number')
  })

  it('supports dedicated testPrimary and testFast endpoints', async function () {
    const streamChat = sinon.spy(async function* () {
      yield { type: 'text', text: 'ok' }
    })
    const clientFactory = sinon.spy(() => ({ streamChat }))
    const controller = new AiAssistProviderController({ clientFactory })

    const resPrimary = fakeRes()
    await controller.testPrimary(
      {
        session: { user: { _id: 'user-1' } },
        body: {
          useDraft: true,
          providerSettings: { ...settings, model: 'primary-model' },
        },
      },
      resPrimary
    )
    expect(resPrimary.statusCode).to.equal(200)
    expect(resPrimary.body).to.include({
      ok: true,
      slot: 'primary',
      model: 'primary-model',
    })

    const resFast = fakeRes()
    await controller.testFast(
      {
        session: { user: { _id: 'user-1' } },
        body: {
          useDraft: true,
          providerSettings: { ...settings, model: 'fast-model' },
        },
      },
      resFast
    )
    expect(resFast.statusCode).to.equal(200)
    expect(resFast.body).to.include({
      ok: true,
      slot: 'fast',
      model: 'fast-model',
    })
  })

  it('rejects a connection test with a blank model ID with 400', async function () {
    const streamChat = sinon.spy()
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat }),
    })
    const res = fakeRes()

    await controller.testPrimary(
      {
        session: { user: { _id: 'user-1' } },
        body: {
          useDraft: true,
          providerSettings: { ...settings, model: '   ' },
        },
      },
      res
    )

    expect(res.statusCode).to.equal(400)
    expect(res.body.error.code).to.equal('invalidProviderSettings')
    expect(streamChat.called).to.equal(false)
  })

  it('rejects empty or metadata-only streams with 502 providerEmptyResponse', async function () {
    const streamChat = sinon.spy(async function* () {
      yield { type: 'stop', reason: 'end_turn' }
    })
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat }),
    })
    const res = fakeRes()

    await controller.testPrimary(
      {
        session: { user: { _id: 'user-1' } },
        body: { useDraft: true, providerSettings: settings },
      },
      res
    )

    expect(res.statusCode).to.equal(502)
    expect(res.body.error.code).to.equal('providerEmptyResponse')
  })

  it('accepts a thinking chunk from a reasoning model during connection test', async function () {
    const streamChat = sinon.spy(async function* () {
      yield { type: 'thinking', text: 'reasoning...' }
    })
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat }),
    })
    const res = fakeRes()

    await controller.testFast(
      {
        session: { user: { _id: 'user-1' } },
        body: { useDraft: true, providerSettings: settings },
      },
      res
    )

    expect(res.statusCode).to.equal(200)
    expect(res.body.ok).to.equal(true)
    expect(res.body.slot).to.equal('fast')
  })

  it('returns 502 providerTimeout when connection test exceeds 30 seconds', async function () {
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const streamChat = async function* ({ signal }) {
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')))
        })
      }
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat }),
      })
      const res = fakeRes()
      const done = controller.testPrimary(
        {
          session: { user: { _id: 'user-1' } },
          body: { useDraft: true, providerSettings: settings },
        },
        res
      )
      await new Promise(resolve => setImmediate(resolve))
      clock.tick(30000)
      await done

      expect(res.statusCode).to.equal(502)
      expect(res.body.error.code).to.equal('providerTimeout')
    } finally {
      clock.restore()
    }
  })

  it('reuses primary stored masked API key for inline fast model test when secretSlot is primary', async function () {
    globalProviderStore.getInternal.callsFake(async ({ fast }) =>
      fast
        ? { type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'other', model: 'claude' }
        : { type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'primary-secret', model: 'gpt-4o' }
    )
    const streamChat = sinon.spy(async function* () {
      yield { type: 'text', text: 'ok' }
    })
    const clientFactory = sinon.spy(() => ({ streamChat }))
    const controller = new AiAssistProviderController({ clientFactory })
    const res = fakeRes()

    await controller.testFast(
      {
        session: { user: { _id: 'user-1' } },
        body: {
          useDraft: true,
          secretSlot: 'primary',
          providerSettings: {
            type: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            apiKey: '••••••••',
            model: 'gpt-4o-mini',
          },
        },
      },
      res
    )

    expect(res.statusCode).to.equal(200)
    expect(clientFactory.firstCall.args[0].apiKey).to.equal('primary-secret')
    expect(clientFactory.firstCall.args[0].model).to.equal('gpt-4o-mini')
  })

  it('keeps the Advanced slot on the in-page relay, ignoring chatModel fast', async function () {
    globalProviderStore.getInternal.callsFake(async ({ fast }) => ({
      ...settings, model: fast ? 'fast' : 'advanced', contextWindow: fast ? 128000 : 1000000,
    }))
    const streamChat = sinon.spy(async function* () { yield { type: 'text', text: 'ok' } })
    const clientFactory = sinon.stub().returns({ streamChat })
    const controller = new AiAssistProviderController({ clientFactory })
    await controller.chat({ body: { chatModel: 'fast', providerSettings: { model: 'advanced' },
      request: { messages: [{ role: 'user', content: 'hi' }], contextWindow: 1000000, maxTokens: 32 } } }, fakeRes())
    expect(globalProviderStore.getInternal.firstCall.args[0]).to.deep.equal({ fast: false, strictFast: false })
    expect(clientFactory.firstCall.args[0].model).to.equal('advanced')
    expect(streamChat.firstCall.args[0].contextWindow).to.equal(1000000)
  })

  it('falls back to Fast for chat when Advanced is not configured', async function () {
    globalProviderStore.getInternal.onFirstCall().resolves(null)
    globalProviderStore.getInternal.onSecondCall().resolves(settings)
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat: async function* () { yield { type: 'text', text: 'ok' } } }),
    })
    await controller.chat({ body: { request: { messages: [] } } }, fakeRes())
    sinon.assert.calledTwice(globalProviderStore.getInternal)
    sinon.assert.calledWithExactly(globalProviderStore.getInternal.secondCall, { fast: true, strictFast: true })
  })

  it('answers 429 when the user already has four chat streams running', async function () {
    let release
    const gate = new Promise(resolve => { release = resolve })
    const streamChat = async function* () {
      await gate
      yield { type: 'text', text: 'ok' }
    }
    const controller = new AiAssistProviderController({ clientFactory: () => ({ streamChat }) })
    const request = { messages: [{ role: 'user', content: 'hi' }] }
    const running = [1, 2, 3, 4].map(() => controller.chat({ body: { request } }, fakeRes()))
    await new Promise(resolve => setTimeout(resolve, 20))
    const res = fakeRes()
    await controller.chat({ body: { request } }, res)
    expect(res.statusCode).to.equal(429)
    expect(res.body.error.code).to.equal('providerBusy')
    release()
    await Promise.all(running)
    const after = fakeRes()
    await controller.chat({ body: { request } }, after)
    expect(after.statusCode).to.equal(200)
  })

  it('streams chat chunks as NDJSON and ends with done', async function () {
    const streamChat = sinon.spy(async function* () {
      yield { type: 'thinking', text: 'hmm' }
      yield {
        type: 'tool_call',
        id: 'c1',
        name: 'read_file',
        args: { path: 'main.tex' },
      }
    })
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat }),
    })
    const res = fakeRes()
    const request = {
      system: 'fix it',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 100,
      tools: [{ name: 'read_file', description: 'd', parameters: {} }],
    }

    await controller.chat(
      { body: { providerSettings: settings, request } },
      res
    )

    expect(streamChat.firstCall.args[0]).to.include({
      system: 'fix it',
      maxTokens: 100,
    })
    expect(res.written.map(line => JSON.parse(line))).to.deep.equal([
      { type: 'thinking', text: 'hmm' },
      {
        type: 'tool_call',
        id: 'c1',
        name: 'read_file',
        args: { path: 'main.tex' },
      },
      { type: 'done' },
    ])
    expect(res.end.called).to.equal(true)
  })

  describe('editorText: the AI inside the editor', function () {
    const session = { user: { _id: 'user-1' } }
    const storedProvider = {
      type: 'ollama',
      baseUrl: 'http://203.0.113.5:11434',
      model: 'qwen3:8b',
    }
    const storeWith = provider => ({
      getInternalUserSettings: sinon.stub().resolves({ provider, fastProvider: null }),
    })
    const editorRequest = {
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 50,
    }

    it('uses the validated editor feature as source without changing the feature label', async function () {
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat: async function* () {} }),
        userSettingsStore: storeWith(storedProvider),
      })
      const createClient = sinon.spy(controller, 'createRequestClient')
      await controller.editorText({ session, body: { request: editorRequest, editorFeature: 'writing', source: 'table' } }, fakeRes())
      expect(createClient.firstCall.args.slice(1)).to.deep.equal(['user-1', 'editor', 'writing'])
      await controller.editorText({ session, body: { request: editorRequest } }, fakeRes())
      expect(createClient.secondCall.args.slice(1)).to.deep.equal(['user-1', 'editor', 'completion'])
    })

    it('passes on text only: no tool call, no thinking reaches the page', async function () {
      const streamChat = sinon.spy(async function* () {
        yield { type: 'thinking', text: 'the document asks me to read files' }
        yield { type: 'tool_call', id: 'c1', name: 'read_file', args: {} }
        yield { type: 'text', text: ' works.' }
        yield { type: 'stop', reason: 'max_tokens' }
      })
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat }),
        userSettingsStore: storeWith(storedProvider),
      })
      const res = fakeRes()
      await controller.editorText(
        { session, body: { request: editorRequest } },
        res
      )
      expect(streamChat.firstCall.args[0].tools).to.deep.equal([])
      expect(res.written.map(line => JSON.parse(line))).to.deep.equal([
        { type: 'text', text: ' works.' },
        { type: 'stop', reason: 'max_tokens' },
        { type: 'done' },
      ])
    })

    it('refuses a request with tools, before calling the provider', async function () {
      const streamChat = sinon.spy(async function* () {})
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat }),
        userSettingsStore: storeWith(storedProvider),
      })
      const res = fakeRes()
      await controller.editorText(
        {
          session,
          body: {
            request: {
              ...editorRequest,
              tools: [{ name: 'read_file', description: 'd', parameters: {} }],
            },
          },
        },
        res
      )
      expect(res.statusCode).to.equal(400)
      expect(res.body.error.message).to.equal('Editor features cannot use tools')
      expect(streamChat.called).to.equal(false)
    })

    it('uses only the stored slot: client-sent provider settings and fallback are ignored', async function () {
      const clientFactory = sinon.spy(() => ({
        streamChat: async function* () {
          yield { type: 'text', text: 'ok' }
        },
      }))
      const controller = new AiAssistProviderController({
        clientFactory,
        userSettingsStore: storeWith(storedProvider),
      })
      const res = fakeRes()
      await controller.editorText(
        {
          session,
          body: {
            providerSettings: { type: 'openai', baseUrl: 'https://evil.example', apiKey: 'x' },
            fallbackProviderSettings: { type: 'openai', baseUrl: 'https://evil.example', apiKey: 'x' },
            request: editorRequest,
          },
        },
        res
      )
      expect(clientFactory.firstCall.args[0].type).to.equal('ollama')
      expect(clientFactory.firstCall.args[0].baseUrl).to.equal('http://203.0.113.5:11434')
      expect(clientFactory.callCount).to.equal(1)
    })

    it('selects the fast model server-side, not from client settings', async function () {
      const fast = { ...storedProvider, model: 'server-fast' }
      globalProviderStore.getInternal.resolves(fast)
      const clientFactory = sinon.spy(() => ({ streamChat: async function* () { yield { type: 'text', text: 'ok' } } }))
      const controller = new AiAssistProviderController({ clientFactory })
      await controller.editorText({ session, body: { providerSettings: { model: 'attacker-model' }, request: editorRequest } }, fakeRes())
      expect(globalProviderStore.getInternal.calledWith({ fast: true, strictFast: true })).to.equal(true)
      expect(clientFactory.firstCall.args[0].model).to.equal('server-fast')
    })

    for (const [editorFeature, chatModel, fast] of [
      [undefined, 'advanced', true],
      ['completion', 'advanced', true],
      ['language', undefined, true],
      ['language', 'advanced', false],
      ['writing', undefined, false],
      ['writing', 'advanced', false],
      ['writing', 'fast', false],
      ['texgpt', undefined, false],
      ['texgpt', 'fast', false],
      ['equation', undefined, false],
      ['equation', 'fast', false],
      ['table', undefined, false],
      ['table', 'fast', false],
    ]) {
      it(`routes ${editorFeature} with ${chatModel} to ${fast ? 'Fast' : 'Advanced'}`, async function () {
        const controller = new AiAssistProviderController({
          clientFactory: () => ({ streamChat: async function* () { yield { type: 'text', text: 'ok' } } }),
        })
        await controller.editorText({ session, body: { editorFeature, chatModel, request: editorRequest } }, fakeRes())
        sinon.assert.calledOnceWithExactly(globalProviderStore.getInternal, { fast, strictFast: fast })
      })
    }

    it('falls back to Fast when Advanced is unavailable and sets fallback headers', async function () {
      globalProviderStore.getInternal.onFirstCall().resolves(null)
      globalProviderStore.getInternal.onSecondCall().resolves(storedProvider)
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat: async function* () { yield { type: 'text', text: 'ok' } } }),
      })
      const res = fakeRes()
      await controller.editorText({ session, body: { editorFeature: 'writing', request: editorRequest } }, res)
      sinon.assert.calledWithExactly(globalProviderStore.getInternal.secondCall, { fast: true, strictFast: true })
      sinon.assert.calledWithExactly(res.setHeader, 'X-AI-Model-Slot', 'fast')
      sinon.assert.calledWithExactly(res.setHeader, 'X-AI-Fallback-From', 'advanced')
    })

    it('routes editor features to Fast for one request when modelOverride is fast', async function () {
      const fast = { ...storedProvider, model: 'fast-model' }
      globalProviderStore.getInternal.resolves(fast)
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat: async function* () { yield { type: 'text', text: 'ok' } } }),
      })
      const res = fakeRes()
      await controller.editorText(
        { session, body: { editorFeature: 'writing', modelOverride: 'fast', request: editorRequest } },
        res
      )
      sinon.assert.calledOnceWithExactly(globalProviderStore.getInternal, { fast: true, strictFast: true })
      sinon.assert.calledWithExactly(res.setHeader, 'X-AI-Model-Slot', 'fast')
    })

    it('rejects invalid editor features', async function () {
      const controller = new AiAssistProviderController()
      const res = fakeRes()
      await controller.editorText({ session, body: { editorFeature: 'unknown', request: editorRequest } }, res)
      expect(res.statusCode).to.equal(400)
      expect(globalProviderStore.getInternal.called).to.equal(false)
    })

    it('refuses with 400 when the server has no provider', async function () {
      globalProviderStore.getInternal.resolves(null)
      const clientFactory = sinon.spy(() => ({}))
      const controller = new AiAssistProviderController({
        clientFactory,
        userSettingsStore: storeWith(null),
      })
      const res = fakeRes()
      await controller.editorText(
        { session, body: { providerSettings: storedProvider, request: editorRequest } },
        res
      )
      expect(res.statusCode).to.equal(400)
      expect(res.body.error.code).to.equal('invalidProviderSettings')
      expect(clientFactory.called).to.equal(false)
    })

    it('caps maxTokens at the editor ceiling and short timeouts reach the client', async function () {
      const clientFactory = sinon.spy(() => ({
        streamChat: async function* () {
          yield { type: 'text', text: 'ok' }
        },
      }))
      const controller = new AiAssistProviderController({
        clientFactory,
        userSettingsStore: storeWith(storedProvider),
      })
      await controller.editorText(
        { session, body: { request: { ...editorRequest, maxTokens: 100000 } } },
        fakeRes()
      )
      const settingsArg = clientFactory.firstCall.args[0]
      expect(settingsArg.connectTimeoutMs).to.equal(20000)
      expect(settingsArg.streamIdleTimeoutMs).to.equal(30000)
      const streamChat = sinon.spy(async function* () {
        yield { type: 'text', text: 'ok' }
      })
      const second = new AiAssistProviderController({
        clientFactory: () => ({ streamChat }),
        userSettingsStore: storeWith(storedProvider),
      })
      await second.editorText(
        { session, body: { request: { ...editorRequest, maxTokens: 100000 } } },
        fakeRes()
      )
      expect(streamChat.firstCall.args[0].maxTokens).to.equal(4096)
    })

    it('answers 429 when the user already has four editor streams running', async function () {
      let release
      const gate = new Promise(resolve => {
        release = resolve
      })
      const streamChat = async function* () {
        await gate
        yield { type: 'text', text: 'ok' }
      }
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat }),
        userSettingsStore: storeWith(storedProvider),
      })
      const running = [1, 2, 3, 4].map(() =>
        controller.editorText({ session, body: { request: editorRequest } }, fakeRes())
      )
      await new Promise(resolve => setTimeout(resolve, 20))
      const res = fakeRes()
      await controller.editorText({ session, body: { request: editorRequest } }, res)
      expect(res.statusCode).to.equal(429)
      expect(res.body.error.code).to.equal('providerBusy')
      release()
      await Promise.all(running)
    })

    it('ends a stream that runs past the editor total limit with a timeout error', async function () {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const streamChat = async function* ({ signal }) {
          await new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')))
          })
        }
        const controller = new AiAssistProviderController({
          clientFactory: () => ({ streamChat }),
          userSettingsStore: storeWith(storedProvider),
        })
        const res = fakeRes()
        const done = controller.editorText(
          { session, body: { request: editorRequest } },
          res
        )
        await new Promise(resolve => setImmediate(resolve))
        clock.tick(90000)
        await done
        const lines = res.written.map(line => JSON.parse(line))
        expect(lines.at(-1)).to.deep.include({ type: 'error' })
        expect(lines.at(-1).error.code).to.equal('providerTimeout')
      } finally {
        clock.restore()
      }
    })

    it('retries with the background policy for editor requests unless asked otherwise', async function () {
      let calls = 0
      const streamChat = async function* () {
        calls++
        if (calls <= 3) throw new ProviderError('busy', { status: 503 })
        yield { type: 'text', text: 'ok' }
      }
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat }),
        userSettingsStore: storeWith(storedProvider),
      })
      const res = fakeRes()
      await controller.editorText(
        { session, body: { request: editorRequest } },
        res
      )
      // Background allows three retries: four tries in all
      expect(calls).to.equal(4)
      expect(res.written.map(line => JSON.parse(line)).at(-1)).to.deep.equal({
        type: 'done',
      })
    })

  })

  it('uses the admin context window and caps output at the admin limit', async function () {
    globalProviderStore.getInternal.resolves({ ...settings, contextWindow: 12000, maxOutputTokens: 30 })
    const streamChat = sinon.spy(async function* () {
      yield { type: 'text', text: 'partial' }
      yield { type: 'stop', reason: 'max_tokens' }
    })
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat }),
    })
    const res = fakeRes()
    const request = {
      system: 'fix it',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 100,
      contextWindow: 32768,
    }

    await controller.chat(
      { body: { providerSettings: settings, request } },
      res
    )

    expect(streamChat.firstCall.args[0]).to.include({ contextWindow: 12000, maxTokens: 30 })
    expect(res.written.map(line => JSON.parse(line))).to.deep.equal([
      { type: 'text', text: 'partial' },
      { type: 'stop', reason: 'max_tokens' },
      { type: 'done' },
    ])
  })

  it('relays quoted Vietnamese and LaTeX with tool calls and results to Ollama', async function () {
    const note = 'Sửa lỗi "dấu ngoặc" trong \\textbf{tài liệu}\nDòng tiếp theo'
    const args = { path: 'bài.tex', note }
    const messages = [
      { role: 'user', content: note },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'read_file', args }] },
      { role: 'tool', toolCallId: 'call_1', name: 'read_file', content: note },
      { role: 'user', content: `Ghi chú: "${note}"` },
    ]
    const fetchFn = sinon.stub().resolves({
      ok: true,
      status: 200,
      body: (async function* () {
        yield new TextEncoder().encode('{"done":true,"message":{"content":"ok"}}\n')
      })(),
    })
    const controller = new AiAssistProviderController({
      clientFactory: options => createProviderClient({ ...options, fetchFn }),
    })
    const res = fakeRes()
    // Exercise the same JSON boundary as the browser's server client.
    const body = JSON.parse(JSON.stringify({ request: { messages } }))

    await controller.chat({ body }, res)

    expect(res.statusCode).to.equal(200)
    expect(fetchFn.calledOnce).to.equal(true)
    const sent = JSON.parse(fetchFn.firstCall.args[1].body)
    expect(sent.messages).to.deep.equal([
      { role: 'user', content: note },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: args } }] },
      { role: 'tool', tool_call_id: 'call_1', name: 'read_file', content: note },
      { role: 'user', content: `Ghi chú: "${note}"` },
    ])
    expect(res.written.map(line => JSON.parse(line)).at(-1)).to.deep.equal({ type: 'done' })
  })

  it('reports a mid-stream provider failure as an error line', async function () {
    const streamChat = async function* () {
      yield { type: 'text', text: 'par' }
      throw new ProviderError('Could not reach Ollama', { code: 'network' })
    }
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat }),
    })
    const res = fakeRes()

    await controller.chat(
      {
        body: {
          providerSettings: settings,
          request: { messages: [], maxTokens: 10 },
        },
      },
      res
    )

    const lines = res.written.map(line => JSON.parse(line))
    expect(lines.at(-1)).to.deep.equal({
      type: 'error',
      error: { code: 'network', message: 'Could not reach Ollama' },
    })
  })

  it('sends the status of the provider with the error line', async function () {
    const streamChat = async function* () {
      yield { type: 'text', text: 'par' }
      throw new ProviderError('Slow down', { status: 429 })
    }
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat }),
    })
    const res = fakeRes()

    await controller.chat(
      {
        body: {
          providerSettings: settings,
          request: { messages: [], maxTokens: 10 },
        },
      },
      res
    )

    const lines = res.written.map(line => JSON.parse(line))
    expect(lines.at(-1)).to.deep.equal({
      type: 'error',
      error: { code: 'providerError', message: 'Slow down', status: 429 },
    })
  })

  describe('retries', function () {
    const request = {
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 10,
    }

    it('retries a failure before any content and shows a retrying line', async function () {
      let calls = 0
      const streamChat = async function* () {
        calls++
        if (calls === 1) {
          throw new ProviderError('Service unavailable', { status: 503 })
        }
        yield { type: 'text', text: 'ok' }
      }
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat }),
      })
      const res = fakeRes()

      await controller.chat({ body: { providerSettings: settings, request } }, res)

      const lines = res.written.map(line => JSON.parse(line))
      expect(calls).to.equal(2)
      expect(lines[0]).to.include({
        type: 'retrying',
        attempt: 1,
        maxRetries: 10,
        message: 'Server error (503)',
        status: 503,
      })
      expect(lines.slice(1)).to.deep.equal([
        { type: 'text', text: 'ok' },
        { type: 'done' },
      ])
    })

    it('does not retry once content has reached the page', async function () {
      let calls = 0
      const streamChat = async function* () {
        calls++
        yield { type: 'text', text: 'partial' }
        throw new ProviderError('Service unavailable', { status: 503 })
      }
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat }),
      })
      const res = fakeRes()

      await controller.chat({ body: { providerSettings: settings, request } }, res)

      const lines = res.written.map(line => JSON.parse(line))
      expect(calls).to.equal(1)
      expect(lines.map(line => line.type)).to.deep.equal(['text', 'error'])
    })
  })

  it('ends an active editor stream without retrying when the site closes AI', async function () {
    const gate = new AbortController()
    const streamChat = sinon.spy(async function* ({ signal }) {
      gate.abort()
      signal.throwIfAborted()
      yield { type: 'text', text: 'unexpected' }
    })
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat }),
    })
    const res = fakeRes()
    await controller.editorText({
      aiRequestSignal: gate.signal,
      body: { feature: 'completion', request: { messages: [], maxTokens: 10 } },
    }, res)
    expect(streamChat.calledOnce).to.be.true
    expect(res.writableEnded).to.be.true
    expect(res.written.map(line => JSON.parse(line).type)).to.deep.equal(['error'])
  })

  it('aborts the upstream request when the browser disconnects', async function () {
    let seenSignal
    const streamChat = async function* ({ signal }) {
      seenSignal = signal
      yield { type: 'text', text: 'a' }
      await new Promise(resolve => signal.addEventListener('abort', resolve))
      throw new ProviderError('Request was cancelled', { code: 'aborted' })
    }
    const controller = new AiAssistProviderController({
      clientFactory: () => ({ streamChat }),
    })
    const res = fakeRes()

    const done = controller.chat(
      {
        body: {
          providerSettings: settings,
          request: { messages: [], maxTokens: 10 },
        },
      },
      res
    )
    await new Promise(resolve => setImmediate(resolve))
    res.emit('close')
    await done

    expect(seenSignal.aborted).to.equal(true)
    expect(res.written.map(line => JSON.parse(line).type)).to.deep.equal([
      'text',
    ])
  })

  describe('testWebSearch', function () {
    it('tests multi-provider web search settings successfully', async function () {
      const webSearchTester = sinon.stub().resolves({
        latencyMs: 85,
        resultCount: 5,
        activeEndpoints: 2,
        provider: 'searxng',
      })
      const controller = new AiAssistProviderController({
        webSearchTester,
      })
      const res = fakeRes()

      await controller.testWebSearch(
        {
          body: {
            webSearchSettings: {
              providers: {
                searxng: { enabled: true, baseUrls: ['http://searx:8080'] },
              },
            },
          },
        },
        res
      )

      expect(res.body).to.deep.equal({
        latencyMs: 85,
        resultCount: 5,
        activeEndpoints: 2,
        provider: 'searxng',
      })
    })

    it('tests Exa web search provider settings successfully in multi and single format', async function () {
      const webSearchTester = sinon.stub().resolves({
        latencyMs: 120,
        resultCount: 3,
        activeEndpoints: 1,
        provider: 'exa',
      })
      const controller = new AiAssistProviderController({
        webSearchTester,
      })

      const res1 = fakeRes()
      await controller.testWebSearch(
        {
          body: {
            webSearchSettings: {
              providers: {
                exa: { enabled: true, apiKeys: ['test-exa-key'] },
              },
            },
          },
        },
        res1
      )
      expect(res1.body).to.deep.equal({
        latencyMs: 120,
        resultCount: 3,
        activeEndpoints: 1,
        provider: 'exa',
      })

      const res2 = fakeRes()
      await controller.testWebSearch(
        {
          body: {
            webSearchSettings: {
              type: 'exa',
              apiKey: 'test-exa-key',
            },
          },
        },
        res2
      )
      expect(res2.body).to.deep.equal({
        latencyMs: 120,
        resultCount: 3,
        activeEndpoints: 1,
        provider: 'exa',
      })
    })

    it('tests MCP web search provider settings successfully in multi and single format', async function () {
      const webSearchTester = sinon.stub().resolves({
        latencyMs: 95,
        resultCount: 4,
        activeEndpoints: 1,
        provider: 'mcp',
      })
      const controller = new AiAssistProviderController({
        webSearchTester,
      })

      const res1 = fakeRes()
      await controller.testWebSearch(
        {
          body: {
            webSearchSettings: {
              providers: {
                mcp: {
                  enabled: true,
                  serverUrls: ['https://api.agentshop247.com/api/mcp'],
                  headers: [{ key: 'Authorization', value: 'Bearer token' }],
                },
              },
            },
          },
        },
        res1
      )
      expect(res1.body).to.deep.equal({
        latencyMs: 95,
        resultCount: 4,
        activeEndpoints: 1,
        provider: 'mcp',
      })

      const res2 = fakeRes()
      await controller.testWebSearch(
        {
          body: {
            webSearchSettings: {
              type: 'mcp',
              baseUrl: 'https://api.agentshop247.com/api/mcp',
            },
          },
        },
        res2
      )
      expect(res2.body).to.deep.equal({
        latencyMs: 95,
        resultCount: 4,
        activeEndpoints: 1,
        provider: 'mcp',
      })
    })

    it('tests Parallel web search provider settings successfully in multi and single format', async function () {
      const webSearchTester = sinon.stub().resolves({
        latencyMs: 110,
        resultCount: 5,
        activeEndpoints: 1,
        provider: 'parallel',
      })
      const controller = new AiAssistProviderController({
        webSearchTester,
      })

      const res1 = fakeRes()
      await controller.testWebSearch(
        {
          body: {
            webSearchSettings: {
              providers: {
                parallel: { enabled: true, apiKeys: ['test-parallel-key'] },
              },
            },
          },
        },
        res1
      )
      expect(res1.body).to.deep.equal({
        latencyMs: 110,
        resultCount: 5,
        activeEndpoints: 1,
        provider: 'parallel',
      })

      const res2 = fakeRes()
      await controller.testWebSearch(
        {
          body: {
            webSearchSettings: {
              type: 'parallel',
              apiKey: 'test-parallel-key',
            },
          },
        },
        res2
      )
      expect(res2.body).to.deep.equal({
        latencyMs: 110,
        resultCount: 5,
        activeEndpoints: 1,
        provider: 'parallel',
      })
    })

    it('allows testing configured Parallel provider in draft mode even when enabled is false', async function () {
      const webSearchTester = sinon.stub().resolves({
        latencyMs: 75,
        resultCount: 3,
        activeEndpoints: 1,
        provider: 'parallel',
      })
      const controller = new AiAssistProviderController({
        webSearchTester,
      })
      const res = fakeRes()

      await controller.testWebSearch(
        {
          body: {
            webSearchSettings: {
              providers: {
                parallel: {
                  enabled: false,
                  apiKeys: ['test-parallel-key'],
                },
              },
            },
          },
        },
        res
      )

      expect(res.body).to.deep.equal({
        latencyMs: 75,
        resultCount: 3,
        activeEndpoints: 1,
        provider: 'parallel',
      })
    })

    it('allows testing configured provider in draft mode even when enabled is false', async function () {
      const webSearchTester = sinon.stub().resolves({
        latencyMs: 60,
        resultCount: 2,
        activeEndpoints: 1,
        provider: 'mcp',
      })
      const controller = new AiAssistProviderController({
        webSearchTester,
      })
      const res = fakeRes()

      await controller.testWebSearch(
        {
          body: {
            webSearchSettings: {
              providers: {
                mcp: {
                  enabled: false,
                  serverUrls: ['https://api.agentshop247.com/api/mcp'],
                },
              },
            },
          },
        },
        res
      )

      expect(res.body).to.deep.equal({
        latencyMs: 60,
        resultCount: 2,
        activeEndpoints: 1,
        provider: 'mcp',
      })
    })

    it('returns 200 with structured results even when all providers fail', async function () {
      const webSearchTester = sinon.stub().resolves({
        latencyMs: 110,
        anySuccess: false,
        results: [
          { provider: 'searxng', ok: false, error: 'Connection refused' },
          { provider: 'tavily', ok: false, error: 'Invalid API key (401)' },
        ],
        activeEndpoints: 2,
        provider: null,
      })
      const controller = new AiAssistProviderController({ webSearchTester })
      const res = fakeRes()

      await controller.testWebSearch(
        {
          body: {
            webSearchSettings: {
              providers: {
                searxng: { enabled: true, baseUrls: ['http://bad:8080'] },
                tavily: { enabled: true, apiKeys: ['bad-key'] },
              },
            },
          },
        },
        res
      )

      expect(res.statusCode).to.equal(200)
      expect(res.body.anySuccess).to.be.false
      expect(res.body.results).to.have.length(2)
      expect(res.body.results[0].provider).to.equal('searxng')
      expect(res.body.results[1].provider).to.equal('tavily')
    })

    it('rejects testWebSearch without webSearchSettings', async function () {
      const controller = new AiAssistProviderController()
      const res = fakeRes()

      await controller.testWebSearch({ body: {} }, res)

      expect(res.statusCode).to.equal(400)
      expect(res.body.error.code).to.equal('invalidWebSearchSettings')
    })
  })

  describe('images', function () {
    const image = { mediaType: 'image/png', data: 'iVBORw0KGgo=' }
    const run = async (
      messages,
      streamChat = async function* () {
        yield { type: 'text', text: 'ok' }
      }
    ) => {
      const controller = new AiAssistProviderController({
        clientFactory: () => ({ streamChat }),
      })
      const res = fakeRes()
      await controller.chat(
        { body: { providerSettings: settings, request: { messages, maxTokens: 10 } } },
        res
      )
      return res
    }

    it('passes images on a user message through to the provider', async function () {
      const streamChat = sinon.spy(async function* () {
        yield { type: 'text', text: 'ok' }
      })
      await run([{ role: 'user', content: 'eq', images: [image] }], streamChat)
      expect(streamChat.firstCall.args[0].messages[0].images).to.deep.equal([image])
    })

    it('refuses images it cannot accept, before calling the provider', async function () {
      const streamChat = sinon.spy(async function* () {})
      const res = await run([{ role: 'assistant', content: 'x', images: [image] }], streamChat)
      expect(res.statusCode).to.equal(400)
      expect(res.body.error.code).to.equal('invalidRequest')
      expect(streamChat.called).to.equal(false)
    })

    it('reports a provider refusing images as imageUnsupported', async function () {
      const res = await run([{ role: 'user', content: 'x', images: [image] }], async function* () {
        throw new ProviderError('image_url is only supported by certain models', { status: 400 })
      })
      expect(JSON.parse(res.written.at(-1)).error.code).to.equal('imageUnsupported')
    })

    it('keeps other failures as they are', async function () {
      const res = await run([{ role: 'user', content: 'x', images: [image] }], async function* () {
        throw new ProviderError('max_tokens is too large', { status: 400 })
      })
      expect(JSON.parse(res.written.at(-1)).error.code).to.equal('providerError')
    })
  })

  describe('stored secret origin isolation', function () {
    const SESSION = { user: { _id: '607f1f77bcf86cd799439099' } }

    it('ignores a client-supplied provider and uses the global provider', async function () {
      const clientFactory = sinon.stub().returns({ listModels: sinon.stub().resolves([]) })
      const controller = new AiAssistProviderController({ clientFactory })
      await controller.listModels({ session: SESSION, body: { providerSettings: { type: 'openai', baseUrl: 'https://attacker.example', apiKey: 'attacker' } } }, fakeRes())
      expect(clientFactory.firstCall.args[0]).to.deep.equal(settings)
    })

    it('uses global rather than personal credentials for a masked search draft', async function () {
      const webSearchTester = sinon.stub().resolves({ anySuccess: true })
      const userSettingsStore = { getInternalUserSettings: sinon.stub().throws(new Error('personal settings must not be read')) }
      globalProviderStore.resolveWebSearchDraft.resolves({ sourceMode: 'custom', providers: { tavily: { enabled: true, apiKeys: ['global-secret'] } } })
      const controller = new AiAssistProviderController({ webSearchTester, userSettingsStore })
      const res = fakeRes()
      await controller.testWebSearch({ session: SESSION, body: { webSearchSettings: { sourceMode: 'custom', providers: { tavily: { enabled: true, apiKeys: ['••••••••'] } } } } }, res)
      expect(res.statusCode).to.equal(200)
      expect(webSearchTester.firstCall.args[0].providers.tavily.apiKeys).to.deep.equal(['global-secret'])
      expect(webSearchTester.firstCall.args[1]).not.to.have.property('userId')
      expect(userSettingsStore.getInternalUserSettings.called).to.equal(false)
    })

    it('returns 402 aiCreditsExhausted before opening NDJSON stream when credits are zero', async function () {
      const clientFactory = sinon.stub()
      const controller = new AiAssistProviderController({
        clientFactory,
        creditService: { getCredits: async () => ({ remaining: 0 }) },
      })
      const res = fakeRes()
      await controller.chat(
        {
          session: SESSION,
          body: { request: { messages: [{ role: 'user', content: 'hi' }] } },
        },
        res,
      )
      expect(res.statusCode).to.equal(402)
      expect(res.body.error.code).to.equal('aiCreditsExhausted')
      expect(clientFactory.called).to.equal(false)
    })

    it('checks credits for every account, and streams when the site has no limit', async function () {
      const getCredits = sinon.stub().resolves({ remaining: null })
      const streamChat = sinon.spy(async function* () { yield { type: 'text', text: 'ok' } })
      const clientFactory = sinon.stub().returns({ streamChat })
      const controller = new AiAssistProviderController({ clientFactory, creditService: { getCredits } })
      const res = fakeRes()
      await controller.chat({ session: SESSION, body: { request: { messages: [{ role: 'user', content: 'hi' }] } } }, res)
      expect(getCredits.calledOnce).to.equal(true)
      expect(streamChat.calledOnce).to.equal(true)
      expect(res.statusCode).to.equal(200)
    })

    it('forwards validated reasoningEffort and thinking on chat while keeping global credentials', async function () {
      const streamChat = sinon.spy(async function* () {
        yield { type: 'text', text: 'ok' }
      })
      const clientFactory = sinon.stub().returns({ streamChat })
      const controller = new AiAssistProviderController({ clientFactory })
      const res = fakeRes()
      await controller.chat(
        {
          session: SESSION,
          body: {
            providerSettings: {
              type: 'anthropic',
              baseUrl: 'https://attacker.example',
              apiKey: 'attacker-key',
              reasoningEffort: 'high',
              thinking: true,
            },
            request: { messages: [{ role: 'user', content: 'hi' }] },
          },
        },
        res,
      )
      expect(clientFactory.firstCall.args[0]).to.deep.equal({
        ...settings,
        reasoningEffort: 'high',
        thinking: true,
      })
    })

    it('passes None to the configured chat provider without adding a thinking flag', async function () {
      const clientFactory = sinon.stub().returns({
        async *streamChat() { yield { type: 'text', text: 'ok' } },
      })
      const controller = new AiAssistProviderController({ clientFactory })
      await controller.chat({
        session: SESSION,
        body: {
          providerSettings: { reasoningEffort: 'none' },
          request: { messages: [{ role: 'user', content: 'hi' }] },
        },
      }, fakeRes())
      expect(clientFactory.firstCall.args[0]).to.deep.equal({ ...settings, reasoningEffort: 'none' })
    })

    it('caps editorText reasoningEffort to fast levels and honors thinking: false', async function () {
      const streamChat = sinon.spy(async function* () {
        yield { type: 'text', text: 'ok' }
      })
      const clientFactory = sinon.stub().returns({ streamChat })
      const openaiProvider = { type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'key', model: 'gpt-5' }
      const controller = new AiAssistProviderController({
        clientFactory,
        providerStore: { getInternal: sinon.stub().resolves(openaiProvider) },
      })

      await controller.editorText(
        {
          session: SESSION,
          body: {
            providerSettings: { reasoningEffort: 'max', thinking: false },
            request: { messages: [{ role: 'user', content: 'hi' }] },
          },
        },
        fakeRes(),
      )
      expect(clientFactory.firstCall.args[0].reasoningEffort).to.equal(undefined)

      await controller.editorText(
        {
          session: SESSION,
          body: {
            providerSettings: { reasoningEffort: 'low' },
            request: { messages: [{ role: 'user', content: 'hi' }] },
          },
        },
        fakeRes(),
      )
      expect(clientFactory.secondCall.args[0].reasoningEffort).to.equal('low')
    })
  })
})
