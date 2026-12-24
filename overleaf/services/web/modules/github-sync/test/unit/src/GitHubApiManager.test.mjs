import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

describe('GitHubApiManager', function () {
  let manager
  let fetchStub

  beforeEach(async function () {
    vi.resetModules()
    vi.doMock('@overleaf/settings', () => ({
      default: { githubSync: { apiBase: 'https://api.github.test' } },
    }))
    manager = (await import('../../../app/src/GitHubApiManager.mjs')).default
    fetchStub = vi.fn()
    vi.stubGlobal('fetch', fetchStub)
  })

  afterEach(function () {
    vi.unstubAllGlobals()
  })

  function jsonResponse(body, status = 200, headers = {}) {
    return {
      ok: status < 400,
      status,
      json: async () => body,
      headers: { get: name => headers[name.toLowerCase()] ?? null },
    }
  }

  it('maps a 429 or an exhausted 403 to rate_limited with the reset time', async function () {
    fetchStub.mockResolvedValueOnce(jsonResponse({}, 429, { 'retry-after': '120' }))
    const before = Date.now()
    const err = await manager.promises.getUser('tok').catch(e => e)
    expect(err.code).to.equal('rate_limited')
    expect(err.status).to.equal(429)
    expect(new Date(err.retryAt).getTime()).to.be.greaterThan(before + 100 * 1000)

    const reset = Math.floor(Date.now() / 1000) + 300
    fetchStub.mockResolvedValueOnce(
      jsonResponse({}, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) })
    )
    const err2 = await manager.promises.getUser('tok').catch(e => e)
    expect(err2.code).to.equal('rate_limited')
    expect(err2.retryAt).to.equal(new Date(reset * 1000).toISOString())
  })

  it('sends the pinned API version header', async function () {
    fetchStub.mockResolvedValueOnce(jsonResponse({ id: 1, login: 'x' }))
    await manager.promises.getUser('tok')
    expect(fetchStub.mock.calls[0][1].headers['X-GitHub-Api-Version']).to.equal('2026-03-10')
  })

  it('gets the authenticated user', async function () {
    fetchStub.mockResolvedValueOnce(jsonResponse({ id: 42, login: 'octocat' }))
    const user = await manager.promises.getUser('tok')
    expect(user.login).to.equal('octocat')
    const [url, opts] = fetchStub.mock.calls[0]
    expect(url).to.equal('https://api.github.test/user')
    expect(opts.headers.Authorization).to.equal('Bearer tok')
    expect(opts.headers.Accept).to.equal('application/vnd.github+json')
    expect(opts.headers['User-Agent']).to.equal('overleaf-github-sync')
  })

  it('picks the primary verified email', async function () {
    fetchStub.mockResolvedValueOnce(
      jsonResponse([
        { email: 'a@example.com', primary: false, verified: true },
        { email: 'b@example.com', primary: true, verified: true },
        { email: 'c@example.com', primary: false, verified: false },
      ])
    )
    expect(await manager.promises.getPrimaryEmail('tok')).to.equal('b@example.com')
  })

  it('falls back to first verified, then first email, then null', async function () {
    // first verified when no primary verified
    fetchStub.mockResolvedValueOnce(
      jsonResponse([
        { email: 'unverified-primary@example.com', primary: true, verified: false },
        { email: 'verified-secondary@example.com', primary: false, verified: true },
      ])
    )
    expect(await manager.promises.getPrimaryEmail('tok')).to.equal(
      'verified-secondary@example.com'
    )

    // first email when none verified
    fetchStub.mockResolvedValueOnce(
      jsonResponse([
        { email: 'only-unverified@example.com', primary: false, verified: false },
      ])
    )
    expect(await manager.promises.getPrimaryEmail('tok')).to.equal(
      'only-unverified@example.com'
    )

    // null when list empty
    fetchStub.mockResolvedValueOnce(jsonResponse([]))
    expect(await manager.promises.getPrimaryEmail('tok')).to.equal(null)
  })

  it('maps 401 to reconnect_required and a plain 403 to permission_denied', async function () {
    fetchStub.mockResolvedValueOnce(jsonResponse({ message: 'bad' }, 401))
    try {
      await manager.promises.getUser('tok')
      expect.fail('should have thrown')
    } catch (err) {
      expect(err.code).to.equal('reconnect_required')
      expect(err.status).to.equal(401)
    }

    fetchStub.mockResolvedValueOnce(jsonResponse({ message: 'forbidden' }, 403))
    try {
      await manager.promises.getUser('tok')
      expect.fail('should have thrown')
    } catch (err) {
      expect(err.code).to.equal('permission_denied')
      expect(err.status).to.equal(403)
      expect(err.retryAt).to.equal(undefined)
    }
  })

  it('maps other non-2xx errors to status error', async function () {
    fetchStub.mockResolvedValueOnce(jsonResponse({ message: 'server error' }, 500))
    try {
      await manager.promises.getUser('tok')
      expect.fail('should have thrown')
    } catch (err) {
      expect(err.message).to.equal('GitHub API responded 500')
      expect(err.status).to.equal(500)
    }
  })

  it('returns null on 204 No Content', async function () {
    fetchStub.mockResolvedValueOnce({ ok: true, status: 204, json: async () => {} })
    const res = await manager.promises.getUser('tok')
    expect(res).to.equal(null)
  })

  it('lists one page of repos and says whether more follow', async function () {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      name: `repo-${i}`,
      owner: { login: 'octocat' },
      private: false,
      default_branch: 'main',
      size: 0,
    }))
    fetchStub.mockResolvedValueOnce(jsonResponse(page1))

    const result = await manager.promises.listRepos('tok', { page: 1 })
    expect(result.repos).to.have.lengthOf(100)
    expect(result.repos[0]).to.deep.equal({
      name: 'repo-0',
      owner: { login: 'octocat' },
      private: false,
      default_branch: 'main',
      empty: false,
    })
    expect(result.hasMore).to.equal(true)
    expect(result.nextPage).to.equal(2)
    expect(fetchStub).toHaveBeenCalledTimes(1)
  })

  it('searches past the first 500 repos by scanning pages on request', async function () {
    const pageOf = (start, names) =>
      names.map((name, i) => ({
        name,
        owner: { login: 'octocat' },
        private: false,
        default_branch: 'main',
        size: 1,
        id: start + i,
      }))
    const filler = Array.from({ length: 100 }, (_, i) => `other-${i}`)
    for (let p = 0; p < 6; p++) {
      fetchStub.mockResolvedValueOnce(
        jsonResponse(p === 5 ? pageOf(0, ['thesis-final', ...filler.slice(0, 29)]) : pageOf(0, filler))
      )
    }
    const result = await manager.promises.listRepos('tok', { search: 'THESIS', page: 1 })
    expect(result.repos.map(r => r.name)).to.deep.equal(['thesis-final'])
    expect(fetchStub.mock.calls[5][0]).to.contain('page=6')
  })

  it('lists branches one page at a time', async function () {
    fetchStub.mockResolvedValueOnce(
      jsonResponse([{ name: 'main' }, { name: 'draft' }])
    )
    const result = await manager.promises.listBranches('tok', { owner: 'octocat', name: 'paper' }, 1)
    expect(result).to.deep.equal({ branches: ['main', 'draft'], hasMore: false })
    expect(fetchStub.mock.calls[0][0]).to.equal(
      'https://api.github.test/repos/octocat/paper/branches?per_page=100&page=1'
    )
  })

  it('lists orgs for authenticated user', async function () {
    fetchStub.mockResolvedValueOnce(
      jsonResponse([{ login: 'org-a', id: 1 }, { login: 'org-b', id: 2 }])
    )
    const orgs = await manager.promises.listOrgs('tok')
    expect(orgs).to.deep.equal([{ login: 'org-a' }, { login: 'org-b' }])
    expect(fetchStub.mock.calls[0][0]).to.equal(
      'https://api.github.test/user/orgs?per_page=100'
    )
  })

  it('gets a single repo', async function () {
    fetchStub.mockResolvedValueOnce(
      jsonResponse({ name: 'paper', owner: { login: 'octocat' } })
    )
    const repo = await manager.promises.getRepo('tok', 'octocat', 'paper')
    expect(repo.name).to.equal('paper')
    expect(fetchStub.mock.calls[0][0]).to.equal(
      'https://api.github.test/repos/octocat/paper'
    )
  })

  it('creates a user repo with private flag and gitignore', async function () {
    fetchStub.mockResolvedValueOnce(
      jsonResponse({ name: 'paper', owner: { login: 'octocat' }, default_branch: 'main' })
    )
    const repo = await manager.promises.createRepo('tok', {
      name: 'paper',
      isPrivate: true,
      orgLogin: null,
    })
    expect(repo.name).to.equal('paper')
    const [url, opts] = fetchStub.mock.calls[0]
    expect(url).to.equal('https://api.github.test/user/repos')
    expect(JSON.parse(opts.body)).to.deep.include({
      name: 'paper',
      private: true,
      gitignore_template: 'TeX',
      auto_init: false,
    })
  })

  it('creates an org repo against /orgs/:org/repos', async function () {
    fetchStub.mockResolvedValueOnce(jsonResponse({ name: 'paper' }))
    await manager.promises.createRepo('tok', {
      name: 'paper',
      isPrivate: false,
      orgLogin: 'my-org',
    })
    expect(fetchStub.mock.calls[0][0]).to.equal(
      'https://api.github.test/orgs/my-org/repos'
    )
  })

  it('maps a 422 to repo_exists only when the repository exists', async function () {
    fetchStub.mockResolvedValueOnce(jsonResponse({}, 422))
    fetchStub.mockResolvedValueOnce(jsonResponse({ name: 'paper' }))
    const existing = await manager.promises.createRepo('tok', { name: 'paper', orgLogin: 'org' }).catch(e => e)
    expect(existing.code).to.equal('repo_exists')
    expect(existing.status).to.equal(409)

    fetchStub.mockResolvedValueOnce(jsonResponse({}, 422))
    fetchStub.mockResolvedValueOnce(jsonResponse({}, 404))
    const invalid = await manager.promises.createRepo('tok', { name: 'invalid', orgLogin: 'org' }).catch(e => e)
    expect(invalid.status).to.equal(422)
    expect(invalid.code).to.equal(undefined)

    fetchStub.mockResolvedValueOnce(jsonResponse({}, 422))
    fetchStub.mockResolvedValueOnce(jsonResponse({}, 403))
    const denied = await manager.promises.createRepo('tok', { name: 'paper', orgLogin: 'org' }).catch(e => e)
    expect(denied.code).to.equal('permission_denied')
  })

  it('takes a repository for empty only when it has no branches', async function () {
    fetchStub.mockResolvedValueOnce(jsonResponse({ name: 'new', size: 0 }))
    fetchStub.mockResolvedValueOnce(jsonResponse([{ name: 'main' }]))
    expect((await manager.promises.getRepo('tok', 'octocat', 'new')).size).to.equal(1)

    fetchStub.mockResolvedValueOnce(jsonResponse({ name: 'blank', size: 0 }))
    fetchStub.mockResolvedValueOnce(jsonResponse([]))
    expect((await manager.promises.getRepo('tok', 'octocat', 'blank')).size).to.equal(0)
  })

  it('says that a repository was not found', async function () {
    fetchStub.mockResolvedValueOnce(jsonResponse({}, 404))
    const err = await manager.promises.getRepo('tok', 'octocat', 'gone').catch(e => e)
    expect(err.code).to.equal('repo_not_found')
    expect(err.status).to.equal(404)
  })

  it('compares commits and returns ahead/behind counts', async function () {
    fetchStub.mockResolvedValueOnce(
      jsonResponse({ status: 'ahead', ahead_by: 3, behind_by: 0 })
    )
    const cmp = await manager.promises.compareCommits('tok', 'octocat', 'paper', 'abc123', 'main')
    expect(cmp.ahead_by).to.equal(3)
    expect(fetchStub.mock.calls[0][0]).to.equal(
      'https://api.github.test/repos/octocat/paper/compare/abc123...main?per_page=1'
    )
  })
  it('a search makes at most 10 page requests and returns the next page to continue from', async function () {
    const full = Array.from({ length: 100 }, (_, i) => ({
      name: `repo-${i}`,
      owner: { login: 'octocat' },
      private: false,
      default_branch: 'main',
    }))
    for (let i = 0; i < 12; i++) fetchStub.mockResolvedValueOnce(jsonResponse(full))
    const result = await manager.promises.listRepos('tok', { search: 'missing-name', page: 1 })
    expect(result.repos).to.deep.equal([])
    expect(fetchStub.mock.calls).to.have.length(10)
    expect(result.hasMore).to.equal(true)
    expect(result.nextPage).to.equal(11)
  })
})
