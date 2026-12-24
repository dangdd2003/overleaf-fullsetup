import { afterEach, describe, it, expect, vi } from 'vitest'
import GitLabApiManager, { retryAtFromHeaders } from '../../../app/src/GitLabApiManager.mjs'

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

describe('GitLab API manager', function () {
  afterEach(function () {
    vi.unstubAllGlobals()
  })

  it('says that a repository was not found', async function () {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 404 }))
    const err = await GitLabApiManager.promises
      .getRepo('tok', { owner: 'alice', name: 'gone' })
      .catch(e => e)
    expect(err.code).toBe('repo_not_found')
    expect(err.status).toBe(404)
  })
})
