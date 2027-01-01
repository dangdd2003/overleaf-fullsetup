import {
  validateOwner,
  validateRepoName,
  validateRepoRef,
  validateSha,
} from './GiteaRepoRef.mjs'
import { apiBaseFor } from './GiteaServerUrl.mjs'
import { retryAfterMs } from '../../../file-sync/app/src/GuardedHttpClient.mjs'

// Gitea caps list endpoints at 50 items per page
const PAGE_LIMIT = 50
// Pages read for one search or the organisation list: at most 500 entries
const MAX_SCAN_PAGES = 10
// Cap on one reply. A scan of several pages stops once they add up to it
const MAX_REPLY_BYTES = 4 * 1024 * 1024
const USER_AGENT = 'overleaf-gitea-sync'

// A server can cap pages below PAGE_LIMIT (MAX_RESPONSE_ITEMS), so its headers
// say whether more follows. The length counts only when it sends neither.
function _hasMore(headers, length, page) {
  if (headers?.link) return /rel="next"/.test(headers.link)
  const total = headers?.['x-total-count']
  if (total != null) return length > 0 && page * length < Number(total)
  return length === PAGE_LIMIT
}

function _error(code, status, message) {
  const err = new Error(message)
  err.code = code
  err.status = status
  return err
}

// The client is injected: every call goes through the guarded HTTP client.
// Its request({ url, method, headers, body, timeoutMs }) resolves to
// { status, headers, body } where body is parsed JSON or null.
export function createGiteaApiManager(client) {
  async function _send(serverUrl, accessToken, method, apiPath, body) {
    let res
    try {
      res = await client.request(`${apiBaseFor(serverUrl)}${apiPath}`, {
        method,
        headers: {
          Authorization: `token ${accessToken}`,
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
          ...(body == null ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body == null ? undefined : JSON.stringify(body),
        maxBytes: MAX_REPLY_BYTES,
      })
    } catch (err) {
      if (err.status === 401) throw _error('reconnect_required', 401, 'Gitea authorization failed')
      if (err.status === 403) throw _error('insufficient_scope', 403, 'Gitea denied access; check token permissions')
      if (err.status === 429) {
        const rate = _error('rate_limited', 429, 'Gitea rate limit reached')
        rate.retryAt = new Date(Date.now() + (err.retryAfterMs ?? 60000)).toISOString()
        throw rate
      }
      if (method === 'GET' && apiPath.startsWith('/repos/') && err.status === 404) {
        throw _error('repo_not_found', 404, 'the repository was not found')
      }
      if (method === 'POST' && err.status === 409) {
        throw _error('repo_exists', 409, 'Gitea repository already exists or could not be created')
      }
      throw err
    }
    if (method === 'POST' && res.status === 409) throw _error('repo_exists', 409, 'Gitea repository already exists or could not be created')
    if (res.status === 401) throw _error('reconnect_required', 401, 'Gitea authorization failed')
    if (res.status === 403) throw _error('insufficient_scope', 403, 'Gitea denied access; check token permissions')
    if (res.status === 429) {
      const err = _error('rate_limited', 429, 'Gitea rate limit reached')
      err.retryAt = new Date(Date.now() + (retryAfterMs(res.headers) ?? 60000)).toISOString()
      throw err
    }
    if (res.status < 200 || res.status >= 300) throw _error('gitea_api_error', res.status, `Gitea API responded ${res.status}`)
    return {
      body: Buffer.isBuffer(res.body) ? JSON.parse(res.body.toString('utf8') || 'null') : res.body,
      headers: res.headers,
      bytes: res.body?.length || 0,
    }
  }

  async function _request(...args) {
    return (await _send(...args)).body
  }

  // One page of a list endpoint
  async function _list(serverUrl, accessToken, apiPath, page) {
    const sep = apiPath.includes('?') ? '&' : '?'
    const { body, headers, bytes } = await _send(
      serverUrl,
      accessToken,
      'GET',
      `${apiPath}${sep}limit=${PAGE_LIMIT}&page=${page}`
    )
    const list = Array.isArray(body) ? body : []
    return { list: list.slice(0, PAGE_LIMIT), hasMore: _hasMore(headers, list.length, page), bytes }
  }

  async function getUser(serverUrl, accessToken) {
    const user = await _request(serverUrl, accessToken, 'GET', '/user')
    if (!user || typeof user.login !== 'string') {
      throw _error('gitea_api_error', 502, 'Gitea returned no user')
    }
    validateOwner(user.login)
    return { id: user.id, username: user.login, email: user.email || null }
  }

  // Repos the user can access (owned, collaborated, via organization). Gitea's
  // /repos/search with uid is not used: its exclusive=false mode does not
  // document which repos it returns for a uid, so it could list repos that
  // are not the user's. /user/repos returns the authenticated user's own set.
  // Without a search term one page is returned. With a search term, up to
  // MAX_SCAN_PAGES pages are scanned; scanTruncated says when the account is
  // larger than that and the match list may be incomplete.
  async function listRepos(serverUrl, accessToken, { search = '', page = 1 } = {}) {
    const needle = search.trim().toLowerCase()
    const startPage = Math.max(1, Number(page) || 1)
    const pages = needle ? MAX_SCAN_PAGES : 1
    const matches = []
    let hasMore = false
    let bytes = 0
    let lastPage = startPage
    for (let p = startPage; p < startPage + pages; p++) {
      const batch = await _list(serverUrl, accessToken, '/user/repos', p)
      const { list } = batch
      hasMore = batch.hasMore
      bytes += batch.bytes
      lastPage = p
      for (const r of list) {
        try {
          validateRepoRef({ owner: r.owner?.login, name: r.name, branch: r.default_branch })
          // Only these fields are kept: a page can hold megabytes of other data
          if (!needle || r.name.toLowerCase().includes(needle)) {
            matches.push({
              name: r.name,
              owner: { login: r.owner.login },
              private: Boolean(r.private),
              default_branch: r.default_branch || 'main',
              empty: Boolean(r.empty),
            })
          }
        } catch { /* Ignore malformed data supplied by the remote server */ }
      }
      if (!hasMore || bytes > MAX_REPLY_BYTES) break
    }
    const scanTruncated = Boolean(needle) && hasMore
    return {
      repos: matches,
      hasMore,
      nextPage: hasMore ? lastPage + 1 : null,
      scanTruncated,
    }
  }

  async function listOwners(serverUrl, accessToken, username) {
    const owners = []
    if (username) owners.push({ login: username, personal: true })
    let total = 0
    for (let p = 1; p <= MAX_SCAN_PAGES; p++) {
      const { list, hasMore, bytes } = await _list(serverUrl, accessToken, '/user/orgs', p)
      total += bytes
      for (const org of list) {
        try { validateOwner(org.username); owners.push({ login: org.username }) } catch { /* Ignore malformed names */ }
      }
      if (!hasMore || total > MAX_REPLY_BYTES) break
    }
    return owners
  }

  async function listBranches(serverUrl, accessToken, repo, page = 1) {
    validateRepoRef({ ...repo, branch: null })
    const { list, hasMore } = await _list(
      serverUrl,
      accessToken,
      `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/branches`,
      Math.max(1, Number(page) || 1)
    )
    return {
      branches: list.map(b => b.name).filter(branch => {
        try { validateRepoRef({ ...repo, branch }); return typeof branch === 'string' && branch.length > 0 } catch { return false }
      }),
      hasMore,
    }
  }

  async function getRepo(serverUrl, accessToken, repo) {
    validateRepoRef(repo)
    return _request(
      serverUrl,
      accessToken,
      'GET',
      `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`
    )
  }

  // owner is a user or organization login, checked before the path is built
  async function createRepo(serverUrl, accessToken, { name, owner, isPrivate, personalOwner }) {
    validateRepoName(name)
    validateOwner(owner)
    const apiPath = personalOwner
      ? '/user/repos'
      : `/orgs/${encodeURIComponent(owner)}/repos`
    return _request(serverUrl, accessToken, 'POST', apiPath, {
      name,
      private: Boolean(isPrivate),
      auto_init: false,
    })
  }

  // total_commits is the number of commits in head not in base
  async function countIncoming(serverUrl, accessToken, repo, baseSha, headRef) {
    validateRepoRef({ ...repo, branch: headRef })
    validateSha(baseSha)
    const body = await _request(
      serverUrl,
      accessToken,
      'GET',
      `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/compare/${baseSha}...${encodeURIComponent(headRef)}`
    )
    if (typeof body?.total_commits === 'number') return body.total_commits
    return Array.isArray(body?.commits) ? body.commits.length : 0
  }

  // Returns the address of the pull request, built from its number
  async function openPullRequest(serverUrl, accessToken, repo, { title, source, target }) {
    validateRepoRef({ ...repo, branch: target })
    const body = await _request(
      serverUrl,
      accessToken,
      'POST',
      `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/pulls`,
      { title, head: source, base: target }
    )
    if (!Number.isInteger(body?.number)) throw _error('gitea_api_error', 502, 'Gitea returned no pull request')
    return `${serverUrl}/${repo.owner}/${repo.name}/pulls/${body.number}`
  }

  return {
    getUser,
    listRepos,
    listOwners,
    listBranches,
    getRepo,
    createRepo,
    countIncoming,
    openPullRequest,
  }
}

export default { createGiteaApiManager }
