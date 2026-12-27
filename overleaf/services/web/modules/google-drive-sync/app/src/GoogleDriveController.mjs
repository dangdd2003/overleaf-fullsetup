import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import GoogleDriveOAuthManager from './GoogleDriveOAuthManager.mjs'
import { projects } from './GoogleDriveProjects.mjs'

const SETTINGS_PATH = '/user/settings'
const STATE_SESSION_KEY = 'googleDriveOAuthState'

function sendError(res, err) {
  if (err.status && err.code) {
    // Cloudflare replaces the body of a 502 or 504, so the code would be lost
    const status = err.status > 500 ? 503 : err.status
    return res.status(status).json({ code: err.code, message: err.message })
  }
  logger.error({ err }, 'google-drive-sync: request failed')
  return res.status(500).json({ code: 'internal', message: 'Google Drive request failed' })
}

function finishWithResult(res, result) {
  return res.redirect(`${SETTINGS_PATH}?google-drive=${result}#project-sync`)
}

function sameText(a, b) {
  const left = Buffer.from(String(a ?? ''))
  const right = Buffer.from(String(b ?? ''))
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

async function status(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    const linked = await GoogleDriveOAuthManager.isLinked(userId)
    res.json({
      linked: linked.isLinked,
      username: linked.googleEmail || null,
      linkedAt: linked.linkedAt || null,
      turnedOff: linked.turnedOff,
      reconnectRequired: Boolean(linked.reconnectRequired),
    })
  } catch (err) {
    sendError(res, err)
  }
}

async function startOAuth(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    await GoogleDriveOAuthManager.requireAccess(userId)
  } catch (err) {
    return sendError(res, err)
  }
  if (!Settings.googleDrive?.clientId || !Settings.googleDrive?.clientSecret) {
    logger.warn({}, 'google-drive-sync: OAuth client is not configured')
    return finishWithResult(res, 'not_configured')
  }
  const { url, state } = GoogleDriveOAuthManager.getAuthorizationUrl(userId)
  // Bound to this browser session, so a state obtained elsewhere cannot finish the flow here
  req.session[STATE_SESSION_KEY] = state
  return res.redirect(url)
}

async function oauthCallback(req, res) {
  const expected = req.session?.[STATE_SESSION_KEY]
  delete req.session?.[STATE_SESSION_KEY]
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (!expected || !sameText(expected, req.query.state)) {
    return finishWithResult(res, 'invalid_state')
  }
  if (req.query.error) {
    return finishWithResult(res, 'denied')
  }
  if (!req.query.code) {
    return finishWithResult(res, 'invalid_state')
  }
  try {
    await GoogleDriveOAuthManager.handleOAuthCallback(
      userId,
      String(req.query.code),
      String(req.query.state)
    )
    // Folders that already exist are imported through the import panel, not here
    await projects.accountLinked(userId)
    return finishWithResult(res, 'connected')
  } catch (err) {
    // Log the code only: the message may carry provider details
    logger.warn({ code: err.code }, 'google-drive-sync: OAuth callback failed')
    return finishWithResult(res, 'error')
  }
}

async function unlink(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    await GoogleDriveOAuthManager.unlinkAccount(userId)
    res.sendStatus(204)
  } catch (err) {
    sendError(res, err)
  }
}

export default { status, startOAuth, oauthCallback, unlink }
