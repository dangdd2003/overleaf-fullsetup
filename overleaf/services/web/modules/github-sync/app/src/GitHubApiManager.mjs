import Settings from '@overleaf/settings'

const USER_AGENT = 'overleaf-github-sync'
// A hung GitHub call must not hold a request or a sync lock indefinitely
const REQUEST_TIMEOUT_MS = 20 * 1000

// Pinned REST API version; the Accept header and the version header stay together
const API_VERSION = '2026-03-10'
// Used when GitHub sends a rate limit error without a reset time
const DEFAULT_RETRY_MS = 60 * 1000

function _retryAt(res) {
  const retryAfter = Number(res.headers.get('retry-after'))
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return new Date(Date.now() + retryAfter * 1000)
  }
  const reset = Number(res.headers.get('x-ratelimit-reset'))
  if (Number.isFinite(reset) && reset > 0) return new Date(reset * 1000)
  return new Date(Date.now() + DEFAULT_RETRY_MS)
}

// Lets the route tell an expired or revoked grant (reconnect), a rate limit
// (wait until retryAt) and a missing permission (the user lacks access) apart.
function _apiError(res, apiPath) {
  if (res.status === 401) {
    const err = new Error('GitHub authorization failed')
    err.code = 'reconnect_required'
    err.status = 401
    return err
  }
  const rateLimited =
    res.status === 429 ||
    (res.status === 403 &&
      (res.headers.get('x-ratelimit-remaining') === '0' || res.headers.get('retry-after')))
  if (rateLimited) {
    const err = new Error('GitHub rate limit reached')
    err.code = 'rate_limited'
    err.status = 429
    err.retryAt = _retryAt(res).toISOString()
    return err
  }
  if (res.status === 403) {
    const err = new Error('GitHub denied access to this resource')
    err.code = 'permission_denied'
    err.status = 403
    return err
  }
  if (res.status === 404 && apiPath.startsWith('/repos/')) {
    const err = new Error('the repository was not found')
    err.code = 'repo_not_found'
    err.status = 404
    return err
  }
  const err = new Error(`GitHub API responded ${res.status}`)
  err.status = res.status
  return err
}

async function _request(token, method, apiPath, body) {
  const url = `${Settings.githubSync.apiBase}${apiPath}`
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': API_VERSION,
      'User-Agent': USER_AGENT,
      ...(body != null ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body != null ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) throw _apiError(res, apiPath)
  if (res.status === 204) return null
  return res.json()
}

async function getUser(token) {
  return _request(token, 'GET', '/user')
}

async function getPrimaryEmail(token) {
  const emails = await _request(token, 'GET', '/user/emails')
  const verified = emails.filter(e => e.verified)
  const primary = verified.find(e => e.primary)
  return (primary || verified[0] || emails[0] || {}).email || null
}

const REPO_PAGE_SIZE = 100
// A search reads at most this many pages per request, then returns a nextPage
// cursor, so there is no fixed cap on how many repositories it can reach.
const SEARCH_PAGES_PER_REQUEST = 10

function _repoSummary(r) {
  return {
    name: r.name,
    owner: { login: r.owner.login },
    private: r.private,
    default_branch: r.default_branch,
    // GitHub updates size with a delay, so 0 does not mean that it has no content.
    // The branch list tells once a repository is selected.
    empty: false,
  }
}

async function listRepos(token, { search = '', page = 1 } = {}) {
  const needle = String(search || '').trim().toLowerCase()
  const matched = []
  let current = page
  let hasMore = false
  for (let scanned = 0; scanned < (needle ? SEARCH_PAGES_PER_REQUEST : 1); scanned++) {
    const batch = await _request(
      token,
      'GET',
      `/user/repos?per_page=${REPO_PAGE_SIZE}&sort=updated&affiliation=owner,collaborator,organization_member&page=${current}`
    )
    for (const repo of batch) {
      if (!needle || repo.name.toLowerCase().includes(needle)) matched.push(_repoSummary(repo))
    }
    hasMore = batch.length === REPO_PAGE_SIZE
    current += 1
    if (!hasMore || matched.length >= REPO_PAGE_SIZE) break
  }
  return { repos: matched, hasMore, nextPage: hasMore ? current : null }
}

async function listBranches(token, { owner, name }, page = 1) {
  const batch = await _request(
    token,
    'GET',
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branches?per_page=${REPO_PAGE_SIZE}&page=${page}`
  )
  return {
    branches: batch.map(b => b.name),
    hasMore: batch.length === REPO_PAGE_SIZE,
  }
}

async function listOrgs(token) {
  const orgs = await _request(token, 'GET', '/user/orgs?per_page=100')
  return orgs.map(o => ({ login: o.login }))
}

// size is 0 only for a repository without branches: GitHub updates its own size
// with a delay, and reports 0 for one that was just pushed to.
async function getRepo(token, owner, name) {
  const repo = await _request(
    token,
    'GET',
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
  )
  if (repo.size !== 0) return repo
  const { branches } = await listBranches(token, { owner, name })
  return branches.length > 0 ? { ...repo, size: 1 } : repo
}

async function createRepo(token, { name, isPrivate, orgLogin }) {
  const apiPath = orgLogin
    ? `/orgs/${encodeURIComponent(orgLogin)}/repos`
    : '/user/repos'
  try {
    return await _request(token, 'POST', apiPath, {
      name,
      private: Boolean(isPrivate),
      gitignore_template: 'TeX',
      auto_init: false,
    })
  } catch (err) {
    if (err.status !== 422) throw err
    // 422 also covers invalid names, so a taken name is confirmed before it is reported
    const owner = orgLogin || (await getUser(token)).login
    const exists = await getRepo(token, owner, name).then(
      () => true,
      e => {
        if (e.status === 404) return false
        throw e
      }
    )
    if (!exists) throw err
    const taken = new Error(`repository ${owner}/${name} already exists`)
    taken.code = 'repo_exists'
    taken.status = 409
    throw taken
  }
}

// per_page=1: only ahead_by is read, so the file list is not downloaded
async function compareCommits(token, owner, name, baseSha, headRef) {
  return _request(
    token,
    'GET',
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/compare/${encodeURIComponent(baseSha)}...${encodeURIComponent(headRef)}?per_page=1`
  )
}

const GitHubApiManager = {
  promises: {
    getUser,
    getPrimaryEmail,
    listRepos,
    listBranches,
    listOrgs,
    getRepo,
    createRepo,
    compareCommits,
  },
}

export default GitHubApiManager
