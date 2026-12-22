import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import dropboxPollScheduler from './DropboxPollScheduler.mjs'

const MAX_ACCOUNT_ID_LENGTH = 128
const CHALLENGE_PATTERN = /^[A-Za-z0-9._~+\/=-]{1,256}$/


/**
 * Checks X-Dropbox-Signature: HMAC-SHA256 of the exact request bytes, keyed by
 * the app secret, compared in constant time.
 */
export function verifySignature(rawBody, signatureHeader, secret) {
  if (!secret || !Buffer.isBuffer(rawBody)) return false
  if (typeof signatureHeader !== 'string') return false
  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex')
  const given = Buffer.from(signatureHeader.trim().toLowerCase())
  const wanted = Buffer.from(expected)
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted)
}

/** Dropbox verifies the endpoint by echoing the challenge as plain text. */
export function challenge(req, res) {
  const value = req.query.challenge
  if (typeof value !== 'string' || !CHALLENGE_PATTERN.test(value)) {
    return res.sendStatus(400)
  }
  res.set('Content-Type', 'text/plain; charset=utf-8')
  res.set('X-Content-Type-Options', 'nosniff')
  return res.send(value)
}

/**
 * Verifies, answers at once and only then schedules polls. Dropbox retries
 * slow answers, so no sync work runs before the response.
 */
export function handle(req, res) {
  const secret = Settings.dropboxSync?.clientSecret
  if (!verifySignature(req.body, req.get('X-Dropbox-Signature'), secret)) {
    return res.sendStatus(403)
  }
  let payload
  try {
    payload = JSON.parse(req.body.toString('utf8'))
  } catch {
    return res.sendStatus(400)
  }
  const accounts = Array.isArray(payload?.list_folder?.accounts)
    ? payload.list_folder.accounts
    : []
  res.sendStatus(200)
  for (const accountId of accounts) {
    if (typeof accountId === 'string' && accountId.length <= MAX_ACCOUNT_ID_LENGTH) {
      dropboxPollScheduler.schedule(accountId)
    }
  }
}
