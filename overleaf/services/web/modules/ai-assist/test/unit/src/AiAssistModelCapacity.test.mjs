import { expect, it, vi } from 'vitest'
import { createCapacityResolver } from '../../../app/src/AiAssistModelCapacity.mjs'

const base = { type: 'openai', baseUrl: 'https://one.example/v1', model: 'fast', apiKey: 'first' }

it('matches the exact deployment and coalesces lookups without caching admin overrides', async () => {
  const listModels = vi.fn(async () => [{ id: 'advanced', contextWindow: 1000000 }, { id: 'fast', contextWindow: 128000, supportsImages: true }])
  const resolve = createCapacityResolver({ clientFactory: () => ({ listModels }) })
  const [a, b] = await Promise.all([resolve(base), resolve({ ...base, contextWindow: 96000 })])
  expect([a.contextWindow, b.contextWindow]).toEqual([128000, 96000])
  expect(a.supportsImages).toBe(true)
  expect(listModels).toHaveBeenCalledTimes(1)
  const missing = await resolve({ ...base, model: 'missing' })
  expect(missing.supportsImages).toBeUndefined()
  expect(missing.contextWindow).toBeUndefined()
  await resolve({ ...base, baseUrl: 'https://two.example/v1' })
  await resolve({ ...base, apiKey: 'second' })
  expect(listModels).toHaveBeenCalledTimes(4)
})

it('caches a successful lookup for five minutes even without a reported context window', async () => {
  let time = 0
  const getModelLimits = vi.fn(async () => ({ supportsImages: true }))
  const resolve = createCapacityResolver({ clientFactory: () => ({ getModelLimits }), now: () => time })
  expect((await resolve(base)).supportsImages).toBe(true)
  time += 299999
  await resolve(base)
  expect(getModelLimits).toHaveBeenCalledTimes(1)
  time += 2
  await resolve(base)
  expect(getModelLimits).toHaveBeenCalledTimes(2)
})

it('keeps the context window set by the administrator over the reported one', async () => {
  const getModelLimits = vi.fn(async () => ({ contextWindow: 200000, maxOutputTokens: 64000 }))
  const resolve = createCapacityResolver({ clientFactory: () => ({ getModelLimits }) })
  expect(await resolve({ ...base, contextWindow: 1000000, maxOutputTokens: 128000 }))
    .toMatchObject({ contextWindow: 1000000, maxOutputTokens: 64000 })
  expect((await resolve(base)).contextWindow).toBe(200000)
})

it('keeps the known limit during failure, retries later, and never borrows another slot on a cold miss', async () => {
  let time = 0
  const getModelLimits = vi.fn().mockResolvedValueOnce({ contextWindow: 128000 })
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ contextWindow: 64000 })
    .mockRejectedValueOnce(new Error('offline'))
  const resolve = createCapacityResolver({ clientFactory: () => ({ getModelLimits }), now: () => time })
  const config = base
  expect((await resolve(config)).contextWindow).toBe(128000)
  time += 300001
  expect((await resolve(config)).contextWindow).toBe(128000)
  expect((await resolve(config)).contextWindow).toBe(128000)
  time += 60001
  // The request that starts a refresh is not held up by it
  expect((await resolve(config)).contextWindow).toBe(128000)
  expect((await resolve(config)).contextWindow).toBe(64000)
  expect((await resolve({ ...base, model: 'unknown' })).contextWindow).toBeUndefined()
  expect(getModelLimits).toHaveBeenCalledTimes(4)
})
