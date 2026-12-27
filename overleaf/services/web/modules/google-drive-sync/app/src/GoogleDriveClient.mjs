import crypto from 'node:crypto'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import {
  fetchJson,
  fetchNothing,
  fetchStream,
} from '@overleaf/fetch-utils'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import GoogleDriveOAuthManager from './GoogleDriveOAuthManager.mjs'
import GoogleDriveRateLimiter from './GoogleDriveRateLimiter.mjs'

const API = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3'
const FOLDER_TYPE = 'application/vnd.google-apps.folder'
const CONTENT_TYPE = 'application/octet-stream'
export const MULTIPART_LIMIT_BYTES = 5 * 1024 * 1024
export const FILE_FIELDS =
  'id,name,mimeType,parents,trashed,md5Checksum,createdTime'
const REQUEST_ID_KEY = 'overleafRequestId'
const REQUEST_TIMEOUT_MS = 60 * 1000
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const MAX_RETRIES = 5
const MAX_BACKOFF_MS = 32 * 1000
const MAX_RETRY_AFTER_MS = 5 * 60 * 1000
const TRANSIENT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'])
// 403 reasons that mean "slow down", not "you may not do this"
const RATE_LIMIT_REASONS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'sharingRateLimitExceeded',
])

function fail(code, status, extra = {}) {
  return Object.assign(new Error(code), { code, status }, extra)
}

function statusOf(err) {
  return err?.status ?? err?.response?.status ?? null
}

function errorReason(err) {
  let body = err?.body
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      return null
    }
  }
  const detail = body?.error
  return detail?.errors?.[0]?.reason ?? detail?.status ?? null
}

function isRateLimited(err) {
  const status = statusOf(err)
  return (
    status === 429 || (status === 403 && RATE_LIMIT_REASONS.has(errorReason(err)))
  )
}

function retryAfterMs(err) {
  const seconds = Number.parseInt(err?.response?.headers?.get?.('Retry-After'), 10)
  return Number.isFinite(seconds)
    ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
    : null
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// Retries throttling, server errors and dropped connections with backoff.
// Throttling that outlasts the retries becomes a 429 with retryAfterMs.
async function withRetry(fn) {
  let delay = 100
  for (let attempt = 0; ; attempt++) {
    await GoogleDriveRateLimiter.acquire()
    try {
      return await fn()
    } catch (err) {
      const status = statusOf(err)
      const limited = isRateLimited(err)
      const transient =
        limited || status >= 500 || TRANSIENT_CODES.has(err.code)
      if (!transient) {
        if (err.status === undefined) err.status = status
        throw err
      }
      const wait = retryAfterMs(err) ?? delay + Math.random() * delay * 0.2
      if (attempt >= MAX_RETRIES) {
        if (limited) {
          throw fail('rate_limited', 429, { retryAfterMs: wait })
        }
        throw err
      }
      logger.warn({ attempt, status, waitMs: wait }, 'retrying Google Drive request')
      await sleep(wait)
      delay = Math.min(delay * 2, MAX_BACKOFF_MS)
    }
  }
}

// Runs fn with an access token. A 401 forces one refresh; a second 401 means
// the grant is gone.
async function call(userId, fn, { cleanup = false } = {}) {
  return withRetry(async () => {
    const token = cleanup
      ? GoogleDriveOAuthManager.getCleanupAccessToken
      : GoogleDriveOAuthManager.getValidAccessToken
    try {
      return await fn(await token(userId))
    } catch (err) {
      if (statusOf(err) !== 401) throw err
    }
    try {
      return await fn(await GoogleDriveOAuthManager.refreshAccessToken(userId))
    } catch (err) {
      if (statusOf(err) === 401) {
        throw fail('reconnect_required', 401)
      }
      throw err
    }
  })
}

function api(userId, url, { method, json, body, headers, cleanup } = {}) {
  return call(
    userId,
    token =>
      fetchJson(url, {
        method,
        json,
        body,
        headers: { Authorization: `Bearer ${token}`, ...headers },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    { cleanup }
  )
}

function escapeQuery(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

function toObjectId(id) {
  return typeof id === 'string' && ObjectId.isValid(id) ? new ObjectId(id) : id
}

function buildMultipartBody(metadata, buffer, mimeType) {
  const boundary = `-------overleaf_gdrive_${crypto.randomBytes(16).toString('hex')}`
  const delimiter = `\r\n--${boundary}\r\n`
  const bodyBuffer = Buffer.concat([
    Buffer.from(
      `${delimiter}Content-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}` +
        `${delimiter}Content-Type: ${mimeType}\r\n\r\n`,
      'utf8'
    ),
    buffer,
    Buffer.from(`\r\n--${boundary}--`, 'utf8'),
  ])
  return { bodyBuffer, contentType: `multipart/related; boundary=${boundary}` }
}

// Creates or updates a file's content. Up to MULTIPART_LIMIT_BYTES go in one
// request; larger files use a resumable session.
async function sendContent(userId, { method, path, metadata, buffer }) {
  if (buffer.length <= MULTIPART_LIMIT_BYTES) {
    const { bodyBuffer, contentType } = buildMultipartBody(metadata, buffer, CONTENT_TYPE)
    return api(userId, `${UPLOAD}/${path}?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method,
      body: bodyBuffer,
      headers: { 'Content-Type': contentType, 'Content-Length': String(bodyBuffer.length) },
    })
  }
  return withRetry(async () => {
    const session = await call(userId, token =>
      fetchNothing(`${UPLOAD}/${path}?uploadType=resumable&fields=${encodeURIComponent(FILE_FIELDS)}`, {
        method,
        json: metadata,
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Upload-Content-Type': CONTENT_TYPE,
          'X-Upload-Content-Length': String(buffer.length),
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    )
    const location = session.headers.get('location')
    if (!location) throw fail('upload_failed', 502)
    return fetchJson(location, {
      method: 'PUT',
      body: buffer,
      headers: { 'Content-Type': CONTENT_TYPE, 'Content-Length': String(buffer.length) },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
  })
}

// A create that a retry may repeat: the request id stamped on the file lets a
// retry find the file the first attempt made, instead of making a duplicate.
async function createOnce(userId, { name, parentId, send }) {
  const requestId = crypto.randomUUID()
  let attempted = false
  return withRetry(async () => {
    if (attempted) {
      const q = `name = '${escapeQuery(name)}' and '${escapeQuery(parentId)}' in parents and appProperties has { key='${REQUEST_ID_KEY}' and value='${requestId}' } and trashed = false`
      const found = await api(userId, `${API}/files?${new URLSearchParams({ q, fields: `files(${FILE_FIELDS})` })}`)
      if (found.files?.[0]) return found.files[0]
    }
    attempted = true
    return send(requestId)
  })
}

/**
 * Google Drive calls for one user. Each method is one request, except
 * listChildren, which reads every page of one query.
 */
export function createDriveClient(userId) {
  async function cachedRoot() {
    const doc = await db.googleDriveUserCredentials.findOne(
      { user_id: toObjectId(userId) },
      { projection: { rootFolderId: 1 } }
    )
    return doc?.rootFolderId ?? null
  }

  const client = {
    async startPageToken() {
      const res = await api(userId, `${API}/changes/startPageToken`)
      return res.startPageToken
    },

    async listChanges(pageToken) {
      const params = new URLSearchParams({
        pageToken,
        pageSize: '1000',
        includeRemoved: 'true',
        fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
      })
      const res = await api(userId, `${API}/changes?${params}`)
      return {
        changes: res.changes ?? [],
        nextPageToken: res.nextPageToken ?? null,
        newStartPageToken: res.newStartPageToken ?? null,
      }
    },

    async listChildren(parentIds) {
      const q = `(${parentIds.map(id => `'${escapeQuery(id)}' in parents`).join(' or ')}) and trashed = false`
      const files = []
      let pageToken
      do {
        const params = new URLSearchParams({
          q,
          pageSize: '1000',
          fields: `nextPageToken,files(${FILE_FIELDS})`,
        })
        if (pageToken) params.set('pageToken', pageToken)
        const res = await api(userId, `${API}/files?${params}`)
        files.push(...(res.files ?? []))
        pageToken = res.nextPageToken
      } while (pageToken)
      return files
    },

    getFile(fileId, fields = FILE_FIELDS) {
      return api(userId, `${API}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(fields)}`)
    },

    /** Oldest first. */
    async findFolders(name, parentId) {
      const q = `mimeType = '${FOLDER_TYPE}' and name = '${escapeQuery(name)}' and '${escapeQuery(parentId)}' in parents and trashed = false`
      const res = await api(userId, `${API}/files?${new URLSearchParams({ q, orderBy: 'createdTime', fields: `files(${FILE_FIELDS})` })}`)
      return res.files ?? []
    },

    createFolder(name, parentId) {
      return createOnce(userId, {
        name,
        parentId,
        send: requestId =>
          api(userId, `${API}/files?fields=${encodeURIComponent(FILE_FIELDS)}`, {
            method: 'POST',
            json: {
              name,
              mimeType: FOLDER_TYPE,
              parents: [parentId],
              appProperties: { [REQUEST_ID_KEY]: requestId },
            },
          }),
      })
    },

    createFile(name, parentId, buffer) {
      return createOnce(userId, {
        name,
        parentId,
        send: requestId =>
          sendContent(userId, {
            method: 'POST',
            path: 'files',
            buffer,
            metadata: {
              name,
              parents: [parentId],
              appProperties: { [REQUEST_ID_KEY]: requestId },
            },
          }),
      })
    },

    updateFile(fileId, buffer) {
      return sendContent(userId, {
        method: 'PATCH',
        path: `files/${encodeURIComponent(fileId)}`,
        buffer,
        metadata: {},
      })
    },

    /** Renames, trashes, or moves one item. addParents/removeParents are ids. */
    patchFile(fileId, body, { addParents, removeParents } = {}) {
      const params = new URLSearchParams({ fields: FILE_FIELDS })
      if (addParents) params.set('addParents', addParents)
      if (removeParents) params.set('removeParents', removeParents)
      return api(userId, `${API}/files/${encodeURIComponent(fileId)}?${params}`, {
        method: 'PATCH',
        json: body,
      })
    },

    /** Content of a file; fails with too_large past maxBytes. */
    async download(fileId, maxBytes) {
      const stream = await call(userId, token =>
        fetchStream(`${API}/files/${encodeURIComponent(fileId)}?alt=media`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        })
      )
      const chunks = []
      let total = 0
      try {
        for await (const chunk of stream) {
          total += chunk.length
          if (total > maxBytes) throw fail('too_large', 413)
          chunks.push(chunk)
        }
      } catch (err) {
        stream.destroy?.()
        throw err
      }
      return Buffer.concat(chunks)
    },

    knownRootFolder: cachedRoot,

    /** The Overleaf folder: cached on the credentials, else found or created. */
    async rootFolder() {
      const cached = await cachedRoot()
      if (cached) return cached
      const name = Settings.googleDrive.folderName
      const [existing] = await client.findFolders(name, 'root')
      const folder = existing ?? (await client.createFolder(name, 'root'))
      await db.googleDriveUserCredentials.updateOne(
        { user_id: toObjectId(userId) },
        { $set: { rootFolderId: folder.id, updatedAt: new Date() } }
      )
      return folder.id
    },

    async forgetRoot() {
      await db.googleDriveUserCredentials.updateOne(
        { user_id: toObjectId(userId) },
        { $unset: { rootFolderId: '' } }
      )
    },

    watchChanges(pageToken, channel) {
      const params = new URLSearchParams({ pageToken })
      return api(userId, `${API}/changes/watch?${params}`, {
        method: 'POST',
        json: channel,
      })
    },

    stopChannel(channel) {
      return api(userId, `${API}/channels/stop`, {
        method: 'POST',
        json: channel,
        cleanup: true,
      })
    },
  }
  return client
}

export default createDriveClient
export { buildMultipartBody, escapeQuery }
