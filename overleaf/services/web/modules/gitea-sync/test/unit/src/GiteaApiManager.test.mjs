import { describe, it, expect } from 'vitest'
import { createGiteaApiManager } from '../../../app/src/GiteaApiManager.mjs'

function fakeClient(responses) {
  const calls = []
  return {
    calls,
    async request(url, opts) {
      calls.push({ url, ...opts })
      return responses.shift()
    },
  }
}

describe('Gitea API manager', function () {
  it('uses the entered server base and the token header', async function () {
    const client = fakeClient([{ status: 200, body: { id: 3, login: 'alice', email: 'a@x.org' } }])
    const api = createGiteaApiManager(client)
    const user = await api.getUser('https://example.org/gitea', 'secret')
    expect(user).toEqual({ id: 3, username: 'alice', email: 'a@x.org' })
    expect(client.calls[0].url).toBe('https://example.org/gitea/api/v1/user')
    expect(client.calls[0].headers.Authorization).toBe('token secret')
  })

  it('maps 401 to reconnect_required and 429 to rate_limited', async function () {
    const api = createGiteaApiManager(fakeClient([{ status: 401, body: null }]))
    const err401 = await api.getUser('https://x.org', 't').catch(e => e)
    expect(err401.code).toBe('reconnect_required')
    expect(err401.status).toBe(401)
    const api2 = createGiteaApiManager(fakeClient([{ status: 429, body: null }]))
    const err429 = await api2.getUser('https://x.org', 't').catch(e => e)
    expect(err429.code).toBe('rate_limited')
    expect(err429.status).toBe(429)
  })

  it('caps a list reply, and keeps only the fields it returns', async function () {
    const repo = { name: 'paper', owner: { login: 'alice', bio: 'x' }, private: true, default_branch: 'main', empty: false, extra: 'x' }
    const client = fakeClient([{ status: 200, body: Array(200).fill(repo) }])
    const { repos } = await createGiteaApiManager(client).listRepos('https://x.org', 't')
    expect(client.calls[0].maxBytes).toBe(4 * 1024 * 1024)
    expect(repos).toHaveLength(50)
    expect(repos[0]).toEqual({ name: 'paper', owner: { login: 'alice' }, private: true, default_branch: 'main', empty: false })
  })

  it('says that a repository was not found', async function () {
    // The real client rejects on an error status
    const api = createGiteaApiManager({
      request: async () => {
        throw Object.assign(new Error('http_error'), { status: 404 })
      },
    })
    const err = await api
      .getRepo('https://x.org', 't', { owner: 'alice', name: 'gone' })
      .catch(e => e)
    expect(err.code).toBe('repo_not_found')
    expect(err.status).toBe(404)
  })

  it('reads total_commits for the incoming count', async function () {
    const client = fakeClient([{ status: 200, body: { total_commits: 4, commits: [] } }])
    const api = createGiteaApiManager(client)
    const n = await api.countIncoming(
      'https://x.org',
      't',
      { owner: 'alice', name: 'paper' },
      'abcdef1',
      'main'
    )
    expect(n).toBe(4)
    expect(client.calls[0].url).toBe(
      'https://x.org/api/v1/repos/alice/paper/compare/abcdef1...main'
    )
  })

  it('opens a pull request and returns its address', async function () {
    const client = fakeClient([{ status: 201, body: { number: 4, html_url: 'https://evil.test' } }])
    const url = await createGiteaApiManager(client).openPullRequest(
      'https://x.org/gitea',
      't',
      { owner: 'alice', name: 'paper' },
      { title: 'Update', source: 'overleaf-sync-1', target: 'main' }
    )
    expect(url).toBe('https://x.org/gitea/alice/paper/pulls/4')
    expect(client.calls[0].url).toBe('https://x.org/gitea/api/v1/repos/alice/paper/pulls')
    expect(JSON.parse(client.calls[0].body)).toEqual({ title: 'Update', head: 'overleaf-sync-1', base: 'main' })
  })

  it('reads every page of organisations, up to ten', async function () {
    const page = n => ({ status: 200, body: Array.from({ length: n }, (_, i) => ({ username: `org${i}` })) })
    const client = fakeClient([page(50), page(3)])
    const owners = await createGiteaApiManager(client).listOwners('https://x.org', 't', 'alice')
    expect(owners).toHaveLength(54)
    expect(client.calls.map(c => c.url)).toEqual([
      'https://x.org/api/v1/user/orgs?limit=50&page=1',
      'https://x.org/api/v1/user/orgs?limit=50&page=2',
    ])
    const endless = fakeClient(Array.from({ length: 11 }, () => page(50)))
    await createGiteaApiManager(endless).listOwners('https://x.org', 't', 'alice')
    expect(endless.calls).toHaveLength(10)
  })

  it('follows the headers of a server with smaller pages', async function () {
    const names = n => Array.from({ length: n }, (_, i) => ({ name: `b${i}`, username: `o${i}` }))
    const list = async headers =>
      (await createGiteaApiManager(fakeClient([{ status: 200, headers, body: names(10) }]))
        .listBranches('https://x.org', 't', { owner: 'alice', name: 'paper' })).hasMore
    expect(await list({ link: '<https://x.org/?page=2>; rel="next"' })).toBe(true)
    expect(await list({ link: '<https://x.org/?page=1>; rel="prev"', 'x-total-count': '99' })).toBe(false)
    expect(await list({ 'x-total-count': '11' })).toBe(true)
    expect(await list({ 'x-total-count': '10' })).toBe(false)
    expect(await list({})).toBe(false)

    const client = fakeClient([
      { status: 200, headers: { 'x-total-count': '20' }, body: names(10) },
      { status: 200, headers: { link: '<https://x.org/?page=1>; rel="prev"' }, body: names(10) },
    ])
    expect(await createGiteaApiManager(client).listOwners('https://x.org', 't')).toHaveLength(20)

    const repos = fakeClient([{ status: 200, headers: { link: '<u>; rel="next"' }, body: [] }])
    const page = await createGiteaApiManager(repos).listRepos('https://x.org', 't')
    expect(page).toMatchObject({ hasMore: true, nextPage: 2 })
  })

  it('refuses a malformed owner before any request', async function () {
    const client = fakeClient([])
    const api = createGiteaApiManager(client)
    const err = await api
      .createRepo('https://x.org', 't', { name: 'p', owner: '../x' })
      .catch(e => e)
    expect(err.code).toBe('invalidParameters')
    expect(client.calls).toHaveLength(0)
  })
})
