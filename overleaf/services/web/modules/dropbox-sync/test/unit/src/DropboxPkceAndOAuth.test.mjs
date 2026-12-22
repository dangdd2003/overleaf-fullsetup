import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Settings from '@overleaf/settings'
import { challengeForVerifier, createPkcePair } from '../../../app/src/DropboxPkce.mjs'
import * as OAuth from '../../../app/src/DropboxOAuthManager.mjs'
import { findCaseCollisions } from '../../../app/src/DropboxPaths.mjs'

// Captures the rejection so the assertion can use plain vitest matchers
async function rejectionOf(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected the promise to reject')
}


const testConfig = {
  clientId: 'app-key',
  clientSecret: 'app-secret',
  redirectUri: 'https://overleaf.example/oauth/dropbox/callback',
  apiBase: 'https://api.dropboxapi.com',
  contentBase: 'https://content.dropboxapi.com',
  oauthAuthorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
  scopes: ['files.content.read', 'files.content.write', 'files.metadata.read', 'account_info.read'],
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('DropboxPkce', function () {
  it('matches the RFC 7636 appendix B S256 vector', function () {
    expect(challengeForVerifier('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).to.equal(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
    )
  })

  it('creates verifiers of 43 url-safe characters with a matching challenge', function () {
    const pair = createPkcePair()
    expect(pair.verifier).to.match(/^[A-Za-z0-9_-]{43}$/)
    expect(pair.challenge).to.equal(challengeForVerifier(pair.verifier))
    expect(pair.method).to.equal('S256')
  })
})

describe('DropboxOAuthManager', function () {
  let originalFetch

  beforeEach(function () {
    Settings.dropboxSync = { ...testConfig }
    originalFetch = globalThis.fetch
  })
  afterEach(function () {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('builds the authorize URL with offline access and PKCE S256', function () {
    const url = new URL(
      OAuth.buildAuthorizeUrl({ state: 'st', codeChallenge: 'ch' }, testConfig)
    )
    expect(url.origin + url.pathname).to.equal('https://www.dropbox.com/oauth2/authorize')
    expect(url.searchParams.get('token_access_type')).to.equal('offline')
    expect(url.searchParams.get('code_challenge_method')).to.equal('S256')
    expect(url.searchParams.get('code_challenge')).to.equal('ch')
    expect(url.searchParams.get('state')).to.equal('st')
    expect(url.searchParams.get('response_type')).to.equal('code')
    expect(url.searchParams.has('scope')).to.equal(false)
  })

  it('sends the code verifier on the code exchange', async function () {
    let sent
    const fetch = vi.fn(async (url, init) => {
      sent = { url, body: new URLSearchParams(init.body) }
      return jsonResponse(200, { access_token: 'a', refresh_token: 'r', expires_in: 14400 })
    })
    const tokens = await OAuth.exchangeCode({ code: 'c1', codeVerifier: 'v1' }, { fetch, overrides: testConfig })
    expect(sent.url).to.equal('https://api.dropboxapi.com/oauth2/token')
    expect(sent.body.get('grant_type')).to.equal('authorization_code')
    expect(sent.body.get('code_verifier')).to.equal('v1')
    expect(sent.body.get('redirect_uri')).to.equal(testConfig.redirectUri)
    expect(tokens.refresh_token).to.equal('r')
  })

  it('maps invalid_grant to reconnect_required and outages to provider_unavailable', async function () {
    const invalid = vi.fn(async () => jsonResponse(400, { error: 'invalid_grant' }))
    expect(await rejectionOf(
      OAuth.refreshAccessToken('old', { fetch: invalid, overrides: testConfig })
    )).toMatchObject({ code: 'reconnect_required', status: 401 })

    const down = vi.fn(async () => jsonResponse(503, {}))
    expect(await rejectionOf(
      OAuth.refreshAccessToken('old', { fetch: down, overrides: testConfig })
    )).toMatchObject({ code: 'provider_unavailable' })

    const throttled = vi.fn(async () => jsonResponse(429, {}))
    expect(await rejectionOf(
      OAuth.refreshAccessToken('old', { fetch: throttled, overrides: testConfig })
    )).toMatchObject({ code: 'provider_unavailable' })
  })

  it('revokes best effort and never throws', async function () {
    const failing = vi.fn(async () => {
      throw new Error('network down')
    })
    expect(await OAuth.revokeAccessToken('tok', { fetch: failing, overrides: testConfig })).to.equal(false)
    const ok = vi.fn(async () => new Response('null', { status: 200 }))
    expect(await OAuth.revokeAccessToken('tok', { fetch: ok, overrides: testConfig })).to.equal(true)
    expect(ok.mock.calls[0][0]).to.equal('https://api.dropboxapi.com/2/auth/token/revoke')
  })
})

describe('DropboxPaths', function () {
  it('flags names that differ only in case', function () {
    const colliding = findCaseCollisions(['Main.tex', 'main.tex', 'other.tex'])
    expect([...colliding].sort()).to.deep.equal(['Main.tex', 'main.tex'])
  })
})
