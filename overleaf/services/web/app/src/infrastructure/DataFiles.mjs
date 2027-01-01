// @ts-check
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import ObjectPersistor from '@overleaf/object-persistor'

// Files that a feature of web keeps in an S3 bucket of its own. Without a bucket
// the feature uses its local folder, and openDataFiles returns null.

/** @typedef {{ bucket: string, s3: object }} Store */

const { NotFoundError } = ObjectPersistor.Errors

/**
 * @template T
 * @param {Promise<T>} promise
 * @return {Promise<T | null>}
 */
async function nullIfMissing(promise) {
  try {
    return await promise
  } catch (err) {
    if (err instanceof NotFoundError) return null
    throw err
  }
}

/**
 * The files of one feature. Names use '/'.
 *
 * S3 replaces a file in one step, and a read or a list right after a write
 * sees it. There is no lock: callers that read, change and write back need one.
 */
export class DataFiles {
  /** @param {Store} store */
  constructor({ bucket, s3 }) {
    this.bucket = bucket
    /** @type {any} */
    this.persistor = ObjectPersistor({ backend: 's3', s3 })
  }

  /**
   * @param {string} name
   * @return {Promise<Buffer | null>} null when there is no such file
   */
  async read(name) {
    const stream = await this.readStream(name)
    return stream && (await buffer(stream))
  }

  /**
   * @param {string} name
   * @param {{ start?: number, end?: number }} [range] - both inclusive
   * @return {Promise<Readable | null>}
   */
  async readStream(name, range) {
    return await nullIfMissing(
      this.persistor.getObjectStream(this.bucket, name, range)
    )
  }

  /**
   * @param {string} name
   * @param {string | Buffer} content
   */
  async write(name, content) {
    const body = Buffer.from(content)
    await this.persistor.sendStream(
      this.bucket,
      name,
      Readable.from([body], { objectMode: false }),
      { contentLength: body.length }
    )
  }

  /**
   * @param {string} name
   * @param {string} path - local file to upload
   */
  async writeFile(name, path) {
    await this.persistor.sendFile(this.bucket, name, path)
  }

  /**
   * @param {string} name
   * @return {Promise<number | null>} bytes, null when there is no such file
   */
  async size(name) {
    return await nullIfMissing(this.persistor.getObjectSize(this.bucket, name))
  }

  /**
   * All files below a prefix, at any depth. End it with '/' for a folder.
   *
   * @param {string} prefix
   * @return {Promise<Array<{ name: string, size: number, mtimeMs: number }>>}
   */
  async list(prefix) {
    const stats = await this.persistor.listDirectoryStats(this.bucket, prefix)
    return stats.map((/** @type {any} */ { key, size, lastModified }) => ({
      name: key,
      size,
      mtimeMs: lastModified.getTime(),
    }))
  }

  /**
   * @param {string} from
   * @param {string} to
   */
  async copy(from, to) {
    await this.persistor.copyObject(this.bucket, from, to)
  }

  /** @param {string} name - removing a missing file is not an error */
  async remove(name) {
    await this.persistor.deleteObject(this.bucket, name)
  }

  /** @param {string} prefix - end it with '/' to remove a folder */
  async removeAll(prefix) {
    if (!prefix) throw new Error('refusing to remove all files of a feature')
    await this.persistor.deleteDirectory(this.bucket, prefix)
  }
}

/** @type {Map<Store, DataFiles>} - one S3 client for each */
const opened = new Map()

/**
 * @param {Store | undefined} store
 * @return {DataFiles | null} null when files stay in local folders
 */
export function openDataFiles(store) {
  if (!store) return null
  const files = opened.get(store) ?? new DataFiles(store)
  opened.set(store, files)
  return files
}
