import crypto from 'node:crypto'
import AccessTokenEncryptor from '@overleaf/access-token-encryptor'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import { base64url, getBaseUrl, mcpAudience } from './OAuth2Utils.mjs'
import { getCollectionInternal } from '../../../../../app/src/infrastructure/mongodb.mjs'

const KEY_COLLECTION = 'mcpOAuthSigningKeys'
const KEY_ID = 'primary'

/*
 * Key set
 *
 * A single RS256 keypair signs and verifies tokens. It is made on first use and
 * kept in MongoDB, so every process has the same one. It is encrypted with
 * @overleaf/access-token-encryptor, and the secret comes from
 * MCP_TOKEN_ENCRYPTION_SECRET.
 */

// Promise of the primary key, loaded once per process.
let cachedPrimary = null

/**
 * RFC 7638 thumbprint of the RSA public key, used as the default `kid`.
 * A replaced key therefore always gets a new kid, so validators that cache
 * JWKS by kid refetch instead of checking new signatures against a stale key.
 */
function thumbprintKid(publicKey) {
  const { e, n } = publicKey.export({ format: 'jwk' })
  const canonical = JSON.stringify({ e, kty: 'RSA', n })
  return base64url(crypto.createHash('sha256').update(canonical).digest())
}

function encryptor() {
  if (!Settings.mcpEncryptorOptions) {
    throw new Error('MCP token encryption secret is not configured')
  }
  return new AccessTokenEncryptor(Settings.mcpEncryptorOptions)
}

/** The stored private key, or null when the secret does not open it */
async function decryptKey(encryptedKey) {
  try {
    const { privateKey } = await encryptor().promises.decryptToJson(encryptedKey)
    return crypto.createPrivateKey(privateKey)
  } catch {
    return null
  }
}

/**
 * Load the signing key from MongoDB, or store a new one. A key that the secret
 * does not open is replaced: only the short-lived access tokens depend on it,
 * clients get new ones with their refresh token.
 */
async function loadPrimaryKey() {
  const { encryptJson } = encryptor().promises
  const collection = await getCollectionInternal(KEY_COLLECTION)
  const stored = await collection.findOne({ _id: KEY_ID })
  let privateKey = stored && (await decryptKey(stored.encryptedKey))
  if (!privateKey) {
    if (stored) {
      logger.warn(
        {},
        'the MCP token encryption secret changed, replacing the OAuth2 signing key'
      )
    }
    const keypair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
    const encryptedKey = await encryptJson({
      privateKey: keypair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    })
    // Several processes may get here at once: the unique _id, or the value being
    // replaced, lets one of them write, and all then read that key back.
    try {
      if (stored) {
        await collection.updateOne(
          { _id: KEY_ID, encryptedKey: stored.encryptedKey },
          { $set: { encryptedKey } }
        )
      } else {
        await collection.insertOne({ _id: KEY_ID, encryptedKey })
      }
    } catch (err) {
      if (err.code !== 11000) throw err
    }
    const winner = await collection.findOne({ _id: KEY_ID })
    privateKey = await decryptKey(winner.encryptedKey)
    if (!privateKey) {
      throw new Error(
        'the stored OAuth2 signing key cannot be decrypted; every process needs the same MCP_TOKEN_ENCRYPTION_SECRET'
      )
    }
  }
  const publicKey = crypto.createPublicKey(privateKey)
  return { privateKey, publicKey, kid: thumbprintKid(publicKey) }
}

function getPrimary() {
  if (!cachedPrimary) {
    // a failure is not kept, the next request tries again
    cachedPrimary = loadPrimaryKey().catch(err => {
      cachedPrimary = null
      throw err
    })
  }
  return cachedPrimary
}

const OAuth2KeyManager = {
  _clearCache() {
    cachedPrimary = null
  },

  async getJwks() {
    return {
      keys: [await getPrimary()].map(({ kid, publicKey }) => {
        const jwk = publicKey.export({ format: 'jwk' })
        return {
          kty: jwk.kty || 'RSA',
          use: 'sig',
          alg: 'RS256',
          kid,
          n: jwk.n,
          e: jwk.e,
        }
      }),
    }
  },

  async signJwt(payload) {
    const { privateKey, kid } = await getPrimary()
    const header = {
      alg: 'RS256',
      typ: 'JWT',
      kid,
    }
    const encodedHeader = base64url(JSON.stringify(header))
    const encodedPayload = base64url(JSON.stringify(payload))
    const signingInput = `${encodedHeader}.${encodedPayload}`

    const sign = crypto.createSign('SHA256')
    sign.update(signingInput)
    sign.end()
    const signature = base64url(sign.sign(privateKey))

    return `${signingInput}.${signature}`
  },

  /**
   * Verifies signature, exp and nbf. When `req` is given, also enforces
   * that `iss`/`aud` match this instance's canonical MCP resource. That closes
   * the audience-confusion gap left by the token endpoint's caller-supplied
   * `resource` (RFC 8707): a token minted for a different resource must not be
   * accepted here just because it carries the `mcp` scope and a valid
   * signature.
   */
  async verifyJwt(jwtString, req, { ignoreExpiration = false } = {}) {
    if (typeof jwtString !== 'string') {
      throw new Error('JWT must be a string')
    }
    const parts = jwtString.split('.')
    if (parts.length !== 3) {
      throw new Error('Malformed JWT')
    }
    const [encodedHeader, encodedPayload, encodedSignature] = parts
    const signingInput = `${encodedHeader}.${encodedPayload}`
    const signature = base64urlDecode(encodedSignature)

    // Only RS256 is ever issued. Refusing other algorithms up front means the
    // header can never select a verification mode.
    const header = JSON.parse(base64urlDecode(encodedHeader).toString('utf8'))
    if (header.alg !== 'RS256') {
      throw new Error('Unsupported JWT alg')
    }

    const publicKey = await findVerificationKey(header.kid)
    const verify = crypto.createVerify('SHA256')
    verify.update(signingInput)
    verify.end()

    const isValid = verify.verify(publicKey, signature)
    if (!isValid) {
      throw new Error('Invalid JWT signature')
    }

    const payload = JSON.parse(base64urlDecode(encodedPayload).toString('utf8'))
    const now = Math.floor(Date.now() / 1000)
    // Every access token expires. A token without a numeric exp was not minted
    // under the current policy, so it is refused.
    if (typeof payload.exp !== 'number') {
      throw new Error('JWT exp claim is missing or not a number')
    }
    if (!ignoreExpiration && payload.exp < now) {
      throw new Error('JWT has expired')
    }
    if (payload.nbf && payload.nbf > now) {
      throw new Error('JWT is not yet active')
    }

    if (req) {
      const expectedIssuer = getBaseUrl(req)
      const expectedAudience = mcpAudience(expectedIssuer)
      if (payload.iss !== expectedIssuer) {
        throw new Error('Invalid JWT issuer')
      }
      const audiences = Array.isArray(payload.aud)
        ? payload.aud
        : [payload.aud]
      if (!audiences.includes(expectedAudience)) {
        throw new Error('Invalid JWT audience')
      }
    }

    return payload
  },
}

function base64urlDecode(str) {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/')
  while (base64.length % 4) {
    base64 += '='
  }
  return Buffer.from(base64, 'base64')
}

// Tokens name their signing key by kid. A token with no kid is checked against
// the primary signing key.
async function findVerificationKey(kid) {
  const key = await getPrimary()
  if (kid && kid !== key.kid) {
    throw new Error('Unknown JWT kid')
  }
  return key.publicKey
}

export default OAuth2KeyManager
