import { afterEach, describe, it, expect, vi } from 'vitest'
const guarded = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../../../../file-sync/app/src/GuardedHttpClient.mjs', () => ({ default: guarded }))

const { default: GitLabApiManager, retryAtFromHeaders } = await import(
  '../../../app/src/GitLabApiManager.mjs'
)
const GITLAB = { token: 'tok', serverUrl: 'https://gitlab.com' }
const OWN = { token: 'tok', serverUrl: 'https://git.example.org' }
const reply = (body, headers = {}) => ({ status: 200, headers, body: Buffer.from(JSON.stringify(body)) })
const httpError = extra => Object.assign(new Error('http_error'), { code: 'http_error', ...extra })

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
      .getRepo(GITLAB, { owner: 'alice', name: 'gone' })
      .catch(e => e)
    expect(err.code).toBe('repo_not_found')
    expect(err.status).toBe(404)
  })

  it('opens a merge request and returns its address', async function () {
    const fetch = vi.fn(async () => new Response('{"iid":7,"web_url":"https://evil.test"}', { status: 201 }))
    vi.stubGlobal('fetch', fetch)
    const url = await GitLabApiManager.promises.openMergeRequest(
      GITLAB,
      { owner: 'group/sub', name: 'paper' },
      { title: 'Update', source: 'overleaf-sync-1', target: 'main' }
    )
    expect(url).toBe('https://gitlab.com/group/sub/paper/-/merge_requests/7')
    expect(fetch.mock.calls[0][0]).toBe('https://gitlab.com/api/v4/projects/group%2Fsub%2Fpaper/merge_requests')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      title: 'Update', source_branch: 'overleaf-sync-1', target_branch: 'main',
    })
  })

  describe('on the server of a user', function () {
    it('calls it only through the guarded client', async function () {
      const fetch = vi.fn()
      vi.stubGlobal('fetch', fetch)
      guarded.request.mockResolvedValue(reply([], { 'x-next-page': '2' }))
      const { hasMore } = await GitLabApiManager.promises.listRepos(OWN)
      expect(hasMore).toBe(true)
      const [url, options] = guarded.request.mock.lastCall
      expect(url).toMatch(/^https:\/\/git\.example\.org\/api\/v4\/projects\?/)
      expect(options.headers.Authorization).toBe('Bearer tok')
      expect(fetch).not.toHaveBeenCalled()
    })

    it('never contacts a stored address on another port', async function () {
      guarded.request.mockClear()
      const err = await GitLabApiManager.promises
        .getUser({ token: 'tok', serverUrl: 'https://git.example.org:8443' })
        .catch(e => e)
      expect(err.code).toBe('invalid_server_address')
      expect(guarded.request).not.toHaveBeenCalled()
    })

    it('reads every page of groups, up to ten', async function () {
      guarded.request.mockClear()
      guarded.request.mockImplementation(async url => {
        const page = Number(new URL(url).searchParams.get('page'))
        return reply([{ full_path: `group${page}`, id: page }], { 'x-next-page': String(page + 1) })
      })
      const owners = await GitLabApiManager.promises.listOwners(OWN)
      expect(owners).toHaveLength(10)
      expect(owners.at(-1)).toEqual({ login: 'group10', id: 10 })
      expect(guarded.request).toHaveBeenCalledTimes(10)
      guarded.request.mockReset()
    })

    it('caps a reply and drops malformed names', async function () {
      guarded.request.mockClear()
      guarded.request.mockResolvedValue(reply([{ name: 'main' }, { name: '../x' }, { name: 5 }]))
      const repo = { owner: 'alice', name: 'paper' }
      expect((await GitLabApiManager.promises.listBranches(OWN, repo)).branches).toEqual(['main'])
      expect(guarded.request.mock.lastCall[1].maxBytes).toBe(4 * 1024 * 1024)
      guarded.request.mockResolvedValue(reply([{ full_path: 'team', id: 1 }, { full_path: 'a/../b', id: 2 }]))
      expect(await GitLabApiManager.promises.listOwners(OWN)).toEqual([{ login: 'team', id: 1 }])
      guarded.request.mockResolvedValue(reply({ commits: [{}] }))
      expect(await GitLabApiManager.promises.countIncoming(OWN, repo, 'abcdef1', 'main')).toBe(1)
      expect(guarded.request.mock.lastCall[1].maxBytes).toBe(4 * 1024 * 1024)
      guarded.request.mockReset()
    })

    it('maps its errors like those of GitLab.com, and keeps a refused address', async function () {
      for (const [err, code] of [
        [httpError({ status: 401, body: '' }), 'reconnect_required'],
        [httpError({ status: 429, body: '', retryAfterMs: 5000 }), 'rate_limited'],
        [httpError({ status: 503, body: 'down' }), 'gitlab_api_error'],
        [Object.assign(new Error('private'), { code: 'private_address' }), 'private_address'],
      ]) {
        guarded.request.mockRejectedValue(err)
        expect((await GitLabApiManager.promises.getUser(OWN).catch(e => e)).code).toBe(code)
      }
    })

    it('reports a taken name, which GitLab sends as a 400 with a body', async function () {
      guarded.request.mockRejectedValue(
        httpError({ status: 400, body: '{"message":{"path":["has already been taken"]}}' })
      )
      const err = await GitLabApiManager.promises.createRepo(OWN, { name: 'paper' }).catch(e => e)
      expect(err.code).toBe('repo_exists')
    })

    it('refuses a server that is not GitLab', async function () {
      guarded.request.mockResolvedValue({ status: 200, headers: {}, body: Buffer.from('<html>') })
      expect((await GitLabApiManager.promises.getUser(OWN).catch(e => e)).code).toBe('gitlab_api_error')
    })
  })
})
