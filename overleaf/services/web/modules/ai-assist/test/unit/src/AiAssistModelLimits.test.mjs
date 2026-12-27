import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearModelLimitSources,
  createProviderClient,
} from '../../../app/src/AiAssistProviders.mjs'
import { createCapacityResolver } from '../../../app/src/AiAssistModelCapacity.mjs'

const reply = (body, status = 200) => ({
  ok: status < 300,
  status,
  json: async () => body,
})

// Routes by path and query. A path without a route answers 404, as a server without it does.
function fixture(routes) {
  return vi.fn(async (url, init) => {
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
    const { pathname, search } = new URL(url)
    const route = routes[pathname + search]
    if (!route) return reply({ error: { message: 'Not found' } }, 404)
    return reply(typeof route === 'function' ? route() : route)
  })
}

const requested = fetchFn => fetchFn.mock.calls.map(([url]) => url)

function resolverFor(fetchFn) {
  return createCapacityResolver({
    clientFactory: provider => createProviderClient({ ...provider, fetchFn }),
  })
}

function clientFor(fetchFn, settings) {
  return createProviderClient({ ...settings, fetchFn })
}

beforeEach(() => {
  clearModelLimitSources()
})

describe('model limits by server', function () {
  it('OpenAI official: one list request, and no request at runtime', async function () {
    const fetchFn = fixture({
      '/v1/models': { object: 'list', data: [{ id: 'gpt-5', object: 'model', owned_by: 'openai' }] },
    })
    const settings = { type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'gpt-5' }
    const resolved = await resolverFor(fetchFn)(settings)
    expect(requested(fetchFn)).toEqual([])
    expect(resolved.contextWindow).toBeUndefined()
    const models = await clientFor(fetchFn, settings).listModels()
    expect(requested(fetchFn)).toEqual(['https://api.openai.com/v1/models'])
    expect(models).toEqual([{ id: 'gpt-5', label: 'gpt-5' }])
  })

  it('Anthropic: image_input and limits from one list request', async function () {
    const fetchFn = fixture({
      '/v1/models?limit=1000': {
        data: [{
          id: 'claude-sonnet-4-5',
          display_name: 'Claude Sonnet 4.5',
          max_input_tokens: 200000,
          max_tokens: 64000,
          capabilities: { image_input: { supported: true }, thinking: { supported: true } },
        }],
        has_more: false,
      },
    })
    const settings = { type: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'k', model: 'claude-sonnet-4-5' }
    expect(await clientFor(fetchFn, settings).listModels()).toEqual([{
      id: 'claude-sonnet-4-5',
      label: 'Claude Sonnet 4.5',
      contextWindow: 200000,
      maxOutputTokens: 64000,
      supportsImages: true,
    }])
    expect(requested(fetchFn)).toEqual(['https://api.anthropic.com/v1/models?limit=1000'])
    fetchFn.mockClear()
    const resolved = await resolverFor(fetchFn)(settings)
    expect(requested(fetchFn)).toEqual(['https://api.anthropic.com/v1/models?limit=1000'])
    expect(resolved).toMatchObject({ contextWindow: 200000, supportsImages: true })
  })

  it('Gemini: the selected model only, one request', async function () {
    const fetchFn = fixture({
      '/v1beta/models/gemini-2.5-pro': {
        name: 'models/gemini-2.5-pro',
        inputTokenLimit: 1048576,
        outputTokenLimit: 65536,
      },
    })
    const settings = { type: 'google', apiKey: 'k', model: 'models/gemini-2.5-pro' }
    const resolved = await resolverFor(fetchFn)(settings)
    expect(requested(fetchFn)).toEqual([
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro',
    ])
    expect(resolved).toMatchObject({ contextWindow: 1048576, maxOutputTokens: 65536 })
  })

  it('Ollama native: the model context from /api/show, one request at runtime', async function () {
    const fetchFn = fixture({
      '/api/show': { model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 40960 } },
      '/api/tags': { models: [{ name: 'qwen3:8b' }] },
    })
    const settings = { type: 'ollama', baseUrl: 'https://llm.example.com', apiKey: '', model: 'qwen3:8b' }
    const resolved = await resolverFor(fetchFn)(settings)
    expect(requested(fetchFn)).toEqual(['https://llm.example.com/api/show'])
    expect(resolved.contextWindow).toBe(40960)
    fetchFn.mockClear()
    await clientFor(fetchFn, settings).listModels()
    expect(requested(fetchFn)).toEqual(['https://llm.example.com/api/tags'])
  })

  it('vLLM: max_model_len from the one catalog request', async function () {
    const fetchFn = fixture({
      '/v1/models': {
        object: 'list',
        data: [{ id: 'qwen3-coder', object: 'model', owned_by: 'vllm', max_model_len: 262144 }],
      },
    })
    const settings = { type: 'openai', baseUrl: 'https://llm.example.com/v1', apiKey: 'k', model: 'qwen3-coder' }
    const models = await clientFor(fetchFn, settings).listModels()
    expect(models).toEqual([{ id: 'qwen3-coder', label: 'qwen3-coder', contextWindow: 262144 }])
    expect(requested(fetchFn)).toEqual(['https://llm.example.com/v1/models'])
    fetchFn.mockClear()
    const resolved = await resolverFor(fetchFn)(settings)
    expect(requested(fetchFn)).toEqual(['https://llm.example.com/v1/models'])
    expect(resolved.contextWindow).toBe(262144)
  })

  it('llama.cpp single model: meta.n_ctx, never n_ctx_train', async function () {
    const fetchFn = fixture({
      '/v1/models': {
        object: 'list',
        data: [{
          id: 'qwen3-8b.gguf',
          object: 'model',
          owned_by: 'llamacpp',
          meta: { n_ctx_train: 262144, n_ctx: 8192, n_params: 8190000000 },
        }],
      },
    })
    const settings = { type: 'openai', baseUrl: 'https://llm.example.com/v1', apiKey: 'k', model: 'qwen3-8b.gguf' }
    const resolved = await resolverFor(fetchFn)(settings)
    expect(resolved.contextWindow).toBe(8192)
    expect(requested(fetchFn)).toEqual(['https://llm.example.com/v1/models'])
  })

  it('llama.cpp router: context_length from the one catalog request', async function () {
    const fetchFn = fixture({
      '/v1/models': { object: 'list', data: [{ id: 'router-coder', owned_by: 'llamacpp', context_length: 16384 }] },
    })
    const settings = { type: 'openai', baseUrl: 'https://llm.example.com/v1', apiKey: 'k', model: 'router-coder' }
    const models = await clientFor(fetchFn, settings).listModels()
    expect(models).toEqual([{ id: 'router-coder', label: 'router-coder', contextWindow: 16384 }])
    expect(requested(fetchFn)).toEqual(['https://llm.example.com/v1/models'])
  })

  it('LM Studio: loaded context only, and a not-loaded model keeps no context window', async function () {
    const fetchFn = fixture({
      '/v1/models': {
        object: 'list',
        data: [
          { id: 'qwen3-8b', object: 'model', owned_by: 'organization_owner' },
          { id: 'llama-3.1', object: 'model', owned_by: 'organization_owner' },
        ],
      },
      '/api/v1/models': {
        models: [
          {
            key: 'qwen3-8b',
            max_context_length: 262144,
            loaded_instances: [{ id: 'qwen3-8b', config: { context_length: 32768 } }],
            capabilities: { vision: true },
          },
          {
            key: 'llama-3.1',
            max_context_length: 131072,
            loaded_instances: [],
            capabilities: { vision: false },
          },
        ],
      },
    })
    const settings = { type: 'openai', baseUrl: 'https://lm.example.com/v1', apiKey: 'k', model: 'qwen3-8b' }
    const models = await clientFor(fetchFn, settings).listModels()
    expect(models).toEqual([
      { id: 'llama-3.1', label: 'llama-3.1' },
      { id: 'qwen3-8b', label: 'qwen3-8b', contextWindow: 32768, supportsImages: true },
    ])
    expect(requested(fetchFn)).toEqual([
      'https://lm.example.com/v1/models',
      'https://lm.example.com/v1/models?limit=1000',
      'https://lm.example.com/api/v1/models',
      'https://lm.example.com/api/ps',
    ])
    fetchFn.mockClear()
    const notLoaded = await resolverFor(fetchFn)({ ...settings, model: 'llama-3.1' })
    expect(requested(fetchFn)).toEqual(['https://lm.example.com/api/v1/models'])
    expect(notLoaded.contextWindow).toBeUndefined()
  })

  it('CLIProxyAPI: the claude id matches, a disguised id never appears', async function () {
    const model = 'claude-sonnet-4-5'
    const disguised = `claude-fable-5-dd-${[...model].reverse().join('')}`
    const fetchFn = fixture({
      '/v1/models': { object: 'list', data: [{ id: model, object: 'model', owned_by: 'anthropic' }] },
      '/v1/models?limit=1000': {
        data: [
          { id: model, max_input_tokens: 200000, max_tokens: 64000 },
          { id: disguised, max_input_tokens: 1000000, max_tokens: 128000 },
        ],
      },
    })
    const settings = { type: 'openai', baseUrl: 'https://cliproxy.example.com/v1', apiKey: 'k', model }
    const models = await clientFor(fetchFn, settings).listModels()
    expect(models).toEqual([{ id: model, label: model, contextWindow: 200000, maxOutputTokens: 64000 }])
    expect(JSON.stringify(models)).not.toContain(disguised)
    expect(requested(fetchFn)).toEqual([
      'https://cliproxy.example.com/v1/models',
      'https://cliproxy.example.com/v1/models?limit=1000',
      'https://cliproxy.example.com/api/v1/models',
      'https://cliproxy.example.com/api/ps',
    ])
    const catalogHeaders = fetchFn.mock.calls[1][1].headers
    expect(catalogHeaders).toMatchObject({
      Authorization: 'Bearer k',
      'x-api-key': 'k',
      'anthropic-version': '2023-06-01',
    })
    fetchFn.mockClear()
    const resolved = await resolverFor(fetchFn)(settings)
    expect(requested(fetchFn)).toEqual(['https://cliproxy.example.com/v1/models?limit=1000'])
    expect(resolved.contextWindow).toBe(200000)
  })

  it('Ollama through its OpenAI API: the loaded context from /api/ps', async function () {
    const fetchFn = fixture({
      '/v1/models': { object: 'list', data: [{ id: 'qwen3:8b', object: 'model', owned_by: 'library' }] },
      '/v1/models?limit=1000': { object: 'list', data: [{ id: 'qwen3:8b', object: 'model', owned_by: 'library' }] },
      '/api/ps': { models: [{ name: 'qwen3:8b', model: 'qwen3:8b', context_length: 8192 }] },
    })
    const settings = { type: 'openai', baseUrl: 'https://llm.example.com/v1', apiKey: '', model: 'qwen3:8b' }
    const models = await clientFor(fetchFn, settings).listModels()
    expect(models).toEqual([{ id: 'qwen3:8b', label: 'qwen3:8b', contextWindow: 8192 }])
    expect(requested(fetchFn)).toEqual([
      'https://llm.example.com/v1/models',
      'https://llm.example.com/v1/models?limit=1000',
      'https://llm.example.com/api/v1/models',
      'https://llm.example.com/api/ps',
    ])
    fetchFn.mockClear()
    const resolved = await resolverFor(fetchFn)(settings)
    expect(requested(fetchFn)).toEqual(['https://llm.example.com/api/ps'])
    expect(resolved.contextWindow).toBe(8192)
  })

  it('a gateway where every probe 404s keeps ids and labels, and is asked once at runtime', async function () {
    const fetchFn = fixture({
      '/v1/models': { data: [{ id: 'gw-model' }, { id: 'gw-other', name: 'Gateway Other' }] },
    })
    const settings = { type: 'openai', baseUrl: 'https://gw.example.com/v1', apiKey: 'k', model: 'gw-model' }
    const models = await clientFor(fetchFn, settings).listModels()
    expect(models.map(m => m.id).sort()).toEqual(['gw-model', 'gw-other'])
    expect(models.find(m => m.id === 'gw-model')).toEqual({ id: 'gw-model', label: 'gw-model' })
    expect(models.find(m => m.id === 'gw-other')).toEqual({ id: 'gw-other', label: 'Gateway Other' })
    expect(requested(fetchFn)).toHaveLength(4)
    fetchFn.mockClear()
    const resolved = await resolverFor(fetchFn)(settings)
    expect(requested(fetchFn)).toEqual(['https://gw.example.com/v1/models'])
    expect(resolved.contextWindow).toBeUndefined()
  })

  it('a remembered source is asked alone, and the full flow runs once it stops answering', async function () {
    const routes = {
      '/v1/models': { data: [{ id: 'm', object: 'model' }] },
      '/api/v1/models': { models: [{ key: 'm', loaded_instances: [{ id: 'm', config: { context_length: 8192 } }] }] },
    }
    const fetchFn = fixture(routes)
    const client = clientFor(fetchFn, { type: 'openai', baseUrl: 'https://lm.example.com/v1', model: 'm' })
    expect(await client.getModelLimits()).toMatchObject({ contextWindow: 8192 })
    expect(fetchFn).toHaveBeenCalledTimes(4)

    fetchFn.mockClear()
    routes['/api/v1/models'] = { models: [] }
    expect((await client.getModelLimits())?.contextWindow).toBeUndefined()
    expect(requested(fetchFn)).toEqual(['https://lm.example.com/api/v1/models'])

    fetchFn.mockClear()
    delete routes['/api/v1/models']
    routes['/v1/models'] = { data: [{ id: 'm', owned_by: 'vllm', max_model_len: 32000 }] }
    expect(await client.getModelLimits()).toMatchObject({ contextWindow: 32000 })
    expect(requested(fetchFn)).toEqual([
      'https://lm.example.com/api/v1/models',
      'https://lm.example.com/v1/models',
    ])
  })

  it('CLIProxyAPI: a model with a disguised id costs one request after the first lookup', async function () {
    const fetchFn = fixture({
      '/v1/models': { data: [{ id: 'claude-x' }, { id: 'gpt-x' }] },
      '/v1/models?limit=1000': { data: [
        { id: 'claude-x', max_input_tokens: 200000, max_tokens: 64000 },
        { id: 'claude-fable-5-dd-x-tpg', max_input_tokens: 400000, max_tokens: 128000 },
      ] },
    })
    const settings = { type: 'openai', baseUrl: 'https://cpa.example.com/v1', apiKey: 'k' }
    const claude = clientFor(fetchFn, { ...settings, model: 'claude-x' })
    const gpt = clientFor(fetchFn, { ...settings, model: 'gpt-x' })
    await claude.getModelLimits()
    await gpt.getModelLimits()
    fetchFn.mockClear()
    expect(await claude.getModelLimits()).toMatchObject({ contextWindow: 200000, maxOutputTokens: 64000 })
    expect(requested(fetchFn)).toEqual(['https://cpa.example.com/v1/models?limit=1000'])
    fetchFn.mockClear()
    expect((await gpt.getModelLimits()).contextWindow).toBeUndefined()
    expect(requested(fetchFn)).toEqual(['https://cpa.example.com/v1/models'])
  })

  it('Ollama through its OpenAI API: a model loaded after the first lookup is noticed', async function () {
    const routes = { '/v1/models': { data: [{ id: 'q:8b' }] }, '/api/ps': { models: [] } }
    const fetchFn = fixture(routes)
    const client = clientFor(fetchFn, { type: 'openai', baseUrl: 'https://ol.example.com/v1', model: 'q:8b' })
    expect((await client.getModelLimits())?.contextWindow).toBeUndefined()
    routes['/api/ps'] = { models: [{ name: 'q:8b', model: 'q:8b', context_length: 4096 }] }
    fetchFn.mockClear()
    expect(await client.getModelLimits()).toMatchObject({ contextWindow: 4096 })
    expect(requested(fetchFn)).toEqual(['https://ol.example.com/api/ps'])
  })

  it('looks again after an hour when nothing reported limits, and sends no empty key', async function () {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      const routes = { '/v1/models': { data: [{ id: 'm' }] } }
      const fetchFn = fixture(routes)
      const client = clientFor(fetchFn, { type: 'openai', baseUrl: 'https://gw.example.com/v1', model: 'm' })
      await client.getModelLimits()
      expect(fetchFn.mock.calls[1][1].headers).not.toHaveProperty('x-api-key')
      routes['/v1/models?limit=1000'] = { data: [{ id: 'm', max_input_tokens: 128000 }] }
      expect((await client.getModelLimits()).contextWindow).toBeUndefined()
      now.mockReturnValue(1000 + 60 * 60 * 1000)
      expect(await client.getModelLimits()).toMatchObject({ contextWindow: 128000 })
    } finally {
      now.mockRestore()
    }
  })

  it('a caller abort surfaces as an aborted request, not as missing limits', async function () {
    const controller = new AbortController()
    const fetchFn = fixture({
      '/v1/models': () => {
        controller.abort()
        return { data: [{ id: 'm1' }] }
      },
    })
    const client = clientFor(fetchFn, { type: 'openai', baseUrl: 'https://gw.example.com/v1', apiKey: 'k', model: 'm1' })
    const err = await client.listModels({ signal: controller.signal }).catch(err => err)
    expect(err).toMatchObject({ code: 'aborted' })
  })
})
