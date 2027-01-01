import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { buildAuthorizeUrl, exchangeCode, refreshTokens } from '../../../app/src/GiteaOAuth.mjs'
import GiteaSyncSettings from '../../../app/src/ModuleSettings.mjs'

function reply(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

describe('gitea.com OAuth', function () {
  let fetchMock
  beforeEach(() => {
    Object.assign(GiteaSyncSettings, {
      clientId: 'cid', clientSecret: 'csec', redirectUri: 'https://site.test/auth/gitea/callback',
    })
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('asks for the sync scopes, as Gitea grants full access without any', function () {
    const url = new URL(buildAuthorizeUrl({ state: 's', challenge: 'c' }))
    expect(url.origin + url.pathname).toBe('https://gitea.com/login/oauth/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'cid',
      redirect_uri: 'https://site.test/auth/gitea/callback',
      response_type: 'code',
      scope: 'write:user write:organization write:repository',
      state: 's',
      code_challenge: 'c',
      code_challenge_method: 'S256',
    })
  })

  it('exchanges the code with the verifier and the client secret', async function () {
    fetchMock.mockResolvedValue(
      reply(200, { access_token: 'AT', refresh_token: 'RT', expires_in: 3600, token_type: 'bearer' })
    )
    expect(await exchangeCode({ code: 'code1', verifier: 'ver1' })).toMatchObject({
      accessToken: 'AT', refreshToken: 'RT', expiresIn: 3600,
    })
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('https://gitea.com/login/oauth/access_token')
    expect(Object.fromEntries(new URLSearchParams(options.body))).toEqual({
      client_id: 'cid',
      client_secret: 'csec',
      redirect_uri: 'https://site.test/auth/gitea/callback',
      grant_type: 'authorization_code',
      code: 'code1',
      code_verifier: 'ver1',
    })
  })

  it.each([
    [400, 'invalid_grant', true, false],
    [400, 'unauthorized_client', true, false],
    [400, 'invalid_client', false, true],
    [400, 'invalid_request', false, false],
    [503, undefined, false, false],
  ])('sorts a refresh answered with %s %s', async function (status, error, dead, configError) {
    fetchMock.mockResolvedValue(reply(status, { error }))
    expect(await refreshTokens('RT').catch(e => ({ ...e }))).toMatchObject({ dead, configError })
  })
})
