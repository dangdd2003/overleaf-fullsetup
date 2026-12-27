import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import { getRawReqInput } from '../../../../app/src/infrastructure/Validation.mjs'
import GuardedHttpClient from '../../../file-sync/app/src/GuardedHttpClient.mjs'
import { isWithinBase, normalizeServerUrl, parseOutboundUrl } from '../../../file-sync/app/src/AddressGuard.mjs'
import { NextcloudCredentials } from './models/NextcloudSyncModels.mjs'
import NextcloudAccount from './NextcloudAccount.mjs'
import { projects } from './NextcloudProjects.mjs'

const SESSION_KEY = 'nextcloudLogin'
const LOGIN_MAX_AGE_MS = 20 * 60 * 1000

function sendError(res, err) {
  const status = err.status >= 400 && err.code !== 'http_error' ? err.status : err.code === 'invalid_url' || err.code === 'blocked_address' ? 400 : 503
  const code = err.code && err.code !== 'http_error' ? err.code : 'provider_unavailable'
  // Cloudflare replaces the body of a 502 or 504, so the code would be lost
  return res.status(status > 500 ? 503 : status).json({ code, message: status < 500 ? err.message : 'Nextcloud request failed' })
}

function invalidResponse() {
  return Object.assign(new Error('Invalid Nextcloud response'), { code: 'invalid_provider_response', status: 502 })
}

function validEndpoint(value, base) {
  if (typeof value !== 'string' || !isWithinBase(value, base)) return false
  try {
    parseOutboundUrl(value)
    return true
  } catch {
    return false
  }
}

async function link(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    await NextcloudAccount.requireAccess(userId)
    NextcloudAccount.checkConfigured()
    delete req.session[SESSION_KEY]
    const serverUrl = normalizeServerUrl(getRawReqInput(req).body?.serverUrl, { allowPath: true })
    const reply = await GuardedHttpClient.request(`${serverUrl}/index.php/login/v2`, {
      method: 'POST',
      // Nextcloud shows it as the name of the connected app
      headers: { 'User-Agent': Settings.appName.replace(/[^\x20-\x7e]/g, '') || 'LaTeX editor' },
      maxBytes: 64 * 1024,
    })
    const data = JSON.parse(reply.body.toString('utf8'))
    if (!validEndpoint(data.login, serverUrl) || !validEndpoint(data.poll?.endpoint, serverUrl) || typeof data.poll?.token !== 'string' || !data.poll.token) throw invalidResponse()
    req.session[SESSION_KEY] = { userId: String(userId), serverUrl, endpoint: data.poll.endpoint, token: data.poll.token, createdAt: Date.now() }
    return res.json({ loginUrl: data.login })
  } catch (err) {
    return sendError(res, err)
  }
}

async function poll(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    await NextcloudAccount.requireAccess(userId)
    NextcloudAccount.checkConfigured()
    const pending = req.session[SESSION_KEY]
    if (!pending || pending.userId !== String(userId) || Date.now() - pending.createdAt >= LOGIN_MAX_AGE_MS || !validEndpoint(pending.endpoint, pending.serverUrl)) {
      delete req.session[SESSION_KEY]
      return res.status(400).json({ code: 'invalid_state', message: 'Start Nextcloud linking again' })
    }
    let reply
    try {
      reply = await GuardedHttpClient.request(pending.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: pending.token }).toString(),
        maxBytes: 64 * 1024,
      })
    } catch (err) {
      if (err.code === 'http_error' && err.status === 404) return res.json({ linked: false })
      throw err
    }
    delete req.session[SESSION_KEY]
    const data = JSON.parse(reply.body.toString('utf8'))
    if (typeof data.loginName !== 'string' || !data.loginName || typeof data.appPassword !== 'string' || !data.appPassword) throw invalidResponse()
    await NextcloudAccount.store(userId, { serverUrl: pending.serverUrl, loginName: data.loginName, appPassword: data.appPassword })
    // Linked projects are checked at once, not at the next scheduled check.
    // Awaited, so the settings page can ask whether to start the sync.
    await projects.accountLinked(userId).catch(err => logger.warn({ err: err.code }, 'nextcloud-sync: check after linking failed'))
    return res.json({ linked: true })
  } catch (err) {
    return sendError(res, err)
  }
}

async function status(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    const [allowed, doc] = await Promise.all([NextcloudAccount.hasAccess(userId), NextcloudCredentials.findOne({ user_id: userId })])
    return res.json({ linked: Boolean(doc?.encryptedAppPassword), username: doc?.loginName || null, serverUrl: doc?.serverUrl || null, linkedAt: doc?.linkedAt || null, reconnectRequired: Boolean(doc?.reconnectRequired), turnedOff: !allowed })
  } catch (err) {
    return sendError(res, err)
  }
}

async function unlink(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    delete req.session[SESSION_KEY]
    await NextcloudAccount.unlink(userId)
    return res.sendStatus(204)
  } catch (err) {
    return sendError(res, err)
  }
}

const NextcloudRouter = {
  apply(webRouter) {
    const requireLogin = AuthenticationController.requireLogin()
    const linkLimit = RateLimiterMiddleware.rateLimit(new RateLimiter('nextcloud-link', { points: 10, duration: 3600 }))
    const pollLimit = RateLimiterMiddleware.rateLimit(new RateLimiter('nextcloud-poll', { points: 120, duration: 60 }))
    const unlinkLimit = RateLimiterMiddleware.rateLimit(new RateLimiter('nextcloud-unlink', { points: 10, duration: 3600 }))
    webRouter.post('/auth/nextcloud/link', requireLogin, linkLimit, link)
    webRouter.post('/auth/nextcloud/poll', requireLogin, pollLimit, poll)
    webRouter.get('/auth/nextcloud/status', requireLogin, status)
    webRouter.post('/auth/nextcloud/unlink', requireLogin, unlinkLimit, unlink)
  },
}

export default NextcloudRouter
