import { describe, it, expect, vi, afterEach } from 'vitest'

const web = { url: 'http://web:3000', user: 'worker', pass: 'secret' }
const answer = data => ({ ok: true, json: async () => data })
const data = {
  revision: 2,
  pageCompile: { memoryMiB: 8192 },
  typstPackages: { downloads: 8, cacheGB: 10 },
}
const policy = { pageCompile: data.pageCompile, typstPackages: data.typstPackages }

async function load(apis = { web }) {
  vi.resetModules()
  vi.doMock('@overleaf/settings', () => ({ default: { apis } }))
  vi.doMock('@overleaf/logger', () => ({ default: { warn: vi.fn() } }))
  return (await import('../../../app/js/CompilerPolicy.js')).default
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.doUnmock('@overleaf/settings')
  vi.doUnmock('@overleaf/logger')
})

describe('compiler policy retrieval', () => {
  it('does not ask web without its address and login', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect(await (await load({})).get()).toBeNull()
    expect(await (await load({ web: { url: web.url } })).get()).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('authenticates, caches and retains the last valid response', async () => {
    vi.useFakeTimers()
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(answer(data))
      .mockResolvedValueOnce(answer({ typstPackages: { downloads: 0 } }))
      .mockRejectedValueOnce(new Error('offline'))
    vi.stubGlobal('fetch', fetch)
    const { get } = await load()
    expect(await get()).toEqual(policy)
    expect(fetch.mock.calls[0][0].href).toBe(
      'http://web:3000/internal/compiler-policy'
    )
    expect(fetch.mock.calls[0][1].headers.authorization).toBe(
      `Basic ${Buffer.from('worker:secret').toString('base64')}`
    )
    expect(await get()).toEqual(policy)
    expect(fetch).toHaveBeenCalledTimes(1)
    for (const calls of [2, 3]) {
      vi.advanceTimersByTime(5001)
      expect(await get()).toEqual(policy)
      expect(fetch).toHaveBeenCalledTimes(calls)
    }
  })

  it('has nothing before the first answer, and asks again after a while', async () => {
    vi.useFakeTimers()
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(answer(data))
    vi.stubGlobal('fetch', fetch)
    const { get } = await load()
    expect(await get()).toBeNull()
    expect(await get()).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5001)
    expect(await get()).toEqual(policy)
  })
})
