import fs from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  CONTENT_HASH_BLOCK_SIZE,
  contentHashOfBuffer,
  contentHashOfFile,
} from './DropboxContentHash.mjs'

// Source: files.stone in dropbox/dropbox-api-spec. A single upload request is at
// most 150 MiB; larger files use upload sessions. Sequential sessions (our
// default) have no alignment rule. Only concurrent sessions need 4 MiB multiples,
// and 8 MiB chunks satisfy that anyway.
export const SINGLE_UPLOAD_LIMIT = 150 * 1024 * 1024
export const UPLOAD_CHUNK_SIZE = 2 * CONTENT_HASH_BLOCK_SIZE // 8 MiB
const MAX_UPLOAD_RESUMES = 3

const MAX_RATE_LIMIT_RETRIES = 4
const MAX_RATE_LIMIT_WAIT_MS = 60_000
const DEFAULT_RETRY_AFTER_SECONDS = 1
const MAX_SERVER_ERROR_RETRIES = 2
const RPC_TIMEOUT_MS = 30_000
const CONTENT_TIMEOUT_MS = 10 * 60_000

export class DropboxApiError extends Error {
  /**
   * @param {string} message
   * @param {{ status: number, tags: string[], summary?: string, correctOffset?: number, retryAfterSeconds?: number|null }} details
   */
  constructor(message, { status, tags = [], summary = '', correctOffset, retryAfterSeconds = null }) {
    super(message)
    this.name = 'DropboxApiError'
    this.code = 'dropbox_api_error'
    this.status = status
    this.tags = tags
    this.tag = tags[0] || ''
    this.summary = summary
    this.correctOffset = correctOffset
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export class DropboxReconnectRequiredError extends Error {
  constructor(message = 'Dropbox must be reconnected') {
    super(message)
    this.name = 'DropboxReconnectRequiredError'
    this.code = 'reconnect_required'
    this.status = 401
  }
}

// 403 with missing_scope: the grant lacks a scope the route needs. Reconnecting
// asks for the scopes again, so this is reported separately from a revoked grant.
export class DropboxMissingScopeError extends Error {
  constructor(requiredScope) {
    super(`Dropbox token lacks scope ${requiredScope}`)
    this.name = 'DropboxMissingScopeError'
    this.code = 'missing_scope'
    this.status = 403
    this.requiredScope = requiredScope
  }
}

// 403 without missing_scope: plan or team limits, or access restrictions. The
// grant is still valid, so do not ask the user to reconnect.
export class DropboxForbiddenError extends Error {
  constructor(summary) {
    super('Dropbox refused the request')
    this.name = 'DropboxForbiddenError'
    this.code = 'provider_forbidden'
    this.status = 403
    this.summary = summary
  }
}

export class DropboxRateLimitedError extends Error {
  constructor(retryAt) {
    super('Dropbox rate limit reached')
    this.name = 'DropboxRateLimitedError'
    this.code = 'rate_limited'
    this.status = 429
    this.retryAt = retryAt
  }
}

// list_folder/continue returned the `reset` tag: the cursor is invalid and the
// caller must take a fresh cursor with list_folder.
export class DropboxCursorResetError extends Error {
  constructor() {
    super('Dropbox cursor was reset')
    this.name = 'DropboxCursorResetError'
    this.code = 'cursor_reset'
    this.status = 409
  }
}

// Path already taken, or changed since `rev` (upload mode update, strict_conflict).
export class DropboxUploadConflictError extends Error {
  constructor(path) {
    super(`Dropbox upload conflict at ${path}`)
    this.name = 'DropboxUploadConflictError'
    this.code = 'upload_conflict'
    this.status = 409
    this.path = path
  }
}

// Bytes did not match the hash. Dropbox reports a corrupt transfer, so a retry
// of the same bytes is the right response.
export class DropboxContentHashMismatchError extends Error {
  constructor(path, { source = 'returned' } = {}) {
    super(`Dropbox content hash mismatch at ${path} (${source})`)
    this.name = 'DropboxContentHashMismatchError'
    this.code = 'content_hash_mismatch'
    this.status = 502
    this.path = path
    this.retryable = true
  }
}

// The upload session expired (7 days) or was never found. Start a new upload.
export class DropboxUploadSessionLostError extends Error {
  constructor() {
    super('Dropbox upload session is gone')
    this.name = 'DropboxUploadSessionLostError'
    this.code = 'upload_session_lost'
    this.status = 409
  }
}

/**
 * Dropbox-API-Arg must be a single ASCII header value. Dropbox asks for every
 * character from U+007F up to be written as a \uXXXX escape in the JSON.
 */
export function dropboxApiArg(arg) {
  return JSON.stringify(arg).replace(
    /[\u007f-\uffff]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')
  )
}

/**
 * Retry-After is delta-seconds (0 is valid) or an HTTP date. Returns null when
 * missing or unreadable.
 */
export function parseRetryAfter(value, nowMs = Date.now()) {
  if (value === null || value === undefined || value === '') return null
  const text = String(value).trim()
  if (/^\d+$/.test(text)) return Number(text)
  const dateMs = Date.parse(text)
  if (Number.isNaN(dateMs)) return null
  return Math.max(0, Math.ceil((dateMs - nowMs) / 1000))
}

/**
 * Walks the structured `error` union by its `.tag` values, following nested
 * unions and struct wrappers such as UploadWriteFailed.reason. Returns the tag
 * path (e.g. ['path', 'conflict', 'file']) and the innermost union node.
 */
export function walkErrorTags(errorNode) {
  const tags = []
  let leaf = null
  let cur = errorNode
  for (;;) {
    if (!cur || typeof cur !== 'object') break
    if (typeof cur['.tag'] !== 'string') {
      if (cur.reason && typeof cur.reason === 'object') {
        cur = cur.reason
        continue
      }
      break
    }
    tags.push(cur['.tag'])
    leaf = cur
    cur = cur[cur['.tag']]
  }
  return { tags, leaf }
}

function parseErrorBody(text) {
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return { summary: String(text).slice(0, 300), tags: [] }
  }
  const summary = typeof json.error_summary === 'string' ? json.error_summary : ''
  const { tags, leaf } = walkErrorTags(json.error)
  let correctOffset
  if (leaf && tags.at(-1) === 'incorrect_offset') {
    const value = Number(leaf.incorrect_offset?.correct_offset)
    if (Number.isFinite(value)) correctOffset = value
  }
  // RateLimitError has no union tag; its retry_after is in seconds
  const retryAfterSeconds =
    json.error && typeof json.error.retry_after === 'number' ? json.error.retry_after : null
  return { summary, tags, correctOffset, retryAfterSeconds }
}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export default class DropboxClient {
  /**
   * @param {object} options
   * @param {() => Promise<string>} options.getAccessToken returns a usable token
   * @param {() => Promise<string>} options.refreshAccessToken refreshes and returns a new token
   * @param {string} options.apiBase
   * @param {string} options.contentBase
   */
  constructor({
    getAccessToken,
    refreshAccessToken,
    apiBase,
    contentBase,
    fetch = globalThis.fetch,
    sleep = defaultSleep,
    now = Date.now,
  }) {
    this.getAccessToken = getAccessToken
    this.refreshAccessToken = refreshAccessToken
    this.apiBase = apiBase
    this.contentBase = contentBase
    this.fetch = fetch
    this.sleep = sleep
    this.now = now
  }

  async _send(build, { timeoutMs = RPC_TIMEOUT_MS } = {}) {
    let refreshed = false
    let rateRetries = 0
    let serverRetries = 0
    let forceRefresh = false
    for (;;) {
      const token = forceRefresh
        ? await this.refreshAccessToken()
        : await this.getAccessToken()
      forceRefresh = false
      const { url, headers = {}, body } = build()
      const init = {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, ...headers },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      }
      if (body && typeof body.getReader === 'function') init.duplex = 'half'

      let res
      try {
        res = await this.fetch(url, init)
      } catch (err) {
        if (serverRetries < MAX_SERVER_ERROR_RETRIES) {
          serverRetries++
          await this.sleep(500 * 2 ** serverRetries)
          continue
        }
        throw err
      }
      if (res.ok) return res

      const text = await res.text()
      const { summary, tags, correctOffset, retryAfterSeconds } = parseErrorBody(text)
      const tag = tags[0]

      if (res.status === 401) {
        if (!refreshed && tag === 'expired_access_token') {
          refreshed = true
          forceRefresh = true
          continue
        }
        // invalid_access_token: revoked by the user or Dropbox, reconnect.
        // Anything else on 401 is treated the same way.
        throw new DropboxReconnectRequiredError()
      }

      if (res.status === 403) {
        if (tag === 'missing_scope') {
          throw new DropboxMissingScopeError(this._requiredScope(text))
        }
        throw new DropboxForbiddenError(summary)
      }

      // 429 for rate limits; too_many_write_operations is retried the same way
      if (res.status === 429 || tags.includes('too_many_write_operations')) {
        const header = parseRetryAfter(res.headers.get('retry-after'), this.now())
        const seconds = header ?? retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS
        const waitMs = seconds * 1000
        if (rateRetries >= MAX_RATE_LIMIT_RETRIES || waitMs > MAX_RATE_LIMIT_WAIT_MS) {
          throw new DropboxRateLimitedError(new Date(this.now() + waitMs).toISOString())
        }
        rateRetries++
        // Retry-After: 0 retries at once, still inside the retry bound
        await this.sleep(waitMs)
        continue
      }

      if (res.status >= 500 && serverRetries < MAX_SERVER_ERROR_RETRIES) {
        serverRetries++
        await this.sleep(500 * 2 ** serverRetries)
        continue
      }

      throw new DropboxApiError(`Dropbox request failed with status ${res.status}`, {
        status: res.status,
        tags,
        summary,
        correctOffset,
        retryAfterSeconds,
      })
    }
  }

  _requiredScope(text) {
    try {
      return JSON.parse(text).error?.required_scope || ''
    } catch {
      return ''
    }
  }

  async rpc(endpoint, args, options) {
    const res = await this._send(
      () => ({
        url: `${this.apiBase}/2/${endpoint}`,
        headers: args === undefined ? {} : { 'Content-Type': 'application/json' },
        body: args === undefined ? undefined : JSON.stringify(args),
      }),
      options
    )
    return res.json()
  }

  getCurrentAccount() {
    return this.rpc('users/get_current_account')
  }

  getMetadata(path) {
    return this.rpc('files/get_metadata', { path, include_deleted: false })
  }

  listFolder(path, { recursive = true, limit = 2000 } = {}) {
    return this.rpc('files/list_folder', {
      path,
      recursive,
      include_deleted: false,
      limit,
    })
  }

  async listFolderContinue(cursor) {
    try {
      return await this.rpc('files/list_folder/continue', { cursor })
    } catch (err) {
      if (err instanceof DropboxApiError && err.tag === 'reset') {
        throw new DropboxCursorResetError()
      }
      throw err
    }
  }

  /** Walks every page of a recursive listing. A reset while paging is surfaced as-is. */
  async listFolderAll(path) {
    let page = await this.listFolder(path)
    const entries = [...page.entries]
    while (page.has_more) {
      page = await this.listFolderContinue(page.cursor)
      entries.push(...page.entries)
    }
    return { entries, cursor: page.cursor }
  }

  getLatestCursor(path) {
    return this.rpc('files/list_folder/get_latest_cursor', {
      path,
      recursive: true,
      include_deleted: false,
    })
  }

  /**
   * Streams a file to destPath and checks the hash against the returned metadata.
   * Download by path, "rev:<rev>" or "id:<id>". The rev argument is deprecated,
   * so the rev is passed inside the path.
   *
   * @param {{ path?: string, rev?: string, id?: string }} target
   */
  async downloadToFile(target, destPath) {
    const ref = target.rev ? `rev:${target.rev}` : target.id || target.path
    const res = await this._send(
      () => ({
        url: `${this.contentBase}/2/files/download`,
        headers: { 'Dropbox-API-Arg': dropboxApiArg({ path: ref }) },
      }),
      { timeoutMs: CONTENT_TIMEOUT_MS }
    )
    if (res.body) {
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(destPath))
    } else {
      await fs.promises.writeFile(destPath, Buffer.alloc(0))
    }
    const metadata = JSON.parse(res.headers.get('dropbox-api-result') || '{}')
    const contentHash = await contentHashOfFile(destPath)
    if (metadata.content_hash && metadata.content_hash !== contentHash) {
      await fs.promises.rm(destPath, { force: true })
      throw new DropboxContentHashMismatchError(target.path || ref, { source: 'download' })
    }
    return { metadata, contentHash }
  }

  /**
   * Uploads a local file. mode is { update: rev } (replace only if the rev still
   * matches) or 'add'. autorename is always false and strict_conflict is true, so
   * a clash throws DropboxUploadConflictError and the caller keeps both copies.
   * content_hash is sent with the bytes so Dropbox rejects corrupt transfers.
   */
  async uploadFile({ localPath, path, mode }) {
    const { size } = await fs.promises.stat(localPath)
    const localHash = await contentHashOfFile(localPath)
    let attempts = 0
    for (;;) {
      attempts++
      try {
        const metadata =
          size <= SINGLE_UPLOAD_LIMIT
            ? await this._uploadSingle(localPath, commitFor(path, mode), localHash)
            : await this._uploadSession(localPath, size, commitFor(path, mode))
        if (metadata.content_hash !== localHash) {
          throw new DropboxContentHashMismatchError(path, { source: 'returned' })
        }
        return metadata
      } catch (err) {
        if (err instanceof DropboxUploadSessionLostError && attempts < 2) continue
        throw translateUploadError(err, path)
      }
    }
  }

  async _uploadSingle(localPath, commit, contentHash) {
    const res = await this._send(
      () => ({
        url: `${this.contentBase}/2/files/upload`,
        headers: {
          'Dropbox-API-Arg': dropboxApiArg({ ...commit, content_hash: contentHash }),
          'Content-Type': 'application/octet-stream',
        },
        body: Readable.toWeb(fs.createReadStream(localPath)),
      }),
      { timeoutMs: CONTENT_TIMEOUT_MS }
    )
    return res.json()
  }

  async _uploadSession(localPath, size, commit) {
    const handle = await fs.promises.open(localPath, 'r')
    const sendChunk = (chunk, endpoint, arg) =>
      this._send(
        () => ({
          url: `${this.contentBase}/2/files/${endpoint}`,
          headers: {
            'Dropbox-API-Arg': dropboxApiArg({ ...arg, content_hash: contentHashOfBuffer(chunk) }),
            'Content-Type': 'application/octet-stream',
          },
          body: chunk,
        }),
        { timeoutMs: CONTENT_TIMEOUT_MS }
      )
    try {
      const readAt = async (offset, length) => {
        const buffer = Buffer.alloc(length)
        let filled = 0
        while (filled < length) {
          const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled)
          if (bytesRead === 0) break
          filled += bytesRead
        }
        return buffer.subarray(0, filled)
      }

      const first = await readAt(0, Math.min(size, UPLOAD_CHUNK_SIZE))
      const started = await (await sendChunk(first, 'upload_session/start', { close: false })).json()
      const sessionId = started.session_id
      let offset = first.length
      let resumes = 0

      for (;;) {
        try {
          while (size - offset > UPLOAD_CHUNK_SIZE) {
            const chunk = await readAt(offset, UPLOAD_CHUNK_SIZE)
            await sendChunk(chunk, 'upload_session/append_v2', {
              cursor: { session_id: sessionId, offset },
              close: false,
            })
            offset += chunk.length
          }
          const last = await readAt(offset, size - offset)
          const finished = await sendChunk(last, 'upload_session/finish', {
            cursor: { session_id: sessionId, offset },
            commit,
          })
          return finished.json()
        } catch (err) {
          // Dropbox already holds bytes up to correct_offset (an earlier call succeeded
          // but its response was lost). Continue from there; never rewind.
          const ahead =
            err instanceof DropboxApiError &&
            err.tags.includes('incorrect_offset') &&
            Number.isFinite(err.correctOffset) &&
            err.correctOffset > offset &&
            err.correctOffset <= size
          if (!ahead || resumes >= MAX_UPLOAD_RESUMES) {
            if (err instanceof DropboxApiError && err.tags.includes('not_found')) {
              throw new DropboxUploadSessionLostError()
            }
            throw err
          }
          resumes++
          offset = err.correctOffset
        }
      }
    } finally {
      await handle.close()
    }
  }

  deleteFile(path, parentRev) {
    // delete_v2 accepts parent_rev for files only, not folders
    const args = { path }
    if (parentRev) args.parent_rev = parentRev
    return this.rpc('files/delete_v2', args)
  }

  moveFile(fromPath, toPath) {
    return this.rpc('files/move_v2', {
      from_path: fromPath,
      to_path: toPath,
      autorename: false,
      allow_ownership_transfer: false,
    })
  }

  createFolder(path) {
    return this.rpc('files/create_folder_v2', { path, autorename: false })
  }
}

function commitFor(path, mode) {
  return {
    path,
    mode: mode === 'add' ? { '.tag': 'add' } : { '.tag': 'update', update: mode.update },
    autorename: false,
    mute: true,
    strict_conflict: true,
  }
}

function translateUploadError(err, path) {
  if (!(err instanceof DropboxApiError)) return err
  // Conflicts: path/conflict in upload, or lookup then path/conflict at session finish
  if (err.tags[0] === 'path' && err.tags[1] === 'conflict') {
    return new DropboxUploadConflictError(path)
  }
  if (err.tags.includes('content_hash_mismatch')) {
    return new DropboxContentHashMismatchError(path, { source: 'sent' })
  }
  if (err.tags.includes('lookup_failed') && err.tags.includes('not_found')) {
    return new DropboxUploadSessionLostError()
  }
  return err
}
