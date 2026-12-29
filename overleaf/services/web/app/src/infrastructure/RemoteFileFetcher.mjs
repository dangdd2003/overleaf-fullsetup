import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import fs from 'node:fs'
import { unescapeBuffer } from 'node:querystring'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import fetch from 'node-fetch'
import pLimit from 'p-limit'
import Settings from '@overleaf/settings'

// Downloads URLs that users choose (URL linked files, Open in Overleaf imports).
// This server fetches them itself, so every hop (including redirects) is checked: only
// http(s), only public unicast addresses, and the connection is pinned to the
// checked address so a second DNS answer cannot point it elsewhere.

// `key` names the failure and `vars` holds its values; callers turn them into
// their own errors.
export class RemoteFetchError extends Error {
  constructor(key, vars = {}) {
    super(key)
    this.key = key
    this.vars = vars
  }
}

function parseUrl(value) {
  let url
  try {
    url = new URL(
      /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`
    )
  } catch {
    throw new RemoteFetchError('invalid_url', { url: '—' })
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new RemoteFetchError('invalid_url', { url: url.hostname || '—' })
  }
  return url
}

const MAX_REDIRECTS = 5
const FETCH_TIMEOUT_MS = 30 * 1000

const blockList = new net.BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) {
  blockList.addSubnet(network, prefix, 'ipv4')
}
// IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) are checked against the IPv4
// rules by BlockList itself
for (const [network, prefix] of [
  // Unspecified, loopback and deprecated IPv4-compatible ::a.b.c.d
  ['::', 96],
  // IPv4-translated (::ffff:0:a.b.c.d)
  ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48],
  ['100::', 64], // discard
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4, can embed a private IPv4 address
  ['3fff::', 20], // documentation (RFC 9637)
  ['5f00::', 16], // SRv6 segment IDs (RFC 9602)
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link local
  ['fec0::', 10], // deprecated site-local
  ['ff00::', 8], // multicast
]) {
  blockList.addSubnet(network, prefix, 'ipv6')
}

function isBlockedAddress(address, family) {
  return blockList.check(address, family === 6 ? 'ipv6' : 'ipv4')
}

function tooLarge() {
  return new RemoteFetchError('too_large', {
    size: Math.round(Settings.maxUploadSize / 1024 / 1024),
  })
}

async function resolvePublicAddress(url, signal) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  // dns.lookup itself is not cancellable. Stop waiting and never connect
  // if its result arrives after the transfer deadline.
  signal.throwIfAborted()
  let onAbort
  let records
  try {
    records = await Promise.race([
      dns.lookup(hostname, { all: true }),
      new Promise((resolve, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
  if (
    !records.length ||
    records.some(({ address, family }) => isBlockedAddress(address, family))
  ) {
    throw new RemoteFetchError('blocked_url', { url: url.hostname })
  }
  return records[0]
}

function pinnedAgent(url, { address, family }) {
  const Agent = url.protocol === 'https:' ? https.Agent : http.Agent
  return new Agent({
    // Happy Eyeballs asks with { all: true } and expects a list
    lookup: (_hostname, options, callback) =>
      options?.all
        ? callback(null, [{ address, family }])
        : callback(null, address, family),
  })
}

// URL payloads are byte sequences, not necessarily UTF-8 text. Escape raw
// Unicode before unescaping octets, and leave literal '+' characters alone.
function decodeDataUrl(url) {
  const comma = url.indexOf(',')
  if (comma < 0) throw new RemoteFetchError('invalid_data_url')
  const payload = url.slice(comma + 1)
  if (/%(?![0-9a-f]{2})/i.test(payload))
    throw new RemoteFetchError('invalid_data_url')
  const bytes = unescapeBuffer(
    payload.toWellFormed().replace(/[^\x00-\x7f]+/gu, encodeURIComponent),
    false
  )
  if (!/;base64$/i.test(url.slice(0, comma))) return bytes
  const b64 = bytes
    .toString('latin1')
    .replace(/ /g, '+')
    .replace(/[\r\n\t]/g, '')
  if (
    !/^[a-z0-9+/]*={0,2}$/i.test(b64) ||
    b64.length % 4 === 1 ||
    (b64.includes('=') && b64.length % 4 !== 0)
  ) {
    throw new RemoteFetchError('invalid_data_url')
  }
  return Buffer.from(b64, 'base64')
}

// One shared counter for all concurrent streams of this import, including
// chunked or compressed responses whose declared length cannot be relied on.
async function writeSource(stream, path, budget, signal) {
  const counter = new Transform({
    transform(chunk, encoding, done) {
      if (chunk.length > budget.remaining) return done(tooLarge())
      budget.remaining -= chunk.length
      done(null, chunk)
    },
  })
  await pipeline(
    stream,
    counter,
    fs.createWriteStream(path, { flags: 'wx', mode: 0o600 }),
    { signal }
  )
}

const hosts = new Map()
async function download(url, path, budget, signal) {
  for (let hop = 0; ; hop++) {
    signal.throwIfAborted()
    const host = url.hostname
    const limit = hosts.get(host) ?? pLimit(2)
    hosts.set(host, limit)
    try {
      const redirect = await limit(async () => {
        const address = await resolvePublicAddress(url, signal)
        signal.throwIfAborted()
        const agent = pinnedAgent(url, address)
        let response
        try {
          // fetch-utils reads non-2xx bodies in full. Never read those here.
          response = await fetch(url, { redirect: 'manual', agent, signal })
          if (!response.ok) {
            const location = response.headers.get('location')
            if (
              location &&
              [301, 302, 303, 307, 308].includes(response.status) &&
              hop < MAX_REDIRECTS
            ) {
              return parseUrl(new URL(location, url).href)
            }
            throw new RemoteFetchError('download_failed', { url: host })
          }
          if (Number(response.headers.get('content-length')) > budget.remaining)
            throw tooLarge()
          await writeSource(response.body, path, budget, signal)
        } finally {
          response?.body?.destroy()
          agent.destroy()
        }
      })
      if (!redirect) return
      url = redirect
    } finally {
      if (!limit.activeCount && !limit.pendingCount) hosts.delete(host)
    }
  }
}

async function fetchToFile(rawUrl, path, budget, parentSignal) {
  const value = rawUrl.trim()
  const signal = AbortSignal.any([
    parentSignal,
    AbortSignal.timeout(FETCH_TIMEOUT_MS),
  ])
  signal.throwIfAborted()
  if (/^data:/i.test(value)) {
    return writeSource(
      Readable.from([decodeDataUrl(value)]),
      path,
      budget,
      signal
    )
  }
  const url = parseUrl(value)
  try {
    await download(url, path, budget, signal)
  } catch (err) {
    parentSignal.throwIfAborted()
    if (err instanceof RemoteFetchError) throw err
    throw new RemoteFetchError(
      signal.aborted ? 'timeout' : 'download_failed',
      { url: url.hostname }
    )
  }
}

export default { fetchToFile, isBlockedAddress, tooLarge }
