import { describe, it, expect } from 'vitest'
import { retryAtFromHeaders } from '../../../app/src/GitLabApiManager.mjs'

describe('retryAtFromHeaders', function () {
  const now = Date.UTC(2026, 0, 1)

  it('uses Retry-After seconds from now', function () {
    const headers = new Headers({ 'Retry-After': '120' })
    expect(retryAtFromHeaders(headers, now)).toBe(new Date(now + 120000).toISOString())
  })

  it('uses RateLimit-Reset as an epoch in seconds', function () {
    const reset = Math.floor(now / 1000) + 300
    const headers = new Headers({ 'RateLimit-Reset': String(reset) })
    expect(retryAtFromHeaders(headers, now)).toBe(new Date(reset * 1000).toISOString())
  })

  it('falls back to one minute', function () {
    expect(retryAtFromHeaders(new Headers(), now)).toBe(new Date(now + 60000).toISOString())
  })
})
