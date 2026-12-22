import { describe, it, expect } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ContentHasher,
  CONTENT_HASH_BLOCK_SIZE,
  contentHashOfBuffer,
  contentHashOfFile,
} from '../../../app/src/DropboxContentHash.mjs'

const BLOCK = CONTENT_HASH_BLOCK_SIZE

// Independent reference: explicit block slicing and a single concat hash
function referenceHash(buffer) {
  const digests = []
  for (let offset = 0; offset < buffer.length; offset += BLOCK) {
    digests.push(
      crypto
        .createHash('sha256')
        .update(buffer.subarray(offset, Math.min(offset + BLOCK, buffer.length)))
        .digest()
    )
  }
  return crypto
    .createHash('sha256')
    .update(Buffer.concat(digests))
    .digest('hex')
}

describe('DropboxContentHash', function () {
  it('hashes an empty file as the SHA-256 of the empty string', function () {
    expect(contentHashOfBuffer(Buffer.alloc(0))).to.equal(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
  })

  it('hashes a small file as SHA-256 of the SHA-256 of its single block', function () {
    const data = Buffer.from('hello world')
    const blockDigest = crypto.createHash('sha256').update(data).digest()
    const expected = crypto
      .createHash('sha256')
      .update(blockDigest)
      .digest('hex')
    expect(contentHashOfBuffer(data)).to.equal(expected)
  })

  it('matches the reference across block boundaries', function () {
    const data = crypto.randomBytes(2 * BLOCK + 17)
    expect(contentHashOfBuffer(data)).to.equal(referenceHash(data))
  })

  it('does not depend on how the input is chunked', function () {
    const data = crypto.randomBytes(BLOCK + 1000)
    const hasher = new ContentHasher()
    for (let offset = 0; offset < data.length; offset += 65_537) {
      hasher.update(data.subarray(offset, offset + 65_537))
    }
    expect(hasher.digest()).to.equal(referenceHash(data))
  })

  it('streams a file from disk to the same hash', async function () {
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'dbx-hash-'))
    try {
      const file = path.join(dir, 'big.bin')
      const data = crypto.randomBytes(BLOCK + 12345)
      fs.writeFileSync(file, data)
      expect(await contentHashOfFile(file)).to.equal(referenceHash(data))
      const empty = path.join(dir, 'empty.bin')
      fs.writeFileSync(empty, '')
      expect(await contentHashOfFile(empty)).to.equal(
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
