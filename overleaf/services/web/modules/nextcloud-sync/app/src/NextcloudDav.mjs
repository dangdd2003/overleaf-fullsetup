import { DOMParser } from '@xmldom/xmldom'
import SafePath from '../../../../app/src/Features/Project/SafePath.mjs'
import { normalizeServerUrl } from '../../../file-sync/app/src/AddressGuard.mjs'
import { request } from '../../../file-sync/app/src/GuardedHttpClient.mjs'

const DAV = 'DAV:'
const MAX_XML = 2 * 1024 * 1024
const MAX_FILE = 16 * 1024 * 1024
const MAX_ENTRIES = 10000
const MAX_DEPTH = 32
const PROPERTIES = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/></d:prop></d:propfind>'

function error(code, status) {
  const err = new Error(code)
  err.code = code
  if (status !== undefined) err.status = status
  return err
}

function segment(name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' ||
      /[\/\\\x00-\x1f\x7f]/.test(name) || Buffer.byteLength(name) > 255) {
    throw error('invalid_path')
  }
  return encodeURIComponent(name)
}

function pathParts(path) {
  if (typeof path !== 'string' || !path || path.length > 4096) throw error('invalid_path')
  const parts = path.split('/')
  if (parts.length > MAX_DEPTH) throw error('invalid_path')
  parts.forEach(segment)
  return parts
}

function children(node, name) {
  return Array.from(node.childNodes || []).filter(n => n.nodeType === 1 && n.namespaceURI === DAV && n.localName === name)
}

function one(node, name) {
  const found = children(node, name)
  if (found.length !== 1) throw error('invalid_dav_response')
  return found[0]
}

function etag(value) {
  if (typeof value !== 'string' || !/^"[\x21\x23-\x7e\x80-\xff]*"$/.test(value)) throw error('invalid_etag')
  return value
}

function parseMultistatus(body, target, root) {
  const text = body.toString('utf8')
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw error('invalid_dav_response')
  let invalid = false
  const doc = new DOMParser({ errorHandler: { warning: () => { invalid = true }, error: () => { invalid = true }, fatalError: () => { invalid = true } } }).parseFromString(text, 'application/xml')
  const top = doc.documentElement
  if (invalid || !top || top.namespaceURI !== DAV || top.localName !== 'multistatus') throw error('invalid_dav_response')
  const seen = new Set()
  const entries = []
  for (const response of children(top, 'response')) {
    const href = one(response, 'href').textContent
    if (!href || /[\\?#]|%2f|%5c/i.test(href)) throw error('invalid_dav_response')
    // Reject dot segments before URL normalization, including their escaped forms.
    const rawPath = href.replace(/^https:\/\/[^/]+/i, '').replace(/\/$/, '')
    let parts
    try { parts = rawPath.split('/').map(decodeURIComponent) } catch { throw error('invalid_dav_response') }
    if (parts.some(p => p === '.' || p === '..' || p.includes('/') || p.includes('\\'))) throw error('invalid_dav_response')
    let url
    try { url = new URL(href, target) } catch { throw error('invalid_dav_response') }
    if (url.origin !== root.origin || url.username || url.password || url.search || url.hash) throw error('invalid_dav_response')
    const pathname = url.pathname.replace(/\/$/, '')
    const targetPath = target.pathname.replace(/\/$/, '')
    if (pathname !== targetPath && (!pathname.startsWith(`${targetPath}/`) || pathname.slice(targetPath.length + 1).includes('/'))) throw error('invalid_dav_response')
    if (seen.has(pathname)) throw error('invalid_dav_response')
    seen.add(pathname)
    const propstats = children(response, 'propstat')
    if (!propstats.length || children(response, 'status').length) throw error('invalid_dav_response')
    let prop
    for (const ps of propstats) {
      const status = one(ps, 'status').textContent.trim()
      if (!/^HTTP\/\d(?:\.\d)? 200(?:\s|$)/.test(status)) throw error('invalid_dav_response')
      if (prop) throw error('invalid_dav_response')
      prop = one(ps, 'prop')
    }
    const type = one(prop, 'resourcetype')
    const collection = children(type, 'collection').length === 1
    const version = etag(one(prop, 'getetag').textContent.trim())
    entries.push({ pathname, kind: collection ? 'folder' : 'file', version })
  }
  if (!seen.has(target.pathname.replace(/\/$/, ''))) throw error('invalid_dav_response')
  return entries
}

/** A path-based WebDAV remote adapter. IDs are paths relative to the link root. */
export function createNextcloudDav({ serverUrl, loginName, appPassword }, folderName, signal) {
  if (typeof loginName !== 'string' || !loginName || /[:\x00-\x1f\x7f]/.test(loginName) || typeof appPassword !== 'string' || !appPassword || /[\x00-\x1f\x7f]/.test(appPassword)) throw error('invalid_credentials')
  const base = normalizeServerUrl(serverUrl, { allowPath: true })
  const root = new URL(`${base}/remote.php/dav/files/${segment(loginName)}/${segment(folderName)}`)
  const authorization = `Basic ${Buffer.from(`${loginName}:${appPassword}`).toString('base64')}`
  let known = new Map()
  const urlFor = path => new URL(`${root.href}/${pathParts(path).map(segment).join('/')}`)
  async function send(url, method, { headers = {}, body, maxBytes = MAX_XML } = {}) {
    try {
      return await request(url.href, { method, headers: { Authorization: authorization, ...headers }, body, maxBytes, signal })
    } catch (err) {
      if (err.status === 401) throw error('reconnect_required', 401)
      if (err.status === 412) throw error('remote_changed', 412)
      throw err
    }
  }
  async function stat(url, depth) {
    const res = await send(url, 'PROPFIND', { headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' }, body: PROPERTIES })
    if (res.status !== 207) throw error('invalid_dav_response', res.status)
    const entries = parseMultistatus(res.body, url, root)
    if (depth === 0 && entries.length !== 1) throw error('invalid_dav_response')
    return entries
  }
  async function listRemote() {
    const entries = new Map()
    const queue = [{ path: '', url: root, depth: 0 }]
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i]
      const found = await stat(current.url, 1)
      const self = found.find(e => e.pathname === current.url.pathname.replace(/\/$/, ''))
      if (self.kind !== 'folder') throw error('invalid_dav_response')
      for (const item of found) {
        if (item === self) continue
        let name
        try { name = decodeURIComponent(item.pathname.slice(item.pathname.lastIndexOf('/') + 1)) } catch { throw error('invalid_dav_response') }
        const path = current.path ? `${current.path}/${name}` : name
        if (entries.has(path) || entries.size >= MAX_ENTRIES) throw error('listing_limit')
        entries.set(path, { id: path, version: item.version, kind: item.kind })
        // The core skips a name that Overleaf cannot store; only its path is needed
        if (item.kind === 'folder' && SafePath.isCleanFilename(name)) {
          if (current.depth + 1 >= MAX_DEPTH) throw error('listing_limit')
          queue.push({ path, url: urlFor(path), depth: current.depth + 1 })
        }
      }
    }
    known = entries
    return { complete: true, entries }
  }
  async function ensureFolder() {
    try { await send(root, 'MKCOL') } catch (err) {
      if (err.status !== 405) throw err
    }
    const [entry] = await stat(root, 0)
    if (entry.kind !== 'folder') throw error('invalid_dav_response')
  }
  async function readRemote(id) {
    const entry = known.get(id)
    if (!entry || entry.kind !== 'file') throw error('remote_changed')
    try {
      const res = await send(urlFor(id), 'GET', { headers: { 'If-Match': etag(entry.version) }, maxBytes: MAX_FILE })
      return res.body
    } catch (err) {
      throw err.code === 'response_too_large' ? error('too_large') : err
    }
  }
  async function ensureParents(path) {
    const parts = pathParts(path)
    parts.pop()
    let parent = ''
    for (const part of parts) {
      parent = parent ? `${parent}/${part}` : part
      if (known.get(parent)?.kind === 'folder') continue
      const url = urlFor(parent)
      try { await send(url, 'MKCOL') } catch (err) {
        if (err.status !== 405) throw err
      }
      const [entry] = await stat(url, 0)
      if (entry.kind !== 'folder') throw error('remote_changed')
      known.set(parent, { id: parent, version: entry.version, kind: 'folder' })
    }
  }
  async function writeRemote(path, content, { remoteId, expectedVersion } = {}) {
    if (!Buffer.isBuffer(content)) throw error('invalid_content')
    if (content.length > MAX_FILE) throw error('too_large')
    if (remoteId != null && remoteId !== path) throw error('remote_changed')
    const target = urlFor(path)
    const condition = expectedVersion === null ? { 'If-None-Match': '*' } : { 'If-Match': etag(expectedVersion) }
    if (expectedVersion === null) await ensureParents(path)
    const res = await send(target, 'PUT', { headers: { ...condition, 'Content-Type': 'application/octet-stream' }, body: content })
    const version = etag(res.headers.etag)
    known.set(path, { id: path, version, kind: 'file' })
    return { id: path, version }
  }
  async function deleteRemote(id, { expectedVersion } = {}) {
    const entry = known.get(id)
    if (!entry || entry.kind !== 'file' || expectedVersion == null || entry.version !== expectedVersion) throw error('remote_changed')
    await send(urlFor(id), 'DELETE', { headers: { 'If-Match': etag(expectedVersion) } })
    known.delete(id)
  }
  async function moveRemote(id, newPath) {
    const entry = known.get(id)
    if (!entry || entry.kind !== 'file' || known.has(newPath)) throw error('remote_changed')
    const target = urlFor(newPath)
    await send(urlFor(id), 'MOVE', { headers: { Destination: target.href, Overwrite: 'F', 'If-Match': etag(entry.version) } })
    const [moved] = await stat(target, 0)
    if (moved.kind !== 'file' || moved.version !== entry.version) throw error('remote_changed')
    known.delete(id)
    known.set(newPath, { id: newPath, version: moved.version, kind: 'file' })
    return { id: newPath, version: moved.version }
  }
  async function probeRemote(id) {
    try { await stat(urlFor(id), 0); return { state: 'present' } } catch (err) {
      if (err.status === 404) return { state: 'gone', reason: 'not_found' }
      if (err.code === 'reconnect_required') throw err
      return { state: 'error' }
    }
  }
  async function containerAccessible() {
    try { const [entry] = await stat(root, 0); return entry.kind === 'folder' } catch (err) {
      if (err.code === 'reconnect_required') throw err
      return false
    }
  }
  // A WebDAV DELETE always takes what a folder holds, so folders are left alone
  return { keepsRemoteFolders: true, ensureFolder, listRemote, readRemote, writeRemote, deleteRemote, moveRemote, probeRemote, containerAccessible }
}
