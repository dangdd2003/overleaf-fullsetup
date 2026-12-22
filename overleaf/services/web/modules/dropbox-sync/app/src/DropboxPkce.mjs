import crypto from 'node:crypto'

function base64Url(buffer) {
  return buffer
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/**
 * PKCE (RFC 7636) pair with the S256 method. The verifier is 43 characters
 * from 32 random bytes, inside the 43-128 range the spec allows.
 */
export function createPkcePair() {
  const verifier = base64Url(crypto.randomBytes(32))
  const challenge = challengeForVerifier(verifier)
  return { verifier, challenge, method: 'S256' }
}

export function challengeForVerifier(verifier) {
  return base64Url(crypto.createHash('sha256').update(verifier).digest())
}
