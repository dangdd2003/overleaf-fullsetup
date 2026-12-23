import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingCache } from '../../../../app/src/infrastructure/SettingCache.mjs'

describe('SettingCache', function () {
  beforeEach(function () {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
  })

  afterEach(function () {
    vi.useRealTimers()
  })

  it('reads a setting once a minute', async function () {
    const read = vi.fn().mockResolvedValue({ on: true })
    const cache = new SettingCache('test-minute', read)
    expect(await cache.read()).toEqual({ on: true })
    expect(await cache.read()).toEqual({ on: true })
    expect(read).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(61 * 1000)
    await cache.read()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('keeps a missing setting too', async function () {
    const read = vi.fn().mockResolvedValue(null)
    const cache = new SettingCache('test-missing', read)
    expect(await cache.read()).toBe(null)
    expect(await cache.read()).toBe(null)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('reads again right after a change', async function () {
    const read = vi.fn().mockResolvedValueOnce('old').mockResolvedValue('new')
    const cache = new SettingCache('test-change', read)
    expect(await cache.read()).toBe('old')
    cache.invalidate()
    expect(await cache.read()).toBe('new')
    expect(await cache.read()).toBe('new')
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('drops a value that was being read during a change', async function () {
    const first = Promise.withResolvers()
    const read = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue('new')
    const cache = new SettingCache('test-race', read)
    const reading = cache.read()
    await vi.waitFor(() => expect(read).toHaveBeenCalled())
    cache.invalidate()
    first.resolve('old')
    expect(await reading).toBe('new')
    expect(await cache.read()).toBe('new')
  })

  it('does not keep a failed read', async function () {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error('mongo is away'))
      .mockResolvedValue('value')
    const cache = new SettingCache('test-error', read)
    await expect(cache.read()).to.be.rejectedWith('mongo is away')
    expect(await cache.read()).toBe('value')
  })
})
