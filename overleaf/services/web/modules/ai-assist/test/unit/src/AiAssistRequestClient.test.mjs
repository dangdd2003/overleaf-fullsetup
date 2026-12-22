import { describe, expect, it, vi } from 'vitest'
import assert from 'node:assert/strict'
import { createRequestClientFactory } from '../../../app/src/AiAssistRequestClient.mjs'
import { AiAssistGlobalProviderStore } from '../../../app/src/AiAssistGlobalProviderStore.mjs'
import { createCapacityResolver } from '../../../app/src/AiAssistModelCapacity.mjs'
import { createProviderClient } from '../../../app/src/AiAssistProviders.mjs'

const settings = { model: 'test-model' }
const options = { system: 'system', messages: [{ role: 'user', content: 'hello' }], tools: [], maxTokens: 100 }

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

describe('request client factory', () => {
  it('constructs and delegates count/list operations', async () => {
    const transport = {
      countTokens: vi.fn().mockResolvedValue(42),
      listModels: vi.fn().mockResolvedValue(['model']),
    }
    const createTransport = vi.fn().mockReturnValue(transport)
    const client = createRequestClientFactory(createTransport)(settings)
    expect(createTransport).toHaveBeenCalledWith(settings)
    expect(await client.countTokens(options)).toBe(42)
    expect(await client.listModels()).toEqual(['model'])
  })

  it('passes a tool stream through unchanged, sent once', async () => {
    const chunks = [
      { type: 'tool_call_start', id: 'call-1' },
      { type: 'tool_call_delta', text: '{"x":1}' },
      { type: 'usage', usage: { inputTokens: 20, outputTokens: 5 } },
    ]
    const streamChat = vi.fn(async function* () { yield* chunks })
    const client = createRequestClientFactory(() => ({ streamChat }))(settings)
    expect(await collect(client.streamChat(options))).toEqual(chunks)
    expect(streamChat).toHaveBeenCalledOnce()
  })

  it('uses the selected transport window and leaves space for input before sending', async () => {
    const streamChat = vi.fn(async function* () {})
    const client = createRequestClientFactory(() => ({ streamChat }))({ ...settings, contextWindow: 128000, maxOutputTokens: 65536 })
    const messages = [{ role: 'user', content: 'x'.repeat(400000) }]
    await collect(client.streamChat({ ...options, messages, contextWindow: 1000000, maxTokens: 65536 }))
    const wire = streamChat.mock.calls[0][0]
    expect(wire.contextWindow).toBe(128000)
    expect(wire.maxTokens).toBeGreaterThan(0)
    expect(wire.maxTokens).toBeLessThan(32000)
    await assert.rejects(collect(client.streamChat({ ...options, contextWindow: 1000000,
      messages: [{ role: 'user', content: 'x'.repeat(520000) }],
    })), { code: 'contextExhausted' })
    expect(streamChat).toHaveBeenCalledTimes(1)
  })

  it('agrees from shared-key slot resolution through the serialized Ollama request after a model switch', async () => {
    const provider = { ...settings, type: 'ollama', baseUrl: 'http://203.0.113.20:11434',
      model: 'advanced', contextWindow: 1000000, maxOutputTokens: 20000,
      fastModel: 'fast', fastContextWindow: 1000000, fastMaxOutputTokens: 8000 }
    const show = vi.fn(async (url, init) => {
      expect(url).toMatch(/\/api\/show$/)
      const { model } = JSON.parse(init.body)
      return Response.json({ model_info: { 'general.architecture': 'llama',
        'llama.context_length': model === 'fast' ? 128000 : 1000000 } })
    })
    const store = new AiAssistGlobalProviderStore({ resolveCapacity: createCapacityResolver({
      clientFactory: cfg => createProviderClient({ ...cfg, fetchFn: show }),
    }) })
    vi.spyOn(store, 'load').mockResolvedValue({ provider })
    const metadata = await store.getPublicSettings()
    const requests = []
    const fetchFn = async (_url, init) => {
      requests.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ message: { content: 'ok' }, done: true }) + '\n')
    }
    const createClient = createRequestClientFactory(config => createProviderClient({ ...config, fetchFn }))
    for (const fast of [false, true]) {
      const config = await store.getInternal({ fast, strictFast: fast })
      const client = createClient(config)
      await collect(client.streamChat({ ...options, contextWindow: 1000000, maxTokens: 20000 }))
    }
    expect(requests.map(({ model, options: { num_ctx, num_predict } }) => [model, num_ctx, num_predict]))
      .toEqual([[metadata.provider.model, 1000000, 20000], [metadata.editorProvider.model, 128000, 8000]])
    expect(metadata.editorProvider.contextWindow).toBe(requests[1].options.num_ctx)
    expect(show).toHaveBeenCalledTimes(2) // settings response and generation reuse capacity per model
  })
})
