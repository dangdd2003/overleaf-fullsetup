import { beforeEach, describe, expect, it, vi } from 'vitest'
import assert from 'node:assert/strict'
import { createRequestClientFactory } from '../../../app/src/AiAssistRequestClient.mjs'
import { reserveCredits, markReservationDispatched, settleReservation } from '../../../app/src/AiAssistCredits.mjs'
import { requestCredits } from '../../../app/src/AiAssistMeteredProvider.mjs'
import { AiAssistGlobalProviderStore } from '../../../app/src/AiAssistGlobalProviderStore.mjs'
import { createCapacityResolver } from '../../../app/src/AiAssistModelCapacity.mjs'
import { createProviderClient } from '../../../app/src/AiAssistProviders.mjs'

vi.mock('../../../app/src/AiAssistCredits.mjs', () => ({
  reserveCredits: vi.fn(),
  markReservationDispatched: vi.fn(),
  settleReservation: vi.fn(),
  refundCredits: vi.fn(),
}))

const userId = '0123456789abcdef01234567'
const settings = { model: 'test-model', inputUsdPerMillion: 2, outputUsdPerMillion: 10 }
const options = { system: 'system', messages: [{ role: 'user', content: 'hello' }], tools: [], maxTokens: 100 }
const meta = { feature: 'chat', model: 'test-model' }
const measured = { ...meta, usage: { inputTokens: 20, outputTokens: 5 } }

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

beforeEach(() => {
  vi.resetAllMocks()
  reserveCredits.mockImplementation(async () => ({ reservation: { id: 'hold' } }))
  settleReservation.mockResolvedValue(undefined)
})

describe('request client factory', () => {
  it('constructs and delegates count/list operations without billing', async () => {
    const transport = {
      countTokens: vi.fn().mockResolvedValue(42),
      listModels: vi.fn().mockResolvedValue(['model']),
    }
    const createTransport = vi.fn().mockReturnValue(transport)
    const client = createRequestClientFactory(createTransport)(settings, userId, 'chat')
    expect(createTransport).toHaveBeenCalledWith(settings)
    expect(await client.countTokens(options)).toBe(42)
    expect(await client.listModels()).toEqual(['model'])
    expect(reserveCredits).not.toHaveBeenCalled()
    expect(settleReservation).not.toHaveBeenCalled()
  })

  it('reserves and settles once for a tool stream using reported usage', async () => {
    const chunks = [
      { type: 'tool_call_start', id: 'call-1' },
      { type: 'tool_call_delta', text: '{"x":1}' },
      { type: 'usage', usage: { inputTokens: 20, outputTokens: 5 } },
    ]
    const streamChat = vi.fn(async function* () { yield* chunks })
    const client = createRequestClientFactory(() => ({ streamChat }))(settings, userId, 'chat')
    expect(await collect(client.streamChat(options))).toEqual(chunks)
    expect(streamChat).toHaveBeenCalledOnce()
    expect(reserveCredits).toHaveBeenCalledExactlyOnceWith(userId, requestCredits(options, settings), meta)
    expect(settleReservation).toHaveBeenCalledExactlyOnceWith(userId, { id: 'hold' }, 0.09, measured)
  })

  it('passes optional source metadata to reservation and settlement', async () => {
    const streamChat = vi.fn(async function* () {
      yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 5 } }
    })
    const client = createRequestClientFactory(() => ({ streamChat }))(settings, userId, 'chat', 'suggest-fix')
    await collect(client.streamChat(options))
    expect(reserveCredits).toHaveBeenCalledExactlyOnceWith(userId, requestCredits(options, settings), { ...meta, source: 'suggest-fix' })
    expect(settleReservation).toHaveBeenCalledExactlyOnceWith(userId, { id: 'hold' }, 0.09, { ...measured, source: 'suggest-fix' })
  })

  it('uses the selected transport window and leaves space for input before reserving or sending', async () => {
    const streamChat = vi.fn(async function* () {})
    const client = createRequestClientFactory(() => ({ streamChat }))({ ...settings, contextWindow: 128000, maxOutputTokens: 65536 }, userId)
    const messages = [{ role: 'user', content: 'x'.repeat(400000) }]
    await collect(client.streamChat({ ...options, messages, contextWindow: 1000000, maxTokens: 65536 }))
    const wire = streamChat.mock.calls[0][0]
    expect(wire.contextWindow).toBe(128000)
    expect(wire.maxTokens).toBeGreaterThan(0)
    expect(wire.maxTokens).toBeLessThan(32000)
    reserveCredits.mockClear()
    await assert.rejects(collect(client.streamChat({ ...options, contextWindow: 1000000,
      messages: [{ role: 'user', content: 'x'.repeat(520000) }],
    })), { code: 'contextExhausted' })
    expect(streamChat).toHaveBeenCalledTimes(1)
    expect(reserveCredits).not.toHaveBeenCalled()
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
    const metadata = await store.getPublicSettings('pro')
    const requests = []
    const fetchFn = async (_url, init) => {
      requests.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ message: { content: 'ok' }, done: true }) + '\n')
    }
    const createClient = createRequestClientFactory(config => createProviderClient({ ...config, fetchFn }))
    for (const fast of [false, true]) {
      const config = await store.getInternal({ fast, strictFast: fast })
      const client = createClient(config, userId, 'chat')
      await collect(client.streamChat({ ...options, contextWindow: 1000000, maxTokens: 20000 }))
    }
    expect(requests.map(({ model, options: { num_ctx, num_predict } }) => [model, num_ctx, num_predict]))
      .toEqual([[metadata.provider.model, 1000000, 20000], [metadata.editorProvider.model, 1000000, 8000]])
    expect(metadata.editorProvider.contextWindow).toBe(requests[1].options.num_ctx)
    expect(show).toHaveBeenCalledTimes(2) // settings response and generation reuse capacity per model
  })

  it('sends every image the chat keeps, and refuses more than that', async () => {
    const streamChat = vi.fn(async function* () {})
    const client = createRequestClientFactory(() => ({ streamChat }))({ ...settings, contextWindow: 1000000 }, userId)
    const images = count => Array.from({ length: count }, () => ({ mediaType: 'image/png', data: 'aGk=' }))
    const send = count => collect(client.streamChat({ ...options, messages: [{ role: 'user', content: 'look', images: images(count) }] }))
    await send(20)
    expect(streamChat).toHaveBeenCalledOnce()
    await assert.rejects(send(200), /excessive image input/)
  })

  it('refuses images that are too large together before it holds credits or asks the provider', async () => {
    const streamChat = vi.fn(async function* () {})
    const client = createRequestClientFactory(() => ({ streamChat }))({ ...settings, contextWindow: 1000000 }, userId)
    const image = { mediaType: 'image/png', data: 'A'.repeat(4 * 1024 * 1024) }
    const send = count => collect(client.streamChat({ ...options, messages: [{ role: 'user', content: 'look', images: Array(count).fill(image) }] }))
    await assert.rejects(send(8), /too large/)
    expect(streamChat).not.toHaveBeenCalled()
    expect(reserveCredits).not.toHaveBeenCalled()
    await send(7)
    expect(streamChat).toHaveBeenCalledOnce()
  })

  it('uses a distinct hold for each stream', async () => {
    reserveCredits
      .mockResolvedValueOnce({ reservation: { id: 'first' } })
      .mockResolvedValueOnce({ reservation: { id: 'second' } })
    const streamChat = vi.fn(async function* () {
      yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 5 } }
    })
    const client = createRequestClientFactory(() => ({ streamChat }))(settings, userId, 'chat')
    await collect(client.streamChat(options))
    await collect(client.streamChat(options))
    expect(streamChat).toHaveBeenCalledTimes(2)
    expect(reserveCredits).toHaveBeenCalledTimes(2)
    expect(settleReservation).toHaveBeenCalledTimes(2)
    expect(settleReservation).toHaveBeenNthCalledWith(1, userId, { id: 'first' }, 0.09, measured)
    expect(settleReservation).toHaveBeenNthCalledWith(2, userId, { id: 'second' }, 0.09, measured)
  })

  it('does not call upstream if reservation is rejected', async () => {
    const error = new Error('credits exhausted')
    reserveCredits.mockRejectedValue(error)
    const streamChat = vi.fn(async function* () {})
    const client = createRequestClientFactory(() => ({ streamChat }))(settings, userId, 'chat')
    await assert.rejects(collect(client.streamChat(options)), err => err === error)
    expect(reserveCredits).toHaveBeenCalledOnce()
    expect(streamChat).not.toHaveBeenCalled()
    expect(settleReservation).not.toHaveBeenCalled()
  })

  it('does not dispatch when the durable dispatch fence fails', async () => {
    markReservationDispatched.mockRejectedValueOnce(new Error('hold closed'))
    const streamChat = vi.fn(async function* () {})
    const client = createRequestClientFactory(() => ({ streamChat }))(settings, userId, 'chat')
    await assert.rejects(collect(client.streamChat(options)), /hold closed/)
    expect(streamChat).not.toHaveBeenCalled()
    expect(settleReservation).toHaveBeenCalledWith(userId, { id: 'hold' }, 0, expect.any(Object))
  })

  it('settles zero on upstream failure before content', async () => {
    const error = new Error('upstream failed')
    const streamChat = vi.fn(async function* () { throw error })
    const client = createRequestClientFactory(() => ({ streamChat }))(settings, userId, 'chat')
    await assert.rejects(collect(client.streamChat(options)), err => err === error)
    expect(reserveCredits).toHaveBeenCalledOnce()
    expect(streamChat).toHaveBeenCalledOnce()
    expect(settleReservation).toHaveBeenCalledExactlyOnceWith(userId, { id: 'hold' }, 0, { ...meta, usage: null })
  })
})

