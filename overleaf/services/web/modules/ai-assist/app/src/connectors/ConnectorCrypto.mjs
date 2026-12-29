import crypto from 'node:crypto'
import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import '../ModuleSettings.mjs'

// Saved AI secrets (provider and web search keys, connector credentials) are
// encrypted with @overleaf/access-token-encryptor under the module's own
// secret, AI_ASSIST_TOKEN_ENCRYPTION_SECRET, which is kept in the data volume.
//
// That format neither detects changes nor knows which record a value belongs
// to, so the encrypted JSON is { json, mac }: `mac` is an HMAC over the value
// and the document field it was written for. A ciphertext that was changed, or
// copied into another record, does not open.

const LEGACY_VERSION = 'v2'

export class ConnectorSecretUnavailableError extends Error {
  constructor() {
    super(
      'A saved key or sign-in can no longer be decrypted because the encryption secret changed. Enter the key or sign in again.'
    )
    this.name = 'ConnectorSecretUnavailableError'
    this.code = 'SECRET_UNAVAILABLE'
  }
}

/** The message of `err` for the admin page, in the admin's language. */
export function adminErrorMessage(req, err) {
  return err?.code === 'SECRET_UNAVAILABLE' && req.i18n
    ? req.i18n.translate('ai_assist_saved_secret_unreadable')
    : err?.message
}

function encryptorOptions() {
  const options = Settings.aiAssistEncryptorOptions
  if (!options) {
    const err = new Error(
      'AI_ASSIST_TOKEN_ENCRYPTION_SECRET is not set, so AI keys and sign-ins cannot be saved or read.'
    )
    err.code = 'SECRET_NOT_CONFIGURED'
    throw err
  }
  return options
}

function deriveMacKey(password) {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      password,
      'overleaf-ai-assist-seal-v3',
      'connector-hmac-key',
      32
    )
  )
}

function macMatches(mac, expected) {
  if (typeof mac !== 'string') return false
  const a = Buffer.from(mac)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function macPayload(json, context) {
  return JSON.stringify(['ai-assist', String(context || ''), json])
}

function macFor(password, json, context) {
  return crypto
    .createHmac('sha256', deriveMacKey(password))
    .update(macPayload(json, context))
    .digest('base64')
}

function legacyMacFor(password, json, context) {
  return crypto
    .createHmac('sha256', password)
    .update(macPayload(json, context))
    .digest('base64')
}

/** Seals `value` (any JSON) for the document field named by `context`. */
export async function seal(value, context) {
  if (value === undefined || value === null) return null
  const options = encryptorOptions()
  const json = JSON.stringify(value)
  const password = options.cipherPasswords[options.cipherLabel]
  return await new AccessTokenEncryptor(options).promises.encryptJson({
    json,
    mac: macFor(password, json, context),
  })
}

/**
 * Opens what `seal` wrote for the same `context`. Null for an empty field;
 * throws ConnectorSecretUnavailableError when the value cannot be opened.
 */
export async function open(sealed, context) {
  if (!sealed || typeof sealed !== 'string') return null
  if (isLegacy(sealed)) return openLegacy(sealed, context)
  const options = encryptorOptions()
  const encryptor = new AccessTokenEncryptor(options)
  try {
    const { json, mac } = await encryptor.promises.decryptToJson(sealed)
    const [label] = sealed.split(':', 1)
    const password = options.cipherPasswords[label]
    if (
      macMatches(mac, macFor(password, json, context)) ||
      macMatches(mac, legacyMacFor(password, json, context))
    ) {
      return JSON.parse(json)
    }
  } catch {}
  throw new ConnectorSecretUnavailableError()
}

// Before the switch to @overleaf/access-token-encryptor, values were
// `v2:<keyId>:<ivHex>:<authTagHex>:<dataHex>`: AES-256-GCM under a key derived
// from the session secret, with the context as additional data. They are only
// read, then rewritten in the current format on use (upgradeStored).
function isLegacy(sealed) {
  return sealed.startsWith(`${LEGACY_VERSION}:`)
}

function openLegacy(sealed, context) {
  const [, , iv, tag, data] = sealed
    .split(':')
    .map(part => Buffer.from(part, 'hex'))
  const { sessionSecret, sessionSecretUpcoming, sessionSecretFallback } =
    Settings.security || {}
  for (const secret of [
    sessionSecret,
    sessionSecretUpcoming,
    sessionSecretFallback,
  ].filter(Boolean)) {
    try {
      const key = crypto.hkdfSync(
        'sha256',
        String(secret),
        'overleaf-ai-connectors-salt',
        'connectors-encryption-key',
        32
      )
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        Buffer.from(key),
        iv,
        { authTagLength: 16 }
      )
      decipher.setAAD(Buffer.from(String(context || ''), 'utf8'))
      decipher.setAuthTag(tag)
      return JSON.parse(
        Buffer.concat([decipher.update(data), decipher.final()]).toString()
      )
    } catch {}
  }
  throw new ConnectorSecretUnavailableError()
}

/**
 * Rewrites a legacy value that was just opened, at `path` of the document
 * `filter` finds. Best effort: it only replaces the value that was read, so
 * a secret saved meanwhile is never overwritten. True when it was rewritten.
 */
export async function upgradeStored(model, filter, path, sealed, context) {
  if (typeof sealed !== 'string' || !isLegacy(sealed)) return false
  try {
    const current = await seal(await open(sealed, context), context)
    await model
      .updateOne({ ...filter, [path]: sealed }, { $set: { [path]: current } })
      .exec()
    return true
  } catch (err) {
    logger.warn({ err, context }, 'failed to re-encrypt a saved AI secret')
    return false
  }
}
