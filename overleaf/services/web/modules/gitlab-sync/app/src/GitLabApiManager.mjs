import GitlabSyncSettings from './ModuleSettings.mjs'
import GuardedHttpClient from '../../../file-sync/app/src/GuardedHttpClient.mjs'
import {
  encodedProjectPath,
  validateOwnerPath,
  validateRepoName,
  validateRepoRef,
} from './GitLabRepoRef.mjs'
import { normalizeServerUrl } from '../../../gitea-sync/app/src/GiteaServerUrl.mjs'

const USER_AGENT = 'overleaf-gitlab-sync'
const REQUEST_TIMEOUT_MS = 20 * 1000
const PER_PAGE = 50
// Cap on one reply of a user's server, and on the pages of groups together
const MAX_REPLY_BYTES = 4 * 1024 * 1024
// Pages of groups read for the owner list
const MAX_GROUP_PAGES = 10
export const GITLAB_COM = 'https://gitlab.com'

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

async function _send({ token, serverUrl }, method, apiPath, body) {
  const options = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
      ...(body != null ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body != null ? JSON.stringify(body) : undefined,
  }
  if (serverUrl === GITLAB_COM) {
    return fetch(`${GitlabSyncSettings.apiBase}${apiPath}`, {
      ...options,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  }
  // The user entered this address: an old stored one is checked again, and only
  // the guarded client may call it
  const base = normalizeServerUrl(serverUrl)
  try {
    const res = await GuardedHttpClient.request(`${base}/api/v4${apiPath}`, {
      ...options,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_REPLY_BYTES,
      readErrorBody: true,
    })
    return new Response(res.body.length ? res.body : null, {
      status: res.status,
      headers: { 'x-next-page': res.headers['x-next-page'] || '', 'content-length': String(res.body.length) },
    })
  } catch (err) {
    if (err.code !== 'http_error') throw err
    return new Response(err.body, {
      status: err.status,
      headers: err.retryAfterMs == null ? {} : { 'retry-after': String(Math.ceil(err.retryAfterMs / 1000)) },
    })
  }
}

// session is { token, serverUrl }, passed per call; the manager holds no credentials.
async function _request(session, method, apiPath, body) {
  const res = await _send(session, method, apiPath, body)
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
  const reply = await res.json().catch(() => {
    throw _error('gitlab_api_error', 502, 'GitLab sent an invalid reply')
  })
  return { body: reply, headers: res.headers }
}

function _nextPage(headers) {
  const next = headers.get('x-next-page')
  return next ? Number(next) : null
}

async function getUser(session) {
  const { body } = await _request(session, 'GET', '/user')
  if (typeof body?.username !== 'string') throw _error('gitlab_api_error', 502, 'GitLab returned no user')
  return {
    id: body.id,
    username: body.username,
    email: body.commit_email || body.public_email || body.email || null,
  }
}

// Projects the user is a member of, matched by name or path.
// `search` is passed as a query parameter, never concatenated into the path.
async function listRepos(session, { search = '', page = 1 } = {}) {
  const qs = new URLSearchParams({
    membership: 'true',
    simple: 'true',
    order_by: 'last_activity_at',
    per_page: String(PER_PAGE),
    page: String(page),
  })
  if (search) qs.set('search', search.slice(0, 128))
  const { body, headers } = await _request(session, 'GET', `/projects?${qs}`)
  const next = _nextPage(headers)
  return {
    repos: body.slice(0, PER_PAGE).filter(p => {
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
async function listOwners(session, username) {
  const owners = []
  let page = 1
  let bytes = 0
  for (let read = 0; page != null && read < MAX_GROUP_PAGES && bytes <= MAX_REPLY_BYTES; read++) {
    const { body, headers } = await _request(
      session,
      'GET',
      `/groups?min_access_level=30&all_available=false&per_page=${PER_PAGE}&page=${page}`
    )
    for (const g of body.slice(0, PER_PAGE)) {
      try { validateOwnerPath(g.full_path); owners.push({ login: g.full_path, id: g.id }) } catch { /* Ignore malformed names */ }
    }
    bytes += Number(headers.get('content-length')) || 0
    page = _nextPage(headers)
  }
  if (username) {
    const qs = new URLSearchParams({ search: username, per_page: '5' })
    const { body: spaces } = await _request(session, 'GET', `/namespaces?${qs}`)
    const own = spaces.find(n => n.kind === 'user' && n.path === username)
    if (own) owners.unshift({ login: own.full_path, id: own.id, personal: true })
  }
  return owners
}

async function listBranches(session, repo, page = 1) {
  validateRepoRef({ ...repo, branch: null })
  const qs = new URLSearchParams({ per_page: String(PER_PAGE), page: String(page) })
  const { body, headers } = await _request(
    session,
    'GET',
    `/projects/${encodedProjectPath(repo)}/repository/branches?${qs}`
  )
  return {
    branches: body.slice(0, PER_PAGE).map(b => b.name).filter(branch => {
      try { validateRepoRef({ ...repo, branch }); return typeof branch === 'string' && branch.length > 0 } catch { return false }
    }),
    hasMore: _nextPage(headers) != null,
  }
}

async function getRepo(session, repo) {
  validateRepoRef(repo)
  const { body } = await _request(
    session,
    'GET',
    `/projects/${encodedProjectPath(repo)}`
  )
  return body
}

// namespaceId comes from listOwners, never from the request body directly.
async function createRepo(session, { name, namespaceId, isPrivate }) {
  validateRepoName(name)
  const { body } = await _request(session, 'POST', '/projects', {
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
async function countIncoming(session, repo, baseSha, headRef) {
  validateRepoRef({ ...repo, branch: headRef })
  const qs = new URLSearchParams({ from: baseSha, to: headRef, straight: 'false' })
  const { body } = await _request(
    session,
    'GET',
    `/projects/${encodedProjectPath(repo)}/repository/compare?${qs}`
  )
  return Array.isArray(body.commits) ? body.commits.length : 0
}

// Returns the address of the merge request, built from its number
async function openMergeRequest(session, repo, { title, source, target }) {
  validateRepoRef({ ...repo, branch: target })
  const { body } = await _request(
    session,
    'POST',
    `/projects/${encodedProjectPath(repo)}/merge_requests`,
    { title, source_branch: source, target_branch: target }
  )
  if (!Number.isInteger(body?.iid)) throw _error('gitlab_api_error', 502, 'GitLab returned no merge request')
  return `${session.serverUrl}/${repo.owner}/${repo.name}/-/merge_requests/${body.iid}`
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
    openMergeRequest,
  },
}

export default GitLabApiManager
