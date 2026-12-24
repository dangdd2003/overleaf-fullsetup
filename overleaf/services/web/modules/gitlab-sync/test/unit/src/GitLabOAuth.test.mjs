import { describe, it, expect } from 'vitest'
import crypto from 'node:crypto'
import { createPkcePair, createState, DEAD_GRANT_ERRORS } from '../../../app/src/GitLabOAuth.mjs'

describe('GitLab OAuth helpers', function () {
  it('builds an S256 challenge from the verifier', function () {
    const { verifier, challenge } = createPkcePair()
    const expected = crypto.createHash('sha256').update(verifier).digest('base64url')
    expect(challenge).toBe(expected)
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('creates unique states', function () {
    expect(createState()).not.toBe(createState())
  })

  it('treats only invalid_grant and invalid_client as dead grants', function () {
    expect(DEAD_GRANT_ERRORS.has('invalid_grant')).toBe(true)
    expect(DEAD_GRANT_ERRORS.has('temporarily_unavailable')).toBe(false)
  })
})

import { vi, beforeEach, afterEach } from 'vitest'
import Settings from '@overleaf/settings'
import {
  exchangeCode,
  refreshTokens,
  revokeToken,
  verifyState,
} from '../../../app/src/GitLabOAuth.mjs'
import GitlabSyncSettings from '../../../app/src/ModuleSettings.mjs'

// Plain copy of a rejection so matchers can compare code and status
async function caught(promise) {
  try {
    await promise
  } catch (err) {
    return { ...err, message: err.message }
  }
  throw new Error('expected a rejection')
}


function tokenResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

describe('GitLab token exchange', function () {
  let fetchMock
  beforeEach(() => {
    GitlabSyncSettings.clientId = 'cid'
    GitlabSyncSettings.clientSecret = 'csec'
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('revokes a token with the client credentials in the body', async function () {
    fetchMock.mockResolvedValue({ ok: true, status: 200 })
    await revokeToken('RT')
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('https://gitlab.com/oauth/revoke')
    expect(options.method).toBe('POST')
    expect(options.body).toBe('client_id=cid&client_secret=csec&token=RT')
    fetchMock.mockResolvedValue({ ok: false, status: 503 })
    expect((await caught(revokeToken('RT'))).message).toContain('503')
  })

  it('accepts only the exact state', function () {
    expect(verifyState('abc', 'abc')).toBe(true)
    expect(verifyState('abc', 'abd')).toBe(false)
    expect(verifyState('abc', 'abcd')).toBe(false)
    expect(verifyState(undefined, 'abc')).toBe(false)
  })

  it('sends the PKCE verifier and the client secret to the token endpoint', async function () {
    fetchMock.mockResolvedValue(
      tokenResponse(200, { access_token: 'AT', refresh_token: 'RT', expires_in: 7200, scope: 'api' })
    )
    const tokens = await exchangeCode({ code: 'code1', verifier: 'ver1' })
    const body = new URLSearchParams(fetchMock.mock.calls[0][1].body)
    expect(fetchMock.mock.calls[0][0]).toBe('https://gitlab.com/oauth/token')
    expect(body.get('code_verifier')).toBe('ver1')
    expect(body.get('client_secret')).toBe('csec')
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(tokens).toMatchObject({ accessToken: 'AT', refreshToken: 'RT', expiresIn: 7200 })
  })

  it('refuses a token response without a refresh token', async function () {
    fetchMock.mockResolvedValue(tokenResponse(200, { access_token: 'AT', expires_in: 7200 }))
    const err = await exchangeCode({ code: 'c', verifier: 'v' }).catch(e => e)
    expect(err.message).toContain('did not return a refresh token')
  })

  it('marks invalid_grant as a dead grant', async function () {
    fetchMock.mockResolvedValue(tokenResponse(400, { error: 'invalid_grant' }))
    const err = await refreshTokens('RT').catch(e => e)
    expect(err.dead).toBe(true)
    expect(err.configError).toBe(false)
  })

  it('marks invalid_client as a config error, never a dead user grant', async function () {
    fetchMock.mockResolvedValue(tokenResponse(401, { error: 'invalid_client' }))
    const err = await refreshTokens('RT').catch(e => e)
    expect(err.configError).toBe(true)
    expect(err.dead).toBe(false)
  })

  it('treats a 5xx as transient', async function () {
    fetchMock.mockResolvedValue(tokenResponse(503, {}))
    const err = await refreshTokens('RT').catch(e => e)
    expect(err.dead).toBe(false)
    expect(err.configError).toBe(false)
  })
})
