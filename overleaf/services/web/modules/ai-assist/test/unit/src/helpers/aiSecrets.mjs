import crypto from 'node:crypto'

/** Settings.aiAssistEncryptorOptions for `secret`, as ModuleSettings builds it. */
export function encryptorOptions(secret) {
  return { cipherLabel: '2026.12-v3', cipherPasswords: { '2026.12-v3': secret } }
}

/** A value as it was sealed before AI Assist had its own secret. */
export function legacySeal(value, context, sessionSecret) {
  const key = Buffer.from(
    crypto.hkdfSync(
      'sha256',
      sessionSecret,
      'overleaf-ai-connectors-salt',
      'connectors-encryption-key',
      32
    )
  )
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(context, 'utf8'))
  const data = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
  ])
  const keyId = crypto
    .createHmac('sha256', key)
    .update('ai-assist-key-id')
    .digest('hex')
    .slice(0, 8)
  return ['v2', keyId, iv.toString('hex'), cipher.getAuthTag().toString('hex'), data.toString('hex')].join(':')
}
