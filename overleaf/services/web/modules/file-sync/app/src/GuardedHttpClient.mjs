import dns from 'node:dns'
import fs from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import zlib from 'node:zlib'
import { pipeline, Transform } from 'node:stream'
import { pipeline as pipelineAsync } from 'node:stream/promises'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import {
  curloptResolveEntries,
  GuardedHttpError,
  internalHostnames,
  localInterfaceAddresses,
  normalizeServerUrl,
  parseOutboundUrl,
  resolveInternalAddresses,
  vetHostname,
} from './AddressGuard.mjs'

/**
 * Outbound HTTPS client for servers that users of a public service enter.
 * Each request is vetted again: the name is resolved once, every answer must
 * pass, and the socket dials the vetted address. Redirects, keep-alive reuse
 * and certificate checks are never relaxed.
 */

export const DEFAULT_TIMEOUT_MS = 30_000
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 15 * 60_000
// Socket inactivity, counted from the request start: it covers waiting for the
// reply, and a reply that is slow to assemble. Callers doing slow server work
// pass a larger idleTimeoutMs per call. It never extends the wall-clock
// timeoutMs, which bounds the whole call including the queue and body reads.
export const DEFAULT_IDLE_TIMEOUT_MS = 15_000
export const DEFAULT_MAX_BYTES = 16 * 1024 * 1024
export const DEFAULT_MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024
export const DEFAULT_MAX_CONCURRENT_PER_HOST = 4
const USER_AGENT = 'OverleafFileSync/1.0'
const TLS_CODE = /ERR_TLS|CERT|SSL|UNABLE_TO_VERIFY|SELF_SIGNED|DEPTH_ZERO/

function once(fn) {
  let done = false
  return () => {
    if (done) return
    done = true
    fn()
  }
}

/**
 * Per-host concurrency limit shared by every caller of one client. A queued
 * caller leaves the queue when its signal aborts. Released slots are handed to
 * the next waiter directly.
 */
export function createHostLimiter(maxPerHost = DEFAULT_MAX_CONCURRENT_PER_HOST) {
  const active = new Map()
  const waiting = new Map()
  const release = host => {
    const queue = waiting.get(host)
    if (queue?.length) {
      queue.shift()()
      if (!queue.length) waiting.delete(host)
      return
    }
    const count = (active.get(host) || 1) - 1
    if (count > 0) active.set(host, count)
    else active.delete(host)
  }
  return {
    /** Hosts that currently have queued callers. Empty when nothing waits. */
    waitingHosts: () => waiting.size,
    acquire(host, signal) {
      if (signal?.aborted) {
        return Promise.reject(new GuardedHttpError('aborted'))
      }
      const count = active.get(host) || 0
      if (count < maxPerHost) {
        active.set(host, count + 1)
        return Promise.resolve(once(() => release(host)))
      }
      return new Promise((resolve, reject) => {
        const queue = waiting.get(host) || []
        waiting.set(host, queue)
        const grant = () => {
          signal?.removeEventListener('abort', onAbort)
          resolve(once(() => release(host)))
        }
        const onAbort = () => {
          const index = queue.indexOf(grant)
          if (index !== -1) queue.splice(index, 1)
          if (!queue.length && waiting.get(host) === queue) {
            waiting.delete(host)
          }
          reject(new GuardedHttpError('aborted'))
        }
        queue.push(grant)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    },
  }
}

function raceAbort(promise, signal) {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new GuardedHttpError('aborted'))
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      err => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

function lengthGuard(expected) {
  let seen = 0
  return new Transform({
    transform(chunk, _encoding, callback) {
      seen += chunk.length
      if (seen > expected) {
        return callback(new GuardedHttpError('upload_length_mismatch'))
      }
      callback(null, chunk)
    },
    flush(callback) {
      callback(
        seen === expected
          ? null
          : new GuardedHttpError('upload_length_mismatch')
      )
    },
  })
}

function decoderFor(name) {
  if (name === 'gzip' || name === 'x-gzip') return zlib.createGunzip()
  if (name === 'deflate') return zlib.createInflate()
  if (name === 'br') return zlib.createBrotliDecompress()
  return null
}

// Body after content decoding, capped on the decoded size. A cap overrun is
// an error, never a silent cut. An early close is an error too.
function bodyStream(res, maxBytes) {
  const names = String(res.headers['content-encoding'] || '')
    .toLowerCase()
    .split(',')
    .map(name => name.trim())
    .filter(name => name && name !== 'identity')
  // Stacked encodings multiply the decoding work, and no real server sends them
  if (names.length > 1) {
    res.destroy()
    throw new GuardedHttpError('unsupported_encoding')
  }
  const decoders = []
  for (const name of names) {
    const decoder = decoderFor(name)
    if (!decoder) {
      res.destroy()
      throw new GuardedHttpError('unsupported_encoding')
    }
    decoders.push(decoder)
  }
  let total = 0
  const cap = new Transform({
    transform(chunk, _encoding, callback) {
      total += chunk.length
      if (total > maxBytes) {
        return callback(new GuardedHttpError('response_too_large'))
      }
      callback(null, chunk)
    },
    flush(callback) {
      callback(res.complete ? null : new GuardedHttpError('connection_failed'))
    },
  })
  const source = decoders.length ? pipeline(res, ...decoders, () => {}) : res
  return pipeline(source, cap, () => {})
}

async function collectBody(res, maxBytes) {
  const chunks = []
  for await (const chunk of bodyStream(res, maxBytes)) chunks.push(chunk)
  return Buffer.concat(chunks)
}

export const ERROR_BODY_MAX_BYTES = 64 * 1024
const MAX_RETRY_AFTER_MS = 24 * 3600_000

function clampMs(ms) {
  return Math.min(Math.max(0, ms), MAX_RETRY_AFTER_MS)
}

/**
 * Wait time in ms from the reply headers, or null. Retry-After (seconds or an
 * HTTP date) first, then GitHub's X-RateLimit-Reset (epoch seconds), then the
 * IETF RateLimit-Reset (seconds). Always bounded to 24 hours.
 */
export function retryAfterMs(headers, now = Date.now()) {
  const pick = name => {
    const value = headers?.[name]
    return Array.isArray(value) ? value[0] : value
  }
  const retryAfter = pick('retry-after')
  if (retryAfter != null) {
    const text = String(retryAfter).trim()
    if (/^\d+$/.test(text)) return clampMs(Number(text) * 1000)
    const at = Date.parse(text)
    if (!Number.isNaN(at)) return clampMs(at - now)
  }
  const epoch = pick('x-ratelimit-reset')
  if (epoch != null && /^\d+$/.test(String(epoch))) {
    return clampMs(Number(epoch) * 1000 - now)
  }
  const delta = pick('ratelimit-reset')
  if (delta != null && /^\d+$/.test(String(delta))) {
    return clampMs(Number(delta) * 1000)
  }
  return null
}

// Raw bytes of an error reply, capped. The request deadline still applies.
async function readErrorBody(res) {
  const chunks = []
  let total = 0
  try {
    for await (const chunk of res) {
      chunks.push(chunk)
      total += chunk.length
      if (total >= ERROR_BODY_MAX_BYTES) break
    }
  } catch {
    // The status error is reported either way.
  }
  res.destroy()
  return Buffer.concat(chunks)
    .subarray(0, ERROR_BODY_MAX_BYTES)
    .toString('utf8')
}

// The reply is dropped, never drained: an error status must not let a server
// keep streaming after the caller has given up.
async function statusError(res, wantBody) {
  const error = new GuardedHttpError('http_error', {
    status: res.statusCode,
  })
  error.retryAfterMs = retryAfterMs(res.headers)
  if (wantBody) {
    error.body = await readErrorBody(res)
  } else {
    res.destroy()
  }
  return error
}

/**
 * The `-c` entries that let git reach a server safely: port 443 only, the
 * vetted address for it (name servers only), no redirects, certificate checks
 * on, TLS 1.2 as the minimum, no protocols but https, and an empty proxy so an
 * environment proxy variable cannot re-resolve the name. Every git caller uses
 * this, not hand-written config. IP-literal servers get no pin but the same
 * vetting.
 */
export async function gitRemoteConfig(
  serverUrl,
  {
    lookupFn = dns.lookup,
    settings = Settings,
    ownAddresses = null,
  } = {}
) {
  const url = parseOutboundUrl(normalizeServerUrl(serverUrl, { allowPath: true }))
  const host = bareHost(url)
  // Git servers are reached on port 443 only
  if (url.port !== '') {
    throw new GuardedHttpError('invalid_url', { details: `port ${url.port}` })
  }
  const internal = await resolveInternalAddresses(
    internalHostnames(settings),
    lookupFn
  )
  const answers = await vetHostname(host, {
    lookupFn,
    ownAddresses: ownAddresses ?? localInterfaceAddresses(),
    internalAddresses: internal,
  })
  const pins = net.isIP(host)
    ? []
    : curloptResolveEntries(
        host,
        answers.map(answer => answer.address),
        443
      )
  return [
    ...pins,
    'http.followRedirects=false',
    'http.sslVerify=true',
    // curl takes this as the minimum, so TLS 1.3 is still used
    'http.sslVersion=tlsv1.2',
    'protocol.allow=never',
    'protocol.https.allow=always',
    'http.proxy=',
  ]
}

function bareHost(url) {
  return url.hostname.replace(/^\[|\]$/g, '')
}

/**
 * Creates a client with its own limiter. The lookupFn, settings, ownAddresses,
 * ca and connect options are for construction in code and tests only. Nothing
 * reads them from settings or env. Certificate verification is always on.
 */
export function createGuardedHttpClient({
  lookupFn = dns.lookup,
  settings = Settings,
  ownAddresses = null,
  ca = undefined,
  connect = null,
  maxConcurrentPerHost = DEFAULT_MAX_CONCURRENT_PER_HOST,
} = {}) {
  const limiter = createHostLimiter(maxConcurrentPerHost)

  function failure(err, { timedOut, cancelled, host, url }) {
    let error = err
    if (timedOut) error = new GuardedHttpError('timeout')
    else if (cancelled) error = new GuardedHttpError('aborted')
    else if (!(err instanceof GuardedHttpError)) {
      const code = TLS_CODE.test(err?.code || '')
        ? 'tls_error'
        : 'connection_failed'
      error = new GuardedHttpError(code, { details: err?.code })
    }
    // No path or query: they hold users' file and repository names. An HTTP
    // status is routine (login polling gets a 404), so it logs at debug.
    const fields = { code: error.code, host, status: error.status }
    if (error.code === 'http_error') {
      logger.debug(fields, 'guarded outbound request returned an error status')
    } else {
      logger.warn(
        { ...fields, detail: error.details ?? err?.code },
        'guarded outbound request failed'
      )
    }
    return error
  }

  // One request to one vetted address. Resolves with the response, or rejects
  // on a redirect, a socket error or the idle timeout.
  function issue(url, address, opts) {
    const { method, headers, body, length, signal, idleTimeoutMs, onIdle } =
      opts
    const hostname = bareHost(url)
    const family = net.isIPv6(address) ? 6 : 4
    return new Promise((resolve, reject) => {
      const agent = new https.Agent({ keepAlive: false })
      if (connect) {
        agent.createConnection = (options, callback) =>
          connect({ ...options, vettedAddress: address }, callback)
      }
      const req = https.request(
        url,
        {
          method,
          agent,
          ca,
          rejectUnauthorized: true,
          minVersion: 'TLSv1.2',
          servername: net.isIP(hostname) ? undefined : hostname,
          headers: {
            'User-Agent': USER_AGENT,
            'Accept-Encoding': 'gzip, deflate, br',
            ...headers,
            ...(length != null ? { 'Content-Length': length } : {}),
          },
          // The one vetted answer. Node never resolves the name again.
          lookup: (_name, options, callback) =>
            options?.all
              ? callback(null, [{ address, family }])
              : callback(null, address, family),
          signal,
        },
        res => {
          const status = res.statusCode || 0
          if (status >= 300 && status < 400) {
            res.destroy()
            return reject(new GuardedHttpError('redirect_refused', { status }))
          }
          resolve(res)
        }
      )
      req.setTimeout(idleTimeoutMs, () => {
        onIdle()
        req.destroy(new GuardedHttpError('timeout'))
      })
      // A body error (for example a length mismatch) is the real cause, so it
      // wins over the socket reset that the destroy produces.
      let bodyError = null
      req.on('error', err => reject(bodyError ?? err))
      if (body == null) {
        req.end()
      } else if (Buffer.isBuffer(body) || typeof body === 'string') {
        req.end(body)
      } else {
        pipeline(body, lengthGuard(length), req, err => {
          if (!err) return
          bodyError = err
          req.destroy(err)
        })
      }
    })
  }

  async function run(input, opts, consume) {
    const {
      method = 'GET',
      headers = {},
      body = null,
      length = null,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
      signal: external = null,
    } = opts
    const url = parseOutboundUrl(input)
    const host = bareHost(url).toLowerCase()
    const controller = new AbortController()
    const flags = { timedOut: false, cancelled: false }
    const onExternal = () => {
      flags.cancelled = true
      controller.abort()
    }
    if (external?.aborted) onExternal()
    else external?.addEventListener('abort', onExternal, { once: true })
    const deadline = setTimeout(() => {
      flags.timedOut = true
      controller.abort()
    }, timeoutMs)
    deadline.unref?.()
    const signal = controller.signal
    let release = null
    try {
      release = await limiter.acquire(host, signal)
      const internal = await raceAbort(
        resolveInternalAddresses(
          internalHostnames(settings),
          lookupFn
        ),
        signal
      )
      const [first] = await raceAbort(
        vetHostname(bareHost(url), {
          lookupFn,
          ownAddresses: ownAddresses ?? localInterfaceAddresses(),
          internalAddresses: internal,
        }),
        signal
      )
      const res = await issue(url, first.address, {
        method,
        headers,
        body,
        length,
        signal,
        idleTimeoutMs,
        onIdle: () => {
          flags.timedOut = true
        },
      })
      return await consume(res)
    } catch (err) {
      throw failure(err, { ...flags, host, url })
    } finally {
      clearTimeout(deadline)
      external?.removeEventListener('abort', onExternal)
      // No path leaves a live socket behind, and the host slot is released
      // only after the socket is gone.
      controller.abort()
      release?.()
    }
  }

  async function requestBody(res, maxBytes, readBody) {
    if (res.statusCode >= 400) throw await statusError(res, readBody)
    return collectBody(res, maxBytes)
  }

  return {
    /** Buffered response. Resolves { status, headers, body: Buffer }. */
    async request(input, opts = {}) {
      const body = opts.body ?? null
      const length =
        typeof body === 'string' || Buffer.isBuffer(body)
          ? Buffer.byteLength(body)
          : null
      return run(
        input,
        { ...opts, body, length, method: opts.method ?? 'GET' },
        async res => {
          const data = await requestBody(
            res,
            opts.maxBytes ?? DEFAULT_MAX_BYTES,
            opts.readErrorBody
          )
          return { status: res.statusCode, headers: res.headers, body: data }
        }
      )
    },

    /** Streams the decoded body into filePath. A partial file is removed on failure. */
    async download(input, opts = {}) {
      const {
        filePath,
        maxBytes = DEFAULT_MAX_DOWNLOAD_BYTES,
        timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
        ...rest
      } = opts
      if (typeof filePath !== 'string' || !filePath) {
        throw new GuardedHttpError('invalid_url', { details: 'filePath' })
      }
      const part = `${filePath}.partial`
      return run(input, { ...rest, timeoutMs }, async res => {
        if (res.statusCode >= 400) throw await statusError(res, false)
        try {
          await pipelineAsync(
            bodyStream(res, maxBytes),
            fs.createWriteStream(part)
          )
          await fs.promises.rename(part, filePath)
        } catch (err) {
          await fs.promises.rm(part, { force: true }).catch(() => {})
          throw err
        }
        return {
          status: res.statusCode,
          headers: res.headers,
          bytes: (await fs.promises.stat(filePath)).size,
        }
      })
    },

    /** Streams source with a declared length. A mismatch fails the request. */
    async upload(input, opts = {}) {
      const { source, length, method = 'PUT', ...rest } = opts
      if (!source || typeof source.pipe !== 'function') {
        throw new GuardedHttpError('upload_length_mismatch', {
          details: 'source',
        })
      }
      if (!Number.isSafeInteger(length) || length < 0) {
        throw new GuardedHttpError('upload_length_mismatch', {
          details: 'length',
        })
      }
      return run(input, { ...rest, method, body: source, length }, async res => {
        const data = await requestBody(
          res,
          opts.maxBytes ?? DEFAULT_MAX_BYTES,
          opts.readErrorBody
        )
        return { status: res.statusCode, headers: res.headers, body: data }
      })
    },
  }
}

const defaultClient = createGuardedHttpClient()

export const request = defaultClient.request
export const download = defaultClient.download
export const upload = defaultClient.upload

export default { createGuardedHttpClient, request, download, upload }
