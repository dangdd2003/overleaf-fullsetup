import { DOMParser } from '@xmldom/xmldom'
import Settings from '@overleaf/settings'
import SafePath from '../../../../app/src/Features/Project/SafePath.mjs'
import { normalizeServerUrl } from '../../../file-sync/app/src/AddressGuard.mjs'
import { request } from '../../../file-sync/app/src/GuardedHttpClient.mjs'

const DAV = 'DAV:'
const MAX_XML = 2 * 1024 * 1024
// A large file needs more time than the client allows by default
const TRANSFER_TIMEOUTS = { timeoutMs: 120_000, idleTimeoutMs: 60_000 }
const MAX_ENTRIES = 10000
const MAX_DEPTH = 32
const OC = 'http://owncloud.org/ns'
const PROPERTIES = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><d:resourcetype/><d:getetag/><oc:fileid/></d:prop></d:propfind>'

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

// Servers escape other characters than encodeURIComponent does, and in lower
// case, so paths are only compared decoded
function decodedPath(url) {
  try { return decodeURIComponent(url.pathname).replace(/\/$/, '') } catch { throw error('invalid_dav_response') }
}

function parseMultistatus(body, target, root) {
  const text = body.toString('utf8')
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw error('invalid_dav_response')
  let invalid = false
  const doc = new DOMParser({ errorHandler: { warning: () => { invalid = true }, error: () => { invalid = true }, fatalError: () => { invalid = true } } }).parseFromString(text, 'application/xml')
  const top = doc.documentElement
  if (invalid || !top || top.namespaceURI !== DAV || top.localName !== 'multistatus') throw error('invalid_dav_response')
  const targetPath = decodedPath(target)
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
    const pathname = decodedPath(url)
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
    // Not every server sends the Nextcloud file id
    const fileId = Array.from(prop.childNodes).find(n => n.nodeType === 1 && n.namespaceURI === OC && n.localName === 'fileid')?.textContent.trim() || null
    entries.push({ pathname, kind: collection ? 'folder' : 'file', version, fileId })
  }
  if (!seen.has(targetPath)) throw error('invalid_dav_response')
  return entries
}

/** A path-based WebDAV remote adapter. IDs are paths relative to the linked folder. */
export function createNextcloudDav(session, { folder: folderName, folderId, checkpoint = {}, full = false, signal }) {
  const { serverUrl, loginName, appPassword, userId } = session
  const maxFile = Settings.maxUploadSize
  if (typeof loginName !== 'string' || !loginName || /[:\x00-\x1f\x7f]/.test(loginName) || typeof appPassword !== 'string' || !appPassword || /[\x00-\x1f\x7f]/.test(appPassword)) throw error('invalid_credentials')
  const base = normalizeServerUrl(serverUrl, { allowPath: true })
  const home = `${base}/remote.php/dav/files/${segment(userId)}`
  const homeUrl = path => new URL(`${home}/${pathParts(path).map(segment).join('/')}`)
  let root = homeUrl(folderName)
  const authorization = `Basic ${Buffer.from(`${loginName}:${appPassword}`).toString('base64')}`
  // The entries of the last complete listing, as [path, {kind, version}]. Only
  // ETags read from the server are kept, so own writes never add to it.
  // A manual sync (full) walks every folder and ignores the ETag shortcut
  const reusable = new Map(!full && Array.isArray(checkpoint.tree) ? checkpoint.tree : [])
  let listed = null
  let known = new Map()
  const urlFor = path => new URL(`${root.href}/${pathParts(path).map(segment).join('/')}`)
  async function send(url, method, { headers = {}, body, maxBytes = MAX_XML, ...timeouts } = {}) {
    try {
      return await request(url.href, { method, headers: { Authorization: authorization, ...headers }, body, maxBytes, signal, ...timeouts })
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
  // Nextcloud sets a folder's ETag to a new value when anything below it changes,
  // so a folder whose ETag is unchanged keeps its stored subtree without a request.
  // Changes made outside Nextcloud (external storage) do not change ETags.
  function reuseSubtree(path, entries) {
    const prefix = path ? `${path}/` : ''
    for (const [key, entry] of reusable) {
      if (key === path || !key.startsWith(prefix)) continue
      if (entries.size >= MAX_ENTRIES) throw error('listing_limit')
      entries.set(key, { id: key, version: entry.version, kind: entry.kind })
    }
  }
  async function listRemote() {
    let rootFound
    try { rootFound = await stat(root, 1) } catch (err) {
      throw err.status === 404 ? error('folder_missing') : err
    }
    const rootSelf = rootFound.find(e => e.pathname === decodedPath(root))
    if (rootSelf.kind !== 'folder') throw error('invalid_dav_response')
    const entries = new Map()
    const unchanged = reusable.get('')?.version === rootSelf.version
    const queue = [{ path: '', url: root, found: rootFound, depth: 0 }]
    if (unchanged) {
      reuseSubtree('', entries)
      queue.length = 0
    }
    for (let i = 0; i < queue.length; i++) {
      const { path, url, found, depth } = queue[i]
      for (const item of found) {
        if (item.pathname === decodedPath(url)) continue
        const name = item.pathname.slice(item.pathname.lastIndexOf('/') + 1)
        const childPath = path ? `${path}/${name}` : name
        if (entries.has(childPath) || entries.size >= MAX_ENTRIES) throw error('listing_limit')
        entries.set(childPath, { id: childPath, version: item.version, kind: item.kind })
        // The core skips a name that Overleaf cannot store; only its path is needed
        if (item.kind !== 'folder' || !SafePath.isCleanFilename(name)) continue
        if (depth + 1 >= MAX_DEPTH) throw error('listing_limit')
        const old = reusable.get(childPath)
        if (old?.kind === 'folder' && old.version === item.version) {
          reuseSubtree(childPath, entries)
        } else {
          const childUrl = urlFor(childPath)
          queue.push({ path: childPath, url: childUrl, found: await stat(childUrl, 1), depth: depth + 1 })
        }
      }
    }
    listed = new Map([['', { kind: 'folder', version: rootSelf.version }], ...[...entries].map(([p, e]) => [p, { kind: e.kind, version: e.version }])])
    known = entries
    return { complete: true, listingProvesDeletion: true, entries }
  }
  async function makeFolders(parts) {
    for (let i = 1; i <= parts.length; i++) {
      try { await send(homeUrl(parts.slice(0, i).join('/')), 'MKCOL') } catch (err) {
        if (err.status !== 405) throw err
      }
    }
  }
  async function statOrNull(url) {
    try { return (await stat(url, 0))[0] } catch (err) {
      if (err.status === 404) return null
      throw err
    }
  }
  async function ensureFolder() {
    await makeFolders(pathParts(folderName))
    const entry = await statOrNull(root)
    if (entry?.kind !== 'folder') throw error('invalid_dav_response')
    return { id: entry.fileId }
  }
  async function folderMissing() {
    return (await statOrNull(root)) === null
  }
  /** Any other failure can hide a finished move, so the caller has to resume it. */
  async function moveFolder(newFolder, { resume = false } = {}) {
    const target = homeUrl(newFolder)
    await makeFolders(pathParts(newFolder).slice(0, -1))
    let status = 'moved'
    try {
      await send(root, 'MOVE', { headers: { Destination: target.href, Overwrite: 'F' }, ...TRANSFER_TIMEOUTS })
    } catch (err) {
      if (err.status !== 404 && err.status !== 412) throw err
      // Servers may check the target first, so a 412 does not prove that the
      // folder is still there
      if (!(await folderMissing())) {
        if (err.status === 404) throw err
        return { status: 'taken' }
      }
      const arrived = resume ? await statOrNull(target) : null
      if (arrived?.kind !== 'folder') return { status: 'missing' }
      // The file id tells the folder apart from another one at the target
      status = folderId != null && arrived.fileId === folderId ? 'moved' : 'adopted'
    }
    root = target
    folderName = newFolder
    return { status }
  }
  async function readRemote(id) {
    const entry = known.get(id)
    if (!entry || entry.kind !== 'file') throw error('remote_changed')
    try {
      const res = await send(urlFor(id), 'GET', { headers: { 'If-Match': etag(entry.version) }, maxBytes: maxFile, ...TRANSFER_TIMEOUTS })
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
    if (content.length > maxFile) throw error('too_large')
    if (remoteId != null && remoteId !== path) throw error('remote_changed')
    const target = urlFor(path)
    const condition = expectedVersion === null ? { 'If-None-Match': '*' } : { 'If-Match': etag(expectedVersion) }
    if (expectedVersion === null) await ensureParents(path)
    const res = await send(target, 'PUT', { headers: { ...condition, 'Content-Type': 'application/octet-stream' }, body: content, ...TRANSFER_TIMEOUTS })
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
    await ensureParents(newPath)
    const reply = await send(urlFor(id), 'MOVE', { headers: { Destination: target.href, Overwrite: 'F', 'If-Match': etag(entry.version) } })
    // The reply's ETag, when sent, is the moved file's; otherwise it is read
    let version = reply.headers?.etag
    if (version) {
      etag(version)
    } else {
      const [moved] = await stat(target, 0)
      if (moved.kind !== 'file') throw error('remote_changed')
      version = moved.version
    }
    if (version !== entry.version) throw error('remote_changed')
    known.delete(id)
    known.set(newPath, { id: newPath, version, kind: 'file' })
    return { id: newPath, version }
  }
  // Answered from the complete listing, which is what listingProvesDeletion says
  async function probeRemote(id) {
    return known.has(id) ? { state: 'present' } : { state: 'gone', reason: 'not_found' }
  }
  async function containerAccessible() {
    try {
      return (await statOrNull(root))?.kind === 'folder'
    } catch (err) {
      if (err.code === 'reconnect_required') throw err
      return false
    }
  }
  // The Overleaf folder of an account: its project folders, for account checks
  async function listChildFolders() {
    let found
    try { found = await stat(root, 1) } catch (err) {
      if (err.status === 404) return []
      throw err
    }
    const self = decodedPath(root)
    return found
      .filter(e => e.pathname !== self && e.kind === 'folder' && e.fileId)
      .map(e => ({ id: e.fileId, name: e.pathname.slice(e.pathname.lastIndexOf('/') + 1), version: e.version }))
  }
  return {
    // A WebDAV DELETE always takes what a folder holds, so folders are left alone
    keepsRemoteFolders: true,
    listingProvesDeletion: true,
    ensureFolder,
    folderMissing,
    moveFolder,
    listRemote,
    readRemote,
    writeRemote,
    deleteRemote,
    moveRemote,
    probeRemote,
    containerAccessible,
    listChildFolders,
    checkpoint: () => ({ tree: [...(listed ?? reusable)] }),
  }
}
