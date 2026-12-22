import crypto from 'node:crypto'
import fs from 'node:fs/promises'

// Dropbox content_hash: SHA-256 of every 4 MiB block, then SHA-256 of the
// concatenated block digests. An empty file has zero blocks, so its hash is the
// SHA-256 of the empty string.
export const CONTENT_HASH_BLOCK_SIZE = 4 * 1024 * 1024

export class ContentHasher {
  constructor() {
    this._block = Buffer.alloc(CONTENT_HASH_BLOCK_SIZE)
    this._filled = 0
    this._blockDigests = []
  }

  update(chunk) {
    let offset = 0
    while (offset < chunk.length) {
      const take = Math.min(
        chunk.length - offset,
        CONTENT_HASH_BLOCK_SIZE - this._filled
      )
      chunk.copy(this._block, this._filled, offset, offset + take)
      this._filled += take
      offset += take
      if (this._filled === CONTENT_HASH_BLOCK_SIZE) this._flushBlock()
    }
  }

  _flushBlock() {
    this._blockDigests.push(
      crypto
        .createHash('sha256')
        .update(this._block.subarray(0, this._filled))
        .digest()
    )
    this._filled = 0
  }

  digest() {
    if (this._filled > 0) this._flushBlock()
    return crypto
      .createHash('sha256')
      .update(Buffer.concat(this._blockDigests))
      .digest('hex')
  }
}

export function contentHashOfBuffer(buffer) {
  const hasher = new ContentHasher()
  hasher.update(buffer)
  return hasher.digest()
}

/**
 * Hashes a local file by streaming it in 4 MiB reads, so memory stays bounded.
 *
 * @param {string} filePath
 * @returns {Promise<string>} lowercase hex content hash
 */
export async function contentHashOfFile(filePath) {
  const handle = await fs.open(filePath, 'r')
  try {
    const hasher = new ContentHasher()
    const buffer = Buffer.alloc(CONTENT_HASH_BLOCK_SIZE)
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      hasher.update(buffer.subarray(0, bytesRead))
    }
    return hasher.digest()
  } finally {
    await handle.close()
  }
}
