import crypto from 'node:crypto'
import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import { ProviderError } from './ProviderError.mjs'

// Upstream keeps reference manager accounts in user.refProviders and treats
// any value as "linked". Here that is { accountId, secret }, secret being the
// encrypted tokens.

function encryptor() {
  if (!Settings.referencesEncryptorOptions) {
    throw new Error('no secret to encrypt reference manager tokens')
  }
  return new AccessTokenEncryptor(Settings.referencesEncryptorOptions)
}

export async function encryptJson(value) {
  return await encryptor().promises.encryptJson(value)
}

// Tokens stored before the switch to @overleaf/access-token-encryptor are
// `<ivHex>:<authTagHex>:<dataHex>` (AES-256-GCM, key = sha256('references:' +
// secret)). They are only read, then rewritten in the current format on use.
function isLegacy(text) {
  return String(text).split(':').length === 3
}

function decryptLegacyJson(text) {
  const [iv, tag, data] = String(text)
    .split(':')
    .map(part => Buffer.from(part, 'hex'))
  // Accounts linked before the module had its own secret used the session secret
  const secrets = [
    Settings.references?.tokenEncryptionSecret,
    Settings.security?.sessionSecret,
    Settings.security?.sessionSecretUpcoming,
    Settings.security?.sessionSecretFallback,
  ].filter(Boolean)
  for (const secret of new Set(secrets)) {
    try {
      const key = crypto
        .createHash('sha256')
        .update(`references:${secret}`)
        .digest()
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
        authTagLength: 16,
      })
      decipher.setAuthTag(tag)
      return JSON.parse(
        Buffer.concat([decipher.update(data), decipher.final()]).toString()
      )
    } catch {
      continue
    }
  }
  throw new ProviderError('relink', 'stored tokens cannot be decrypted')
}

export async function decryptJson(text) {
  if (isLegacy(text)) return decryptLegacyJson(text)
  const { promises } = encryptor()
  try {
    return await promises.decryptToJson(String(text))
  } catch {
    throw new ProviderError('relink', 'stored tokens cannot be decrypted')
  }
}

// Best effort: only replaces the value that was read, so tokens a concurrent
// refresh or relink just stored are never overwritten.
async function upgradeLegacySecret(userId, provider, stored, tokens) {
  try {
    await db.users.updateOne(
      {
        _id: new ObjectId(String(userId)),
        [`refProviders.${provider}.secret`]: stored,
      },
      {
        $set: { [`refProviders.${provider}.secret`]: await encryptJson(tokens) },
      }
    )
  } catch (err) {
    logger.warn(
      { err, userId, provider },
      'failed to re-encrypt legacy reference manager tokens'
    )
  }
}

export async function saveCredentials(userId, provider, { accountId, tokens }) {
  await db.users.updateOne(
    { _id: new ObjectId(String(userId)) },
    {
      $set: {
        [`refProviders.${provider}`]: {
          accountId: String(accountId),
          secret: await encryptJson(tokens),
        },
      },
    }
  )
}

/** Replaces the tokens, unless the account was unlinked or changed meanwhile. */
export async function replaceTokens(userId, provider, accountId, tokens) {
  await db.users.updateOne(
    {
      _id: new ObjectId(String(userId)),
      [`refProviders.${provider}.accountId`]: accountId,
    },
    { $set: { [`refProviders.${provider}.secret`]: await encryptJson(tokens) } }
  )
}

/** @returns {Promise<{accountId: string, tokens: any} | null>} */
export async function getCredentials(userId, provider) {
  const user = await db.users.findOne(
    { _id: new ObjectId(String(userId)) },
    { projection: { [`refProviders.${provider}`]: 1 } }
  )
  const stored = user?.refProviders?.[provider]
  if (!stored) return null
  if (!stored.secret) throw new ProviderError('relink', 'no stored tokens')
  const tokens = await decryptJson(stored.secret)
  if (isLegacy(stored.secret)) {
    await upgradeLegacySecret(userId, provider, stored.secret, tokens)
  }
  return { accountId: stored.accountId, tokens }
}

export async function requireCredentials(userId, provider) {
  const credentials = await getCredentials(userId, provider)
  if (!credentials) {
    throw new ProviderError('relink', 'account is not linked', {
      reason: 'not_linked',
    })
  }
  return credentials
}

export async function deleteCredentials(userId, provider) {
  await db.users.updateOne(
    { _id: new ObjectId(String(userId)) },
    { $unset: { [`refProviders.${provider}`]: '' } }
  )
}
