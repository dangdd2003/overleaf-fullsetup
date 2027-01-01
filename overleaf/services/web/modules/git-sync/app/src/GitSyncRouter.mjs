import logger from '@overleaf/logger'
import { expressify } from '@overleaf/promise-utils'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import { createPkcePair, createState, verifyState } from './GitOAuth.mjs'

// Per user. Syncs are cheap to repeat but each one clones, fetches and pushes,
// so they are capped; creating repos is rare and capped tighter.
export const SYNC_RATE_LIMIT = { points: 10, duration: 60 }
export const CREATE_REPO_RATE_LIMIT = { points: 10, duration: 60 * 60 }
// Per user: an import clones a whole repo and creates a project.
export const IMPORT_RATE_LIMIT = { points: 10, duration: 60 * 60 }

// One error body for every route: { code, message, retryAt? }. A busy sync is
// 409, a rate limit 429 with the time to try again, a dead grant 401.
export function sendSyncError(res, err) {
  const status = err.code === 'busy' ? 409 : err.status || 400
  const body = { code: err.code || 'error', message: err.message }
  if (err.retryAt) body.retryAt = err.retryAt
  if (err.repo) body.repo = err.repo
  // Cloudflare replaces the body of a 502 or 504, so the code would be lost
  return res.status(status > 500 ? 503 : status).json(body)
}

// While linking, a 401 means the entered token is wrong: nothing to reconnect yet
export function sendLinkError(res, err) {
  if (err.code !== 'reconnect_required') return sendSyncError(res, err)
  return sendSyncError(res, {
    code: 'token_refused',
    message: 'The server refused the access token',
    status: 400,
  })
}

// Time a user has to sign in at the provider
const OAUTH_SESSION_MS = 10 * 60 * 1000

/**
 * Sign-in routes for a provider's own cloud. oauth is made by createGitOAuth.
 * saveAccount(userId, tokens) reads the account the tokens belong to and stores
 * it; it can return details for the audit log. The routes exist only when the
 * OAuth app is set up. The callback is on the non-CSRF router, so the state is
 * what stops an attacker from linking their own account to a victim's session.
 */
export function createOAuthRoutes(provider, oauth, saveAccount) {
  const sessionKey = `${provider.id}SyncOAuth`

  async function start(req, res) {
    try {
      await provider.credentials.requireAccess(req.user._id)
      const { verifier, challenge } = createPkcePair()
      const state = createState()
      req.session[sessionKey] = { state, verifier, userId: String(req.user._id), createdAt: Date.now() }
      res.redirect(oauth.buildAuthorizeUrl({ state, challenge }))
    } catch (err) {
      sendSyncError(res, err)
    }
  }

  async function callback(req, res) {
    const pending = req.session[sessionKey]
    delete req.session[sessionKey]
    try {
      if (
        !pending ||
        pending.userId !== String(req.user._id) ||
        Date.now() - pending.createdAt > OAUTH_SESSION_MS ||
        !verifyState(pending.state, req.query.state) ||
        typeof req.query.code !== 'string'
      ) {
        throw Object.assign(new Error(`Invalid ${provider.label} authorization state`), { code: 'invalid_state', status: 400 })
      }
      await provider.credentials.requireAccess(req.user._id)
      const tokens = await oauth.exchangeCode({ code: req.query.code, verifier: pending.verifier })
      const details = await saveAccount(req.user._id, tokens)
      await UserAuditLogHandler.promises.addEntry(req.user._id, `link-${provider.id}`, req.user._id, req.ip, details || {})
      req.session.projectSyncSuccessMessage = req.i18n.translate('git_sync_account_linked', { provider: provider.label })
      return res.redirect('/user/settings#project-sync')
    } catch (err) {
      // A page load, not an API call: back to the settings, which show the error
      logger.warn(
        { err, code: err.code, oauthError: err.oauthError, description: err.oauthErrorDescription },
        `[${provider.label}Sync] OAuth callback failed`
      )
      return res.redirect(`/user/settings?${provider.id}=error#project-sync`)
    }
  }

  return {
    start,
    callback,
    apply(router) {
      if (!provider.oauthConfigured()) return
      router.get(`/auth/${provider.id}/oauth`, AuthenticationController.requireLogin(), start)
    },
    applyNonCsrfRouter(router) {
      if (!provider.oauthConfigured()) return
      router.get(`/auth/${provider.id}/callback`, AuthenticationController.requireLogin(), callback)
    },
  }
}

// A refused token is remembered, so that the status asks for a new link
async function _sendAccountError(provider, req, res, err) {
  if (err.code === 'reconnect_required') {
    await provider.credentials
      .markReconnectRequired(req.user._id)
      .catch(markErr => logger.warn({ err: markErr }, 'failed to mark reconnect'))
  }
  sendSyncError(res, err)
}

// Per user and group of routes. Each read can make several calls to the git server.
export const READ_RATE_LIMIT = { points: 60, duration: 60 }

// The app's own limits answer in the same shape as a provider's rate limit
function _rateLimit(name, limit) {
  return RateLimiterMiddleware.rateLimit(new RateLimiter(name, limit), {
    onLimited: (res, { msBeforeNext }) =>
      sendSyncError(res, {
        code: 'rate_limited',
        message: 'Rate limit reached, please try again later',
        status: 429,
        retryAt: new Date(Date.now() + msBeforeNext).toISOString(),
      }),
  })
}

// Query values are clamped: the search is short text, the page a small number
function _query(req) {
  const search = typeof req.query?.search === 'string' ? req.query.search.slice(0, 100) : ''
  const page = Math.max(1, Math.min(1000, parseInt(req.query?.page, 10) || 1))
  return { search, page }
}

/**
 * Project sync routes for one git provider. provider.routeBase is the path base,
 * provider.rateLimitPrefix names the limiters, provider.label is used in messages
 * and provider.codes gives the codes the frontend reads. manager is the object
 * returned by createGitSyncManager(provider).
 */
export function createGitSyncRouter(provider, manager) {
  async function _requireWriteAccess(req, res) {
    const canWrite = await AuthorizationManager.promises.canUserWriteProjectContent(
      req.user._id,
      req.params.projectId,
      null
    )
    if (!canWrite) {
      res.status(403).json({ code: 'forbidden', message: 'No write access' })
      return false
    }
    return true
  }

  async function _requireLinkedOwner(req, res) {
    const stateDoc = await manager.promises.getState(req.params.projectId)
    if (!stateDoc) {
      res.status(404).json({ code: 'notLinked', message: `project is not linked to ${provider.label}` })
      return null
    }
    // Being the linked owner is not enough on its own: the link outlives changes
    // to project membership, so re-check write access on every sync.
    if (!(await _requireWriteAccess(req, res))) return null
    if (String(stateDoc.user_id) !== String(req.user._id)) {
      res.status(403).json({
        code: provider.codes.ownerOnlyLink,
        message: 'Only the linked owner can sync this project',
      })
      return null
    }
    return stateDoc
  }

  async function status(req, res) {
    const canRead = await AuthorizationManager.promises.canUserReadProject(
      req.user._id,
      req.params.projectId,
      null
    )
    if (!canRead) {
      return res.status(403).json({ code: 'forbidden', message: 'No read access' })
    }
    res.json(await manager.promises.getStatus(req.params.projectId))
  }

  async function sync(req, res) {
    const stateDoc = await _requireLinkedOwner(req, res)
    if (!stateDoc) return
    try {
      res.json(await manager.promises.sync(req.params.projectId, req.body?.message))
    } catch (err) {
      sendSyncError(res, err)
    }
  }

  async function unlinkProject(req, res) {
    const stateDoc = await _requireLinkedOwner(req, res)
    if (!stateDoc) return
    try {
      await manager.promises.unlinkProject(req.params.projectId)
      res.json({ ok: true })
    } catch (err) {
      sendSyncError(res, err)
    }
  }

  async function continueMerge(req, res) {
    const stateDoc = await _requireLinkedOwner(req, res)
    if (!stateDoc) return
    try {
      res.json(await manager.promises.continueAfterManualMerge(req.params.projectId))
    } catch (err) {
      sendSyncError(res, err)
    }
  }

  async function createRepo(req, res) {
    const { name, owner, isPrivate } = req.body
    if (!name) {
      return res.status(400).json({ code: 'invalidParameters', message: 'name is required' })
    }
    // createRepo does not go through _requireLinkedOwner (there is no link yet),
    // so it needs its own write-access check, which also runs before the
    // already-linked answer so that it reveals nothing to users without access.
    if (!(await _requireWriteAccess(req, res))) return
    const existing = await manager.promises.getState(req.params.projectId)
    if (existing) {
      return res.status(409).json({ code: 'alreadyLinked', message: 'already linked' })
    }
    try {
      const result = await manager.promises.createRepoAndLink(req.user._id, req.params.projectId, {
        name,
        owner,
        isPrivate,
      })
      res.json(result)
    } catch (err) {
      const status = err.code === provider.codes.ownerOnlyLink ? 403 : err.status || 400
      await _sendAccountError(provider, req, res, { ...err, message: err.message, status })
    }
  }

  return {
    apply(webRouter) {
      const requireLogin = AuthenticationController.requireLogin()
      // Created here, not at import, so nothing is set up unless the router is applied
      const syncRateLimit = _rateLimit(`${provider.rateLimitPrefix}-sync`, SYNC_RATE_LIMIT)
      const createRepoRateLimit = _rateLimit(`${provider.rateLimitPrefix}-create-repo`, CREATE_REPO_RATE_LIMIT)
      const statusRateLimit = _rateLimit(`${provider.rateLimitPrefix}-status`, READ_RATE_LIMIT)
      const base = provider.routeBase
      webRouter.get(`${base}/status`, requireLogin, statusRateLimit, expressify(status))
      webRouter.post(`${base}/sync`, requireLogin, syncRateLimit, expressify(sync))
      webRouter.post(`${base}/unlink`, requireLogin, expressify(unlinkProject))
      webRouter.post(`${base}/continue-merge`, requireLogin, syncRateLimit, expressify(continueMerge))
      webRouter.post(`${base}/create-repo`, requireLogin, createRepoRateLimit, expressify(createRepo))
    },
  }
}

/**
 * Account routes for one git provider: status, repository list and search,
 * organisations, branches, import and unlink. The connect step (OAuth, or the
 * server and token form) stays with the provider.
 * provider.oauthConfigured, where present, says whether the sign-in to the
 * provider's own cloud is set up. Without it that cloud is not supported.
 * provider.routePrefixes lists the account paths; the first is primary, and
 * the others are aliases that serve everything except branches. manager is the
 * object returned by createGitSyncManager(provider).
 */
export function createGitAccountRouter(provider, manager) {
  const primary = provider.routePrefixes[0]
  const aliases = provider.routePrefixes.slice(1)

  async function accountStatus(req, res) {
    const creds = await provider.credentials.getCredentials(req.user._id)
    // Loaded here, so importing this router does not open Mongo
    const { isTurnedOff } = await import('../../../admin-user-management/app/src/AdminUserFeatures.mjs')
    const hasAccess = await provider.credentials.hasAccess(req.user._id)
    res.json({ linked: Boolean(creds), username: provider.usernameOf(creds),
      // An account that is turned off never has access
      ...(!hasAccess && (await isTurnedOff(req.user._id, `${provider.id}Sync`)) && { turnedOff: true }),
      ...(creds?.reconnectRequired && { reconnectRequired: true }),
      // Only an own server. The provider's cloud is linked again by its sign-in
      ...(creds?.serverUrl && creds.serverUrl !== provider.cloudUrl && { serverUrl: creds.serverUrl }),
      ...(provider.oauthConfigured?.() === false && { oauthUnavailable: true }),
    })
  }

  async function repos(req, res) {
    try {
      const session = await _accountSession(req.user._id)
      res.json(await provider.api.listRepos(session, _query(req)))
    } catch (err) {
      await _sendAccountError(provider, req, res, err)
    }
  }

  async function branches(req, res) {
    const owner = req.query?.owner
    const name = req.query?.name
    if (!owner || !name) {
      return res.status(400).json({ code: 'invalidParameters', message: 'owner and name are required' })
    }
    try {
      provider.validateRepoRef({ owner, name })
      const session = await _accountSession(req.user._id)
      const { page } = _query(req)
      res.json(await provider.api.listBranches(session, { owner, name }, page))
    } catch (err) {
      await _sendAccountError(provider, req, res, err)
    }
  }

  // The account's organisations and its username, the owners a new repo can use
  async function orgs(req, res) {
    try {
      const session = await _accountSession(req.user._id)
      const list = await provider.api.listOrgs(session)
      res.json({ orgs: list, username: provider.usernameOf(session.creds) })
    } catch (err) {
      await _sendAccountError(provider, req, res, err)
    }
  }

  async function unlink(req, res) {
    const userId = req.user._id
    await UserAuditLogHandler.promises.addEntry(
      userId,
      `unlink-${provider.id}`,
      userId,
      req.ip,
      {}
    )
    await provider.afterUnlink?.(userId)
    await manager.promises.unlinkAccount(userId)
    res.json({ ok: true })
  }

  async function importProject(req, res) {
    const { repoOwner, repoName, branch, projectName } = req.body
    if (!repoOwner || !repoName) {
      return res.status(400).json({
        code: 'invalidParameters',
        message: 'repoOwner and repoName are required',
      })
    }
    try {
      const result = await manager.promises.importProject(req.user._id, {
        repoOwner,
        repoName,
        branch,
        projectName,
      })
      res.json(result)
    } catch (err) {
      await _sendAccountError(provider, req, res, err)
    }
  }

  // Session for account calls: a token is fetched only for a linked account
  async function _accountSession(userId) {
    const creds = await provider.credentials.getCredentials(userId)
    if (!creds) {
      const err = new Error(`the ${provider.label} account is not linked`)
      err.code = 'reconnect_required'
      err.status = 401
      throw err
    }
    const token = await provider.credentials.getAccessToken(userId, creds)
    return { userId, token, creds, serverUrl: provider.serverUrl(creds) }
  }

  return {
    apply(webRouter) {
      const requireLogin = AuthenticationController.requireLogin()
      // Created here, not at import, so nothing is set up unless the router is applied
      const importRateLimit = _rateLimit(`${provider.rateLimitPrefix}-import`, IMPORT_RATE_LIMIT)
      const readRateLimit = _rateLimit(`${provider.rateLimitPrefix}-read`, READ_RATE_LIMIT)
      const paths = prefix => ({
        status: `${prefix}/status`,
        repos: `${prefix}/repos`,
        orgs: `${prefix}/orgs`,
        unlink: `${prefix}/unlink`,
        import: `${prefix}/import`,
      })
      for (const prefix of [primary, ...aliases]) {
        const p = paths(prefix)
        webRouter.get(p.status, requireLogin, expressify(accountStatus))
        webRouter.get(p.repos, requireLogin, readRateLimit, expressify(repos))
        webRouter.get(p.orgs, requireLogin, readRateLimit, expressify(orgs))
        webRouter.post(p.unlink, requireLogin, expressify(unlink))
        webRouter.post(p.import, requireLogin, importRateLimit, expressify(importProject))
      }
      // Branches of a repository, one page at a time (primary path only)
      webRouter.get(`${primary}/branches`, requireLogin, readRateLimit, expressify(branches))
    },
  }
}
