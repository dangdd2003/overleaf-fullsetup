import assert from 'node:assert/strict'
import { cancelledError } from '../../../app/src/AiAssistErrors.mjs'
import { beforeEach, expect, it, vi } from 'vitest'

const Credits = vi.hoisted(() => ({
  reserveCredits: vi.fn(),
  markReservationDispatched: vi.fn(),
  settleReservation: vi.fn(),
  refundCredits: vi.fn(),
}))
vi.mock('../../../app/src/AiAssistCredits.mjs', () => Credits)

const { meteredProvider } = await import(
  '../../../app/src/AiAssistMeteredProvider.mjs'
)

const rates = { model: 'model', inputUsdPerMillion: 1, outputUsdPerMillion: 2 }
const options = {
  system: 'system',
  messages: [{ role: 'user', content: 'x'.repeat(5000) }],
  maxTokens: 100,
}

async function charged(streamChat, signal) {
  const provider = meteredProvider({ streamChat }, '0123456789abcdef01234567', rates, {})
  await assert.rejects(async () => {
    for await (const _chunk of provider.streamChat({ ...options, signal })) { /* consume */ }
  })
  const [, held] = Credits.reserveCredits.mock.calls[0]
  const [, , actual] = Credits.settleReservation.mock.calls[0]
  return { held, actual }
}

beforeEach(() => {
  vi.clearAllMocks()
  Credits.reserveCredits.mockResolvedValue({ reservation: { id: 'held' } })
})

it('meters every request, and still limits the output', async () => {
  const streamChat = vi.fn(async function* () {
    yield { type: 'text', text: 'ok' }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
  })
  const provider = meteredProvider({ streamChat }, '0123456789abcdef01234567', rates, {})
  const chunks = []
  for await (const chunk of provider.streamChat({ ...options, maxTokens: 100000 })) chunks.push(chunk)
  expect(chunks.map(chunk => chunk.type)).toEqual(['text', 'usage'])
  expect(Credits.reserveCredits).toHaveBeenCalled()
  expect(Credits.markReservationDispatched).toHaveBeenCalled()
  expect(Credits.settleReservation).toHaveBeenCalled()
  expect(streamChat.mock.calls[0][0].maxTokens).toBeLessThan(100000)
})

it('charges for the prompt of a request aborted before the first reply', async () => {
  const controller = new AbortController()
  // eslint-disable-next-line require-yield
  const { held, actual } = await charged(async function* () {
    controller.abort()
    controller.signal.throwIfAborted()
  }, controller.signal)
  expect(actual).toBeGreaterThan(0)
  expect(actual).toBeLessThanOrEqual(held)
})

it('charges nothing when the provider fails before the first reply', async () => {
  // eslint-disable-next-line require-yield
  const { actual } = await charged(async function* () {
    throw new Error('upstream')
  }, new AbortController().signal)
  expect(actual).toBe(0)
})

it('charges nothing when aborted before the request was sent', async () => {
  const controller = new AbortController()
  Credits.markReservationDispatched.mockImplementationOnce(async () => controller.abort())
  const { actual } = await charged(async function* () { yield {} }, controller.signal)
  expect(actual).toBe(0)
})

for (const partial of [false, true]) {
  it(`settles a stopped child connection once (partial output: ${partial})`, async () => {
    const { actual } = await charged(async function* () {
      if (partial) yield { type: 'text', text: 'partial response' }
      throw cancelledError()
    }, new AbortController().signal)
    expect(actual).toBeGreaterThan(0)
    expect(Credits.reserveCredits).toHaveBeenCalledTimes(1)
    expect(Credits.settleReservation).toHaveBeenCalledTimes(1)
  })
}
