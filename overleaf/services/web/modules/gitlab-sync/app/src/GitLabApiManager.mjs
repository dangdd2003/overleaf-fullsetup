import GitlabSyncSettings from './ModuleSettings.mjs'
import {
  encodedProjectPath,
  validateRepoName,
  validateRepoRef,
} from './GitLabRepoRef.mjs'

const USER_AGENT = 'overleaf-gitlab-sync'
const REQUEST_TIMEOUT_MS = 20 * 1000
const PER_PAGE = 50

// Maps GitLab's rate limit headers to an ISO retry time. Retry-After is in
// seconds; RateLimit-Reset is a Unix epoch in seconds.
export function retryAtFromHeaders(headers, now = Date.now()) {
  const retryAfter = headers.get('retry-after')
  if (retryAfter && Number.isFinite(Number(retryAfter))) {
    return new Date(now + Number(retryAfter) * 1000).toISOString()
  }
  const reset = headers.get('ratelimit-reset')
  if (reset && Number.isFinite(Number(reset)) && Number(reset) > 0) {
    return new Date(Number(reset) * 1000).toISOString()
  }
  return new Date(now + 60 * 1000).toISOString()
}

function _error(code, status, message, extra = {}) {
  const err = new Error(message)
  err.code = code
  err.status = status
  Object.assign(err, extra)
  return err
}

// accessToken is passed per call; the manager holds no credentials.
async function _request(accessToken, method, apiPath, body) {
  const url = `${GitlabSyncSettings.apiBase}${apiPath}`
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
      ...(body != null ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body != null ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (res.status === 401) {
    throw _error('reconnect_required', 401, 'GitLab authorization failed')
  }
  if (res.status === 429 || (res.status === 403 && (res.headers.get('ratelimit-remaining') === '0' || res.headers.get('retry-after')))) {
    throw _error('rate_limited', 429, 'GitLab rate limit reached', {
      retryAt: retryAtFromHeaders(res.headers),
    })
  }
  if (res.status === 403) {
    throw _error('insufficient_scope', 403, 'GitLab denied access; check token permissions')
  }
  if (method === 'POST' && apiPath === '/projects' && res.status === 409) {
    throw _error('repo_exists', 409, 'GitLab repository could not be created')
  }
  if (method === 'POST' && apiPath === '/projects' && res.status === 400) {
    const body = await res.json().catch(() => null)
    const pathErrors = body?.message?.path
    if (Array.isArray(pathErrors) && pathErrors.some(message => /has already been taken/i.test(message))) {
      throw _error('repo_exists', 409, 'GitLab repository already exists')
    }
  }
  if (method === 'GET' && apiPath.startsWith('/projects/') && res.status === 404) {
    throw _error('repo_not_found', 404, 'the repository was not found')
  }
  if (!res.ok) {
    throw _error('gitlab_api_error', res.status >= 500 ? 502 : 400, `GitLab API responded ${res.status}`)
  }
  if (res.status === 204) return { body: null, headers: res.headers }
  return { body: await res.json(), headers: res.headers }
}

function _nextPage(headers) {
  const next = headers.get('x-next-page')
  return next ? Number(next) : null
}

async function getUser(accessToken) {
  const { body } = await _request(accessToken, 'GET', '/user')
  return {
    id: body.id,
    username: body.username,
    email: body.commit_email || body.public_email || body.email || null,
  }
}

// Projects the user is a member of, matched by name or path.
// `search` is passed as a query parameter, never concatenated into the path.
async function listRepos(accessToken, { search = '', page = 1 } = {}) {
  const qs = new URLSearchParams({
    membership: 'true',
    simple: 'true',
    order_by: 'last_activity_at',
    per_page: String(PER_PAGE),
    page: String(page),
  })
  if (search) qs.set('search', search.slice(0, 128))
  const { body, headers } = await _request(accessToken, 'GET', `/projects?${qs}`)
  const next = _nextPage(headers)
  return {
    repos: body.filter(p => {
      try { validateRepoRef({ owner: p.namespace?.full_path, name: p.path, branch: p.default_branch }); return true } catch { return false }
    }).map(p => ({
      name: p.path,
      owner: { login: p.namespace.full_path },
      private: p.visibility !== 'public',
      default_branch: p.default_branch || 'main',
      empty: !p.default_branch,
    })),
    hasMore: next != null,
  }
}

// Namespaces the user may create projects in: groups at Developer or above,
// plus the user's own namespace.
async function listOwners(accessToken, username) {
  const { body } = await _request(
    accessToken,
    'GET',
    `/groups?min_access_level=30&all_available=false&per_page=${PER_PAGE}`
  )
  const owners = body.map(g => ({ login: g.full_path, id: g.id }))
  if (username) {
    const qs = new URLSearchParams({ search: username, per_page: '5' })
    const { body: spaces } = await _request(accessToken, 'GET', `/namespaces?${qs}`)
    const own = spaces.find(n => n.kind === 'user' && n.path === username)
    if (own) owners.unshift({ login: own.full_path, id: own.id, personal: true })
  }
  return owners
}

async function listBranches(accessToken, repo, page = 1) {
  validateRepoRef({ ...repo, branch: null })
  const qs = new URLSearchParams({ per_page: String(PER_PAGE), page: String(page) })
  const { body, headers } = await _request(
    accessToken,
    'GET',
    `/projects/${encodedProjectPath(repo)}/repository/branches?${qs}`
  )
  return {
    branches: body.map(b => b.name).filter(n => typeof n === 'string'),
    hasMore: _nextPage(headers) != null,
  }
}

async function getRepo(accessToken, repo) {
  validateRepoRef(repo)
  const { body } = await _request(
    accessToken,
    'GET',
    `/projects/${encodedProjectPath(repo)}`
  )
  return body
}

// namespaceId comes from listOwners, never from the request body directly.
async function createRepo(accessToken, { name, namespaceId, isPrivate }) {
  validateRepoName(name)
  const { body } = await _request(accessToken, 'POST', '/projects', {
    name,
    path: name,
    ...(namespaceId == null ? {} : { namespace_id: Number(namespaceId) }),
    visibility: isPrivate ? 'private' : 'public',
    initialize_with_readme: false,
  })
  return body
}

// GitLab's compare endpoint returns the commits in `to` that are not in
// `from`. It caps the commit list, so a truncated list is a lower bound;
// the count is the length of that array.
async function countIncoming(accessToken, repo, baseSha, headRef) {
  validateRepoRef({ ...repo, branch: headRef })
  const qs = new URLSearchParams({ from: baseSha, to: headRef, straight: 'false' })
  const { body } = await _request(
    accessToken,
    'GET',
    `/projects/${encodedProjectPath(repo)}/repository/compare?${qs}`
  )
  return Array.isArray(body.commits) ? body.commits.length : 0
}

const GitLabApiManager = {
  promises: {
    getUser,
    listRepos,
    listOwners,
    listBranches,
    getRepo,
    createRepo,
    countIncoming,
  },
}

export default GitLabApiManager
