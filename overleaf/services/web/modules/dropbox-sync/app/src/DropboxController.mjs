import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import DropboxCredentialsManager from './DropboxCredentialsManager.mjs'
import DropboxClient from './DropboxClient.mjs'
import * as OAuth from './DropboxOAuthManager.mjs'
import { createPkcePair } from './DropboxPkce.mjs'
import { projects } from './DropboxProjects.mjs'

const OAUTH_STATE_MAX_AGE_MS = 15 * 60 * 1000
const OAUTH_SESSION_KEY = 'dropboxOAuth'
const SETTINGS_PATH = '/user/settings'

function sendError(res, err) {
  if (err.status && err.code) {
    // Cloudflare replaces the body of a 502 or 504, so the code would be lost
    const status = err.status > 500 ? 503 : err.status
    return res.status(status).json({ code: err.code, message: err.message })
  }
  logger.error({ err }, 'dropbox-sync: request failed')
  return res.status(500).json({ code: 'internal', message: 'Dropbox request failed' })
}

function sameText(a, b) {
  const left = Buffer.from(String(a ?? ''))
  const right = Buffer.from(String(b ?? ''))
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

async function status(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    const [allowed, doc] = await Promise.all([
      DropboxCredentialsManager.hasAccess(userId),
      DropboxCredentialsManager.getCredentials(userId),
    ])
    res.json({
      linked: Boolean(doc?.encryptedRefreshToken),
      username: doc?.dropboxEmail || doc?.dropboxDisplayName || null,
      linkedAt: doc?.linkedAt || null,
      turnedOff: !allowed,
      reconnectRequired: Boolean(doc?.reconnectRequired),
    })
  } catch (err) {
    sendError(res, err)
  }
}

async function startOAuth(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    await DropboxCredentialsManager.requireAccess(userId)
  } catch (err) {
    return sendError(res, err)
  }
  if (!Settings.dropboxSync?.clientId || !Settings.dropboxSync?.clientSecret) {
    logger.warn({}, 'dropbox-sync: OAuth client is not configured')
    return finishWithResult(res, 'not_configured')
  }
  const pkce = createPkcePair()
  const state = crypto.randomBytes(24).toString('base64url')
  // The verifier and state live in the session, so only this browser can finish the flow
  req.session[OAUTH_SESSION_KEY] = {
    state,
    verifier: pkce.verifier,
    userId: String(userId),
    createdAt: Date.now(),
  }
  return res.redirect(
    OAuth.buildAuthorizeUrl({ state, codeChallenge: pkce.challenge })
  )
}

function finishWithResult(res, result) {
  return res.redirect(`${SETTINGS_PATH}?dropbox=${result}#project-sync`)
}

async function oauthCallback(req, res) {
  const stored = req.session?.[OAUTH_SESSION_KEY]
  delete req.session?.[OAUTH_SESSION_KEY]
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (
    !stored ||
    Date.now() - stored.createdAt > OAUTH_STATE_MAX_AGE_MS ||
    !sameText(stored.state, req.query.state) ||
    stored.userId !== String(userId)
  ) {
    return finishWithResult(res, 'invalid_state')
  }
  if (req.query.error || !req.query.code) {
    return finishWithResult(res, 'denied')
  }
  try {
    const tokens = await OAuth.exchangeCode({
      code: String(req.query.code),
      codeVerifier: stored.verifier,
    })
    if (!tokens.refresh_token) {
      throw new Error('Dropbox did not return a refresh token')
    }
    // Only this first call uses the new access token directly; later calls go
    // through the stored, refreshed credentials.
    const client = new DropboxClient({
      apiBase: Settings.dropboxSync.apiBase,
      contentBase: Settings.dropboxSync.contentBase,
      getAccessToken: async () => tokens.access_token,
      refreshAccessToken: async () => {
        const err = new Error('Dropbox must be reconnected')
        err.code = 'reconnect_required'
        throw err
      },
    })
    const account = await client.getCurrentAccount()
    await DropboxCredentialsManager.storeCredentials(userId, {
      accountId: account.account_id,
      email: account.email,
      displayName: account.name?.display_name,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresIn: tokens.expires_in,
      scope: tokens.scope,
    })
    // Linked projects are checked at once, not at the next scheduled check.
    // Awaited, so the settings page can ask whether to start the sync.
    await projects.accountLinked(userId).catch(err => {
      logger.warn({ err: err.code }, 'dropbox-sync: check after linking failed')
    })
    return finishWithResult(res, 'connected')
  } catch (err) {
    // Log the code only: the error text may contain provider details
    logger.warn({ code: err.code }, 'dropbox-sync: OAuth callback failed')
    return finishWithResult(res, 'error')
  }
}

async function unlink(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    await DropboxCredentialsManager.deleteCredentials(userId)
    res.sendStatus(204)
  } catch (err) {
    sendError(res, err)
  }
}

export default { status, startOAuth, oauthCallback, unlink }
