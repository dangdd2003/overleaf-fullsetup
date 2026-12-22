import dns from 'node:dns'
import net from 'node:net'
import os from 'node:os'
// Side-effect free: only node built-ins and constants are loaded on import.
import { isPublicAddress } from '../../../template-gallery/app/src/transport/GuardedHttps.mjs'

/**
 * Address and URL rules for outbound requests to servers that users enter.
 * Every refusal carries a stable code; the message stays generic so that it
 * cannot be used to probe the network.
 */

export const SAFE_PORTS = Object.freeze([443, 8443])

const MESSAGES = {
  invalid_url: 'This server address cannot be used.',
  blocked_address: 'This server address cannot be used.',
  dns_error: 'The server could not be reached.',
  connection_failed: 'The server could not be reached.',
  tls_error: 'The server could not be reached over a trusted secure connection.',
  timeout: 'The server did not respond in time.',
  aborted: 'The request was cancelled.',
  redirect_refused: 'The server redirected the request, which is not allowed.',
  http_error: 'The server returned an error.',
  response_too_large: 'The server response is larger than allowed.',
  unsupported_encoding: 'The server response could not be read.',
  upload_length_mismatch: 'The upload did not match its declared length.',
}

export class GuardedHttpError extends Error {
  constructor(code, { status, details } = {}) {
    super(MESSAGES[code] || MESSAGES.connection_failed)
    this.name = 'GuardedHttpError'
    this.code = MESSAGES[code] ? code : 'connection_failed'
    if (status !== undefined) this.status = status
    // Log only. Never shown to users; holds no credentials or query strings.
    Object.defineProperty(this, 'details', {
      value: details,
      enumerable: false,
    })
  }
}

/**
 * Canonical text form of an IP literal, or null. Canonicalising through the
 * WHATWG URL parser folds every IPv6 spelling (long form, dotted tail, mixed
 * case) into one form that isPublicAddress understands. Zone ids are refused.
 */
export function canonicalAddress(address) {
  const raw = String(address ?? '')
    .trim()
    .replace(/^\[(.*)\]$/, '$1')
  if (!raw || raw.includes('%')) return null
  if (net.isIPv6(raw)) {
    let text
    try {
      text = new URL(`http://[${raw}]/`).hostname.slice(1, -1)
    } catch {
      return null
    }
    // IPv4-mapped (::ffff:a.b.c.d) folds to the IPv4 text, so own and internal
    // lists written in IPv4 match it.
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(text)
    if (mapped) {
      const high = parseInt(mapped[1], 16)
      const low = parseInt(mapped[2], 16)
      return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
    }
    return text
  }
  return net.isIPv4(raw) ? raw : null
}

/**
 * Public unicast address that is neither this host's own interface nor one of
 * Overleaf's internal services. isPublicAddress covers loopback, private, link
 * local, CGNAT, metadata (169.254.169.254, 100.100.100.200, fd00:ec2::254),
 * NAT64, 6to4, Teredo, multicast and reserved ranges.
 */
export function isAddressAllowed(
  address,
  { ownAddresses = null, internalAddresses = null } = {}
) {
  const canon = canonicalAddress(address)
  if (!canon || !isPublicAddress(canon)) return false
  if (ownAddresses?.has(canon) || internalAddresses?.has(canon)) return false
  return true
}

/** Every address this host listens on, canonical form. */
export function localInterfaceAddresses() {
  const set = new Set()
  for (const infos of Object.values(os.networkInterfaces())) {
    for (const info of infos || []) {
      const canon = canonicalAddress(String(info.address).split('%')[0])
      if (canon) set.add(canon)
    }
  }
  return set
}

function addHostsOf(value, names) {
  const text = String(value).trim()
  const afterScheme = text.includes('://')
    ? text.slice(text.indexOf('://') + 3)
    : text
  const authority = afterScheme
    .slice(afterScheme.lastIndexOf('@') + 1)
    .split(/[/?#]/)[0]
  for (const entry of authority.split(',')) {
    const trimmed = entry.trim()
    const bracket = /^\[([^\]]+)\]/.exec(trimmed)
    const host = bracket ? bracket[1] : trimmed.replace(/:\d+$/, '')
    if (host) names.add(host.toLowerCase())
  }
}

/**
 * Hosts of Overleaf's internal services, read from Settings.apis, mongo and
 * redis. Keys named url, host or hosts are read; other keys are ignored.
 */
export function internalHostnames(settings) {
  const names = new Set()
  const walk = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 3) return
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string' && /^(url|host|hosts)$/.test(key)) {
        addHostsOf(item, names)
      } else {
        walk(item, depth + 1)
      }
    }
  }
  walk(settings?.apis)
  walk(settings?.mongo)
  walk(settings?.redis)
  return [...names]
}

/** Lookup with all answers, as a promise. Lookup errors become dns_error. */
export function lookupAll(hostname, lookupFn = dns.lookup) {
  return new Promise((resolve, reject) => {
    lookupFn(hostname, { all: true }, (err, list) => {
      if (err) {
        return reject(new GuardedHttpError('dns_error', { details: err.code }))
      }
      resolve(Array.isArray(list) ? list : [])
    })
  })
}

/**
 * Addresses of the internal service hostnames. A name that does not resolve is
 * skipped, because nothing can be dialled under that name either.
 */
export async function resolveInternalAddresses(hostnames, lookupFn = dns.lookup) {
  const out = new Set()
  await Promise.all(
    hostnames.map(async host => {
      const literal = canonicalAddress(host)
      if (literal) {
        out.add(literal)
        return
      }
      try {
        for (const entry of await lookupAll(host, lookupFn)) {
          const canon = canonicalAddress(entry.address)
          if (canon) out.add(canon)
        }
      } catch {
        // Unresolvable internal name: nothing to add.
      }
    })
  )
  return out
}

/** Hostname rules, applied before any lookup. Names only; IP literals are checked separately. */
export function isAcceptableHostname(hostname) {
  const host = String(hostname ?? '')
  if (!host || host.length > 253 || host.endsWith('.')) return false
  if (net.isIP(host)) return true
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return false
  if (host.split('.').some(label => label.length > 63)) return false
  if (host === 'localhost') return false
  return !/\.(localhost|local|internal)$/.test(host)
}

/**
 * Vets a hostname: every address it resolves to must be allowed, or the whole
 * name is refused. Returns the vetted addresses, the first one to dial.
 * An IP literal is checked directly, because Node never calls lookup for it.
 */
export async function vetHostname(
  hostname,
  {
    lookupFn = dns.lookup,
    ownAddresses = localInterfaceAddresses(),
    internalAddresses = new Set(),
  } = {}
) {
  const ctx = { ownAddresses, internalAddresses }
  if (net.isIP(hostname)) {
    const literal = canonicalAddress(hostname)
    if (!literal || !isAddressAllowed(literal, ctx)) {
      throw new GuardedHttpError('blocked_address', {
        details: `literal ${hostname}`,
      })
    }
    return [{ address: literal, family: net.isIPv6(literal) ? 6 : 4 }]
  }
  if (!isAcceptableHostname(hostname)) {
    throw new GuardedHttpError('invalid_url', { details: 'hostname rule' })
  }
  const answers = await lookupAll(hostname, lookupFn)
  if (answers.length === 0) {
    throw new GuardedHttpError('dns_error', { details: 'no answers' })
  }
  const out = []
  for (const entry of answers) {
    const canon = canonicalAddress(entry.address)
    if (!canon || !isAddressAllowed(canon, ctx)) {
      throw new GuardedHttpError('blocked_address', {
        details: `${hostname} answered ${entry.address}`,
      })
    }
    out.push({ address: canon, family: net.isIPv6(canon) ? 6 : 4 })
  }
  return out
}

/** The first vetted address of a hostname, for pinning (see curloptResolveEntries). */
export async function resolveVettedAddresses(hostname, options = {}) {
  const [first] = await vetHostname(hostname, options)
  return first.address
}

/**
 * Parses and checks an outbound target: https only, no credentials, port 443
 * or 8443, and a hostname or IP literal that passes the rules above. A literal
 * is checked here. A name is checked against its answers at connect time.
 */
export function parseOutboundUrl(input) {
  let url
  try {
    url = new URL(input instanceof URL ? input.href : String(input))
  } catch {
    throw new GuardedHttpError('invalid_url', { details: 'unparseable' })
  }
  if (url.protocol !== 'https:') {
    throw new GuardedHttpError('invalid_url', { details: url.protocol })
  }
  if (url.username || url.password) {
    throw new GuardedHttpError('invalid_url', { details: 'credentials' })
  }
  const port = url.port === '' ? 443 : Number(url.port)
  if (!SAFE_PORTS.includes(port)) {
    throw new GuardedHttpError('invalid_url', { details: `port ${port}` })
  }
  const bare = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(bare)) {
    if (!isAddressAllowed(bare)) {
      throw new GuardedHttpError('blocked_address', { details: `literal ${bare}` })
    }
  } else if (!isAcceptableHostname(bare)) {
    throw new GuardedHttpError('invalid_url', { details: 'hostname rule' })
  }
  return url
}

/**
 * Canonical base URL of a server a user typed: `https://host[:port][/subpath]`.
 * A missing scheme means https. Query and hash are dropped, and a trailing
 * slash is removed. A path is kept only when allowPath is set.
 */
export function normalizeServerUrl(input, { allowPath = false } = {}) {
  const text = typeof input === 'string' ? input.trim() : ''
  if (!text || text.includes('\\')) {
    throw new GuardedHttpError('invalid_url', { details: 'empty or backslash' })
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
    ? text
    : `https://${text}`
  const url = parseOutboundUrl(withScheme)
  const path = url.pathname.replace(/\/+$/, '')
  if (path && !allowPath) {
    throw new GuardedHttpError('invalid_url', { details: 'path not allowed' })
  }
  if (/%2f|%5c/i.test(path)) {
    throw new GuardedHttpError('invalid_url', { details: 'encoded slash' })
  }
  return `${url.origin}${path}`
}

/**
 * True when target is on the same origin as base and at or below its path.
 * Dot segments are resolved by the URL parser, and encoded slashes and
 * backslashes in the path are refused outright.
 */
export function isWithinBase(target, base) {
  let t
  let b
  try {
    t = new URL(String(target))
    b = new URL(String(base))
  } catch {
    return false
  }
  if (t.origin === 'null' || t.origin !== b.origin) return false
  if (t.username || t.password) return false
  const rawPath = String(target).split(/[?#]/)[0]
  if (/\\|%2f|%5c/i.test(rawPath)) return false
  const basePath = b.pathname.replace(/\/+$/, '')
  if (!basePath) return true
  return t.pathname === basePath || t.pathname.startsWith(`${basePath}/`)
}

/**
 * `-c` entries that pin git's HTTP connection to a vetted address, so git
 * does not resolve the name a second time. IPv6 addresses are bracketed.
 * Requires the address to pass isAddressAllowed.
 */
export function curloptResolveEntries(hostname, addresses, port = 443) {
  if (!isAcceptableHostname(hostname)) {
    throw new GuardedHttpError('invalid_url', { details: 'hostname rule' })
  }
  const ownAddresses = localInterfaceAddresses()
  const shown = addresses.map(address => {
    const canon = canonicalAddress(address)
    if (!canon || !isAddressAllowed(canon, { ownAddresses })) {
      throw new GuardedHttpError('blocked_address', { details: 'pin' })
    }
    return net.isIPv6(canon) ? `[${canon}]` : canon
  })
  return [`http.curloptResolve=${hostname}:${port}:${shown.join(',')}`]
}
