import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import Errors from '../../../../../app/src/Features/Errors/Errors.js'
import { DropboxApiError } from '../../../../dropbox-sync/app/src/DropboxClient.mjs'
import { contentHashOfBuffer } from '../../../../dropbox-sync/app/src/DropboxContentHash.mjs'
import { createFakeDrive } from '../../../../google-drive-sync/test/unit/src/FakeDrive.mjs'

// Outer edges only: the provider HTTP or client layer, the Mongo collections,
// and the Overleaf project reads and writes. Each fake counts the requests the
// provider receives, so the tests can assert the request budget.

const sha1 = buffer => createHash('sha1').update(buffer).digest('hex')
const httpError = (status, code) => Object.assign(new Error(`HTTP ${status}`), { status, code })

// ---------------------------------------------------------------- collections

function same(a, b) {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  return a === b
}
// A unique index on an array field matches when the two arrays share a value
function sameKey(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.some(x => b.includes(x))
  return same(a, b)
}
function value(doc, key) {
  return key.split('.').reduce((o, k) => o?.[k], doc)
}
function matches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some(f => matches(doc, f))
    if (key === '$and') return cond.every(f => matches(doc, f))
    const v = value(doc, key)
    if (cond === null) return v == null
    if (cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
      return Object.entries(cond).every(([op, arg]) => {
        switch (op) {
          case '$lte': return v !== undefined && v <= arg
          case '$lt': return v !== undefined && v < arg
          case '$gt': return v !== undefined && v > arg
          case '$ne': return arg === null ? v != null : !same(v, arg)
          case '$in': return arg.some(x => same(v, x))
          case '$nin': return !arg.some(x => same(v, x))
          case '$exists': return (v !== undefined) === arg
          case '$type': return typeof v === arg
          default: throw new Error(`unsupported operator ${op}`)
        }
      })
    }
    return same(v, cond)
  })
}
function applyUpdate(doc, update) {
  for (const [k, v] of Object.entries(update.$set || {})) {
    const keys = k.split('.')
    const last = keys.pop()
    keys.reduce((o, part) => o[part], doc)[last] = v
  }
  for (const k of Object.keys(update.$unset || {})) delete doc[k]
  for (const [k, v] of Object.entries(update.$min || {})) if (doc[k] === undefined || v < doc[k]) doc[k] = v
  for (const [k, { $each, $slice }] of Object.entries(update.$push || {})) {
    doc[k] = [...(doc[k] || []), ...$each].slice($slice)
  }
}

export function fakeCollection(unique = []) {
  const docs = []
  const clone = doc => structuredClone(doc)
  const find = (filter = {}) => docs.filter(doc => matches(doc, filter))
  const duplicate = doc =>
    unique.some(
      keys =>
        keys.every(k => doc[k] !== undefined) &&
        docs.some(other => other !== doc && keys.every(k => sameKey(other[k], doc[k])))
    )
  const cursor = rows => ({
    sort: () => cursor(rows),
    limit: n => cursor(rows.slice(0, n)),
    toArray: async () => rows.map(clone),
  })
  return {
    docs,
    async findOne(filter) {
      const hit = find(filter)[0]
      return hit ? clone(hit) : null
    },
    find: filter => cursor(find(filter)),
    async insertOne(doc) {
      if (duplicate(doc)) throw Object.assign(new Error('duplicate key'), { code: 11000 })
      docs.push(clone(doc))
      return { insertedId: doc._id }
    },
    async updateOne(filter, update = {}, options = {}) {
      const hit = find(filter)[0]
      if (!hit) {
        if (!options.upsert) return { matchedCount: 0 }
        const doc = Object.fromEntries(
          Object.entries(filter).filter(([, v]) => typeof v !== 'object' || v instanceof Date)
        )
        applyUpdate(doc, { ...update, $set: { ...update.$set } })
        Object.assign(doc, update.$setOnInsert || {})
        if (duplicate(doc)) throw Object.assign(new Error('duplicate key'), { code: 11000 })
        docs.push(doc)
        return { matchedCount: 0, upsertedCount: 1 }
      }
      applyUpdate(hit, update)
      if (duplicate(hit)) throw Object.assign(new Error('duplicate key'), { code: 11000 })
      return { matchedCount: 1 }
    },
    async updateMany(filter, update) {
      const hits = find(filter)
      hits.forEach(doc => applyUpdate(doc, update))
      return { matchedCount: hits.length }
    },
    async findOneAndUpdate(filter, update) {
      const hit = find(filter)[0]
      if (!hit) return { value: null }
      applyUpdate(hit, update)
      return { value: clone(hit) }
    },
    async deleteOne(filter) {
      const i = docs.findIndex(doc => matches(doc, filter))
      if (i >= 0) docs.splice(i, 1)
      return { deletedCount: i >= 0 ? 1 : 0 }
    },
    async deleteMany(filter) {
      for (let i = docs.length - 1; i >= 0; i--) if (matches(docs[i], filter)) docs.splice(i, 1)
      return { deletedCount: 0 }
    },
    async createIndex() {},
  }
}

// ------------------------------------------------------ Overleaf project store

/**
 * The Overleaf project as the sync adapter reads and writes it. Every write
 * fires the module hooks the way Overleaf does: docModified for documents,
 * fileModified and entityDeleted for the rest, with the write's source.
 * Edits made by a user have no source.
 */
export function createOverleaf() {
  const projects = new Map()
  const blobs = new Map()
  let seq = 0
  const store = { fire: async () => {}, projects }
  const newId = () => `e${++seq}`

  const project = pid => {
    const found = projects.get(String(pid))
    if (!found) throw new Error(`no project ${pid}`)
    return found
  }
  const byRel = (p, rel, kind) =>
    [...p.entities.values()].find(e => e.rel === rel && (kind === undefined || e.kind === kind))
  const anyRel = (p, rel) => [...p.entities.values()].find(e => e.rel === rel)
  const byId = (p, id) => p.entities.get(String(id))
  const dirOf = rel => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')
  const baseOf = rel => rel.slice(rel.lastIndexOf('/') + 1)
  const pathOf = rel => `/${rel}`

  function ensureFolders(p, rel) {
    const parts = rel ? rel.split('/') : []
    for (let i = 1; i <= parts.length; i++) {
      const folder = parts.slice(0, i).join('/')
      if (!byRel(p, folder, 'folder')) {
        const entity = { id: newId(), kind: 'folder', rel: folder }
        p.entities.set(entity.id, entity)
      }
    }
  }

  function create(p, rel, kind, fields) {
    ensureFolders(p, dirOf(rel))
    const entity = { id: newId(), kind, rel, ...fields }
    p.entities.set(entity.id, entity)
    return entity
  }

  function checkPrecondition(entity, precondition, hashOf) {
    if (precondition === 'new') {
      if (entity) throw new Errors.UploadConflictError('exists')
      return
    }
    if (!entity || entity.id !== precondition?.id || hashOf(entity) !== precondition?.hash) {
      throw new Errors.UploadConflictError('changed')
    }
  }
  const docHash = e => `doc:${sha1(Buffer.from(e.lines.join('\n')))}`
  const fileHash = e => `file:${e.hash}`

  return Object.assign(store, {
    addProject(pid, name, owner) {
      const p = { id: String(pid), name, owner, entities: new Map() }
      p.entities.set('root', { id: 'root', kind: 'folder', rel: '' })
      projects.set(String(pid), p)
    },
    setName(pid, name) {
      project(pid).name = name
    },
    /** A user writes a document. Fires docModified. */
    async write(pid, rel, text) {
      const p = project(pid)
      let doc = byRel(p, rel, 'doc')
      if (!doc) doc = create(p, rel, 'doc', { lines: [], rev: 0 })
      doc.lines = text.split('\n')
      doc.rev += 1
      await store.fire('docModified', String(pid), doc.id)
    },
    /** A user uploads a binary file. Fires fileModified. */
    async addBinary(pid, rel, bytes) {
      const p = project(pid)
      const content = Buffer.from(bytes)
      const hash = sha1(content)
      blobs.set(hash, content)
      let file = byRel(p, rel, 'file')
      if (!file) file = create(p, rel, 'file', { hash })
      file.hash = hash
      await store.fire('fileModified', String(pid), file.id, pathOf(rel), undefined)
    },
    /** A user deletes an entity. Fires entityDeleted. */
    async remove(pid, rel) {
      const p = project(pid)
      const entity = byRel(p, rel)
      p.entities.delete(entity.id)
      await store.fire('entityDeleted', String(pid), pathOf(rel), entity.kind, undefined)
    },
    text(pid, rel) {
      const p = project(pid)
      const e = byRel(p, rel)
      if (!e) return undefined
      return e.kind === 'doc' ? e.lines.join('\n') : blobs.get(e.hash).toString()
    },
    /** Every file and document of the project as rel path -> text. */
    contents(pid) {
      const p = project(pid)
      return Object.fromEntries(
        [...p.entities.values()]
          .filter(e => e.kind !== 'folder')
          .map(e => [e.rel, e.kind === 'doc' ? e.lines.join('\n') : blobs.get(e.hash).toString()])
          .sort(([a], [b]) => a.localeCompare(b))
      )
    },

    // Overleaf reads and writes used by the sync adapter
    async getProject(pid) {
      const p = projects.get(String(pid))
      return p ? { owner_ref: p.owner, name: p.name } : null
    },
    async getUser() {
      return { suspended: false }
    },
    async getAllEntities(pid) {
      const p = project(pid)
      const entries = [...p.entities.values()]
      const pathFor = e => (e.rel === '' ? '/' : pathOf(e.rel))
      return {
        docs: entries.filter(e => e.kind === 'doc').map(e => ({ path: pathFor(e), doc: { _id: e.id } })),
        files: entries.filter(e => e.kind === 'file').map(e => ({ path: pathFor(e), file: { _id: e.id, hash: e.hash } })),
        folders: entries.filter(e => e.kind === 'folder').map(e => ({ path: pathFor(e), folder: { _id: e.id } })),
      }
    },
    async getDoc(pid, docId) {
      const e = byId(project(pid), docId)
      if (!e || e.kind !== 'doc') throw new Errors.NotFoundError('no doc')
      return { rev: e.rev, lines: [...e.lines] }
    },
    async getAllDocs(pid) {
      return [...project(pid).entities.values()]
        .filter(e => e.kind === 'doc')
        .map(e => ({ _id: e.id, lines: [...e.lines], rev: e.rev }))
    },
    async flushProjectToMongo() {},
    async upsertDocWithPath(pid, path, lines, source, userId, precondition) {
      const p = project(pid)
      const rel = path.slice(1)
      const doc = byRel(p, rel, 'doc')
      if (precondition === 'new') checkPrecondition(anyRel(p, rel), 'new')
      else checkPrecondition(doc, precondition, docHash)
      const target = doc ?? create(p, rel, 'doc', { lines: [], rev: 0 })
      target.lines = [...lines]
      target.rev += 1
      await store.fire('docModified', String(pid), target.id)
      return { doc: { _id: target.id, rev: target.rev } }
    },
    async upsertFileWithPath(pid, path, tempPath, linked, source, userId, precondition) {
      const p = project(pid)
      const rel = path.slice(1)
      const content = await fs.readFile(tempPath)
      const file = byRel(p, rel, 'file')
      if (precondition === 'new') checkPrecondition(anyRel(p, rel), 'new')
      else checkPrecondition(file, precondition, fileHash)
      const hash = sha1(content)
      blobs.set(hash, content)
      const target = file ?? create(p, rel, 'file', { hash })
      target.hash = hash
      await store.fire('fileModified', String(pid), target.id, path, source)
      return { file: { _id: target.id, hash } }
    },
    async deleteEntityWithPath(pid, path, source, userId, precondition) {
      const p = project(pid)
      const rel = path.slice(1)
      const entity = anyRel(p, rel)
      if (!entity) throw new Errors.NotFoundError('no entity')
      const hashOf = e => (e.kind === 'doc' ? docHash(e) : e.kind === 'file' ? fileHash(e) : 'folder')
      checkPrecondition(entity, precondition, hashOf)
      p.entities.delete(entity.id)
      await store.fire('entityDeleted', String(pid), path, entity.kind, source)
    },
    async mkdirp(pid, path) {
      const p = project(pid)
      ensureFolders(p, path.slice(1))
      return { lastFolder: byRel(p, path.slice(1), 'folder') }
    },
    async moveEntity(pid, id, folderId, kind, userId, source) {
      const p = project(pid)
      const entity = byId(p, id)
      const folder = byId(p, folderId)
      const base = baseOf(entity.rel)
      entity.rel = folder.rel ? `${folder.rel}/${base}` : base
      await store.fire('fileModified', String(pid), entity.id, pathOf(entity.rel), source)
    },
    async renameEntity(pid, id, kind, name, userId, source) {
      const p = project(pid)
      const entity = byId(p, id)
      const dir = dirOf(entity.rel)
      entity.rel = dir ? `${dir}/${name}` : name
      await store.fire('fileModified', String(pid), entity.id, pathOf(entity.rel), source)
    },
    async getType(relPath) {
      return { binary: !/\.(tex|bib|sty|cls|txt|md)$/i.test(relPath) }
    },
    async requestBlob(pid, hash) {
      const content = blobs.get(hash)
      return { stream: (async function* () { yield content })() }
    },
  })
}

// ------------------------------------------------------------ Google Drive

/**
 * FakeDrive from the Drive module, with the failures a listing can hit. The
 * root folder is cached in Mongo, so rootFolder and forgetRoot are not requests.
 */
export function createDriveCloud() {
  const drive = createFakeDrive()
  const failing = new Set()
  const client = {}
  const calls = []
  for (const name of ['startPageToken', 'listChanges', 'listChildren', 'getFile', 'findFolders', 'createFolder', 'createFile', 'updateFile', 'patchFile', 'download']) {
    client[name] = async (...args) => {
      calls.push(name)
      if (failing.has(name)) {
        failing.delete(name)
        drive.counts[name] = (drive.counts[name] ?? 0) + 1
        throw httpError(503)
      }
      return drive[name](...args)
    }
  }
  client.rootFolder = () => drive.rootFolder()
  client.forgetRoot = () => drive.forgetRoot()
  client.knownRootFolder = () => drive.knownRootFolder()

  const folderId = async name => (await drive.findFolders(name, 'overleaf'))[0]?.id
  async function childrenOf(parent) {
    return drive.listChildren([parent])
  }
  async function findChild(parent, name) {
    return (await childrenOf(parent)).find(f => f.name === name)
  }
  async function ensureFolder(name) {
    return (await folderId(name)) ?? drive.userAdd(name, 'overleaf', { folder: true })
  }
  async function resolve(folder, rel) {
    const parts = rel.split('/')
    let parent = await ensureFolder(folder)
    for (const dir of parts.slice(0, -1)) {
      parent = (await findChild(parent, dir))?.id ?? drive.userAdd(dir, parent, { folder: true })
    }
    return { parent, name: parts.at(-1) }
  }
  async function fileIdOf(folder, rel) {
    const { parent, name } = await resolve(folder, rel)
    return (await findChild(parent, name))?.id
  }
  async function walk(id, prefix, out) {
    for (const child of await childrenOf(id)) {
      const rel = prefix ? `${prefix}/${child.name}` : child.name
      if (child.mimeType === 'application/vnd.google-apps.folder') await walk(child.id, rel, out)
      else out[rel] = drive.content(child.id)
    }
    return out
  }

  return {
    name: 'google-drive',
    client,
    requests: () =>
      Object.entries(drive.counts)
        .filter(([name]) => !['rootFolder', 'forgetRoot'].includes(name))
        .reduce((sum, [, n]) => sum + n, 0),
    calls,
    resetCounts: () => {
      calls.length = 0
      drive.reset()
    },
    failListing() {
      failing.add('listChanges')
      failing.add('listChildren')
    },
    clearFailures: () => failing.clear(),
    async put(folder, rel, text) {
      const { parent, name } = await resolve(folder, rel)
      const existing = await findChild(parent, name)
      if (existing) drive.userEdit(existing.id, text)
      else drive.userAdd(name, parent, { content: text })
    },
    async remove(folder, rel) {
      drive.userTrash(await fileIdOf(folder, rel))
    },
    async rename(folder, newName) {
      drive.userRename(await folderId(folder), newName)
    },
    async moveTo(folder, rel, toFolder) {
      const id = await fileIdOf(folder, rel)
      const { parent } = await resolve(toFolder, rel)
      drive.userMove(id, parent)
    },
    async renameFile(folder, rel, name) {
      drive.userRename(await fileIdOf(folder, rel), name)
    },
    async trash(folder) {
      drive.userTrash(await folderId(folder))
    },
    async makeFolder(folder) {
      await ensureFolder(folder)
    },
    async hasFolder(folder) {
      return Boolean(await folderId(folder))
    },
    async tree(folder) {
      const id = await folderId(folder)
      return id ? walk(id, '', {}) : null
    },
  }
}

// ------------------------------------------------------------------ Dropbox

/**
 * The Dropbox app folder. Moving a file gives it a new revision, as Dropbox
 * does. A list_folder/continue reply shows deletions by path.
 */
export function createDropboxCloud() {
  const entries = new Map() // lower path -> entry
  const log = [] // { seq, key, display, deleted }
  const revs = new Map() // rev -> content
  const failing = new Set()
  let seq = 0
  let nextId = 1
  let nextRev = 1
  const counts = { requests: 0 }
  const calls = []

  const keyOf = path => path.toLowerCase()
  const publish = e => {
    const { content: _content, ...rest } = e
    return structuredClone(rest)
  }
  const note = (key, display, deleted) => {
    seq += 1
    log.push({ seq, key, display, deleted })
  }
  function addEntry(display, tag, content) {
    const key = keyOf(display)
    const entry = {
      '.tag': tag,
      id: `id:${nextId++}`,
      name: display.split('/').pop(),
      path_display: display,
      path_lower: key,
    }
    if (tag === 'file') setRev(entry, content)
    entries.set(key, entry)
    note(key, display, false)
    return entry
  }
  function setRev(entry, content) {
    entry.rev = `r${nextRev++}`
    entry.content_hash = contentHashOfBuffer(content)
    revs.set(entry.rev, content)
  }
  function ensureParents(path) {
    const parts = path.split('/').filter(Boolean)
    let current = ''
    for (const part of parts.slice(0, -1)) {
      current += `/${part}`
      if (!entries.has(keyOf(current))) addEntry(current, 'folder')
    }
  }
  function write(path, content) {
    ensureParents(path)
    const current = entries.get(keyOf(path))
    if (current) {
      setRev(current, content)
      note(current.path_lower, current.path_display, false)
    } else {
      addEntry(path, 'file', content)
    }
  }
  function removeTree(path) {
    for (const [key, e] of [...entries]) {
      if (key === keyOf(path) || key.startsWith(`${keyOf(path)}/`)) {
        entries.delete(key)
        note(key, e.path_display, true)
      }
    }
  }
  function moveTree(from, to) {
    const sourceLength = entries.get(keyOf(from)).path_display.length
    const moving = [...entries.values()].filter(
      e => e.path_lower === keyOf(from) || e.path_lower.startsWith(`${keyOf(from)}/`)
    )
    ensureParents(to)
    for (const e of moving) {
      const display = to + e.path_display.slice(sourceLength)
      entries.delete(e.path_lower)
      note(e.path_lower, e.path_display, true)
      const content = e['.tag'] === 'file' ? revs.get(e.rev) : null
      e.path_display = display
      e.path_lower = keyOf(display)
      e.name = display.split('/').pop()
      if (content) setRev(e, content)
      entries.set(e.path_lower, e)
      note(e.path_lower, display, false)
    }
  }
  function under(root) {
    const r = keyOf(root)
    return [...entries.values()].filter(e => e.path_lower.startsWith(`${r}/`))
  }
  const cursorOf = () => `c${seq}`

  function req(name) {
    counts.requests += 1
    calls.push(name)
    if (failing.has(name)) {
      failing.delete(name)
      throw Object.assign(new Error('HTTP 503'), { status: 503 })
    }
  }
  const notFound = () => new DropboxApiError('not_found', { status: 409, tags: ['path', 'not_found'] })

  const client = {
    async getMetadata(pathOrId) {
      req('getMetadata')
      const e = pathOrId.startsWith('id:')
        ? [...entries.values()].find(x => x.id === pathOrId)
        : entries.get(keyOf(pathOrId))
      if (!e) throw notFound()
      return publish(e)
    },
    async listFolder(root) {
      req('listFolder')
      return { entries: under(root).map(publish), cursor: cursorOf(), has_more: false }
    },
    async listFolderContinue(cursor) {
      req('listFolderContinue')
      const from = Number(cursor.slice(1))
      const latest = new Map()
      for (const change of log) if (change.seq > from) latest.set(change.key, change)
      const out = [...latest].map(([key, change]) => {
        const e = entries.get(key)
        return e ? publish(e) : { '.tag': 'deleted', path_lower: key, path_display: change.display }
      })
      return { entries: out, cursor: cursorOf(), has_more: false }
    },
    async getLatestCursor() {
      req('getLatestCursor')
      return { cursor: cursorOf() }
    },
    async downloadToFile({ rev }, destPath) {
      req('downloadToFile')
      if (!revs.has(rev)) throw notFound()
      await fs.writeFile(destPath, revs.get(rev))
    },
    async uploadFile({ localPath, path, mode }) {
      req('uploadFile')
      const content = await fs.readFile(localPath)
      const current = entries.get(keyOf(path))
      if (mode === 'add' ? current : !current || current.rev !== mode.update) {
        throw Object.assign(new Error('upload conflict'), { code: 'upload_conflict' })
      }
      write(path, content)
      return publish(entries.get(keyOf(path)))
    },
    async deleteFile(idOrPath, parentRev) {
      req('deleteFile')
      const e = idOrPath.startsWith('id:')
        ? [...entries.values()].find(x => x.id === idOrPath)
        : entries.get(keyOf(idOrPath))
      if (!e) throw new DropboxApiError('not_found', { status: 409, tags: ['path_lookup', 'not_found'] })
      if (parentRev && e.rev !== parentRev) {
        throw new DropboxApiError('conflict', { status: 409, tags: ['path_lookup', 'conflict'] })
      }
      removeTree(e.path_display)
      return { metadata: publish(e) }
    },
    async moveFile(from, to) {
      req('moveFile')
      const source = from.startsWith('id:')
        ? [...entries.values()].find(x => x.id === from)
        : entries.get(keyOf(from))
      if (!source) throw new DropboxApiError('not_found', { status: 409, tags: ['from_lookup', 'not_found'] })
      if (entries.has(keyOf(to))) throw new DropboxApiError('conflict', { status: 409, tags: ['to', 'conflict'] })
      moveTree(source.path_display, to)
      return { metadata: publish(entries.get(keyOf(to))) }
    },
    async createFolder(path) {
      req('createFolder')
      if (entries.has(keyOf(path))) throw new DropboxApiError('conflict', { status: 409, tags: ['path', 'conflict'] })
      ensureParents(path)
      return { metadata: publish(addEntry(path, 'folder')) }
    },
  }

  const folderPath = name => `/${name}`
  return {
    name: 'dropbox',
    client,
    requests: () => counts.requests,
    calls,
    resetCounts: () => {
      counts.requests = 0
      calls.length = 0
    },
    failListing() {
      failing.add('listFolderContinue')
    },
    clearFailures: () => failing.clear(),
    put: async (folder, rel, text) => write(`${folderPath(folder)}/${rel}`, Buffer.from(text)),
    remove: async (folder, rel) => removeTree(`${folderPath(folder)}/${rel}`),
    rename: async (folder, newName) => moveTree(folderPath(folder), folderPath(newName)),
    moveTo: async (folder, rel, toFolder) =>
      moveTree(`${folderPath(folder)}/${rel}`, `${folderPath(toFolder)}/${rel}`),
    renameFile: async (folder, rel, name) =>
      moveTree(`${folderPath(folder)}/${rel}`, `${folderPath(folder)}/${name}`),
    trash: async folder => removeTree(folderPath(folder)),
    makeFolder: async folder => {
      if (!entries.has(keyOf(folderPath(folder)))) addEntry(folderPath(folder), 'folder')
    },
    hasFolder: async folder => entries.get(keyOf(folderPath(folder)))?.['.tag'] === 'folder',
    tree: async folder => {
      const root = keyOf(folderPath(folder))
      if (!entries.has(root)) return null
      const files = {}
      for (const e of under(folderPath(folder))) {
        if (e['.tag'] === 'file') files[e.path_display.slice(folderPath(folder).length + 1)] = revs.get(e.rev).toString()
      }
      return files
    },
  }
}

// ---------------------------------------------------------------- Nextcloud

/**
 * A WebDAV server for one Nextcloud user. A folder's ETag changes whenever
 * anything below it changes, up to the root. MOVE keeps file ids and ETags.
 */
export function createNextcloudCloud({ user = 'alice' } = {}) {
  const home = `/remote.php/dav/files/${user}`
  const nodes = new Map() // rel -> { kind, id, etag, content }
  const failing = new Set()
  const counts = { requests: 0 }
  const calls = []
  let etagSeq = 0
  let idSeq = 100
  const newEtag = () => `"e${++etagSeq}"`
  const parentOf = rel => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')
  const kidsOf = rel => [...nodes.keys()].filter(k => parentOf(k) === rel)
  const subtree = rel => [...nodes.keys()].filter(k => k === rel || k.startsWith(`${rel}/`))
  function bump(rel) {
    for (let p = parentOf(rel); p; p = parentOf(p)) nodes.get(p).etag = newEtag()
  }
  function mkFolder(rel) {
    nodes.set(rel, { kind: 'folder', id: idSeq++, etag: newEtag() })
    bump(rel)
  }
  function mkFile(rel, content) {
    const cur = nodes.get(rel)
    if (cur) Object.assign(cur, { content, etag: newEtag() })
    else nodes.set(rel, { kind: 'file', id: idSeq++, etag: newEtag(), content })
    bump(rel)
  }
  function ensureFolders(rel) {
    const parts = rel.split('/')
    for (let i = 1; i < parts.length; i++) {
      const p = parts.slice(0, i).join('/')
      if (!nodes.has(p)) mkFolder(p)
    }
  }
  function moveNode(from, to) {
    for (const k of subtree(from)) {
      const node = nodes.get(k)
      nodes.delete(k)
      nodes.set(to + k.slice(from.length), node)
    }
    if (nodes.get(to).kind === 'folder') nodes.get(to).etag = newEtag()
    bump(from)
    bump(to)
  }

  const reply = (status, headers = {}, body = Buffer.alloc(0)) => ({ status, headers, body })
  const href = (rel, node) =>
    `${home}/${rel.split('/').map(encodeURIComponent).join('/')}${node.kind === 'folder' ? '/' : ''}`
  function multistatus(items) {
    const responses = items
      .map(
        ([rel, node]) =>
          `<d:response><d:href>${href(rel, node)}</d:href><d:propstat><d:prop><d:resourcetype>${
            node.kind === 'folder' ? '<d:collection/>' : ''
          }</d:resourcetype><d:getetag>${node.etag}</d:getetag><oc:fileid>${node.id}</oc:fileid></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
      )
      .join('')
    return Buffer.from(
      `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${responses}</d:multistatus>`
    )
  }
  const checkMatch = (headers, node) => {
    if (headers['If-Match'] !== undefined && headers['If-Match'] !== node.etag) throw httpError(412)
  }

  async function request(url, { method = 'GET', headers = {}, body } = {}) {
    counts.requests += 1
    counts[method] = (counts[method] ?? 0) + 1
    calls.push(`${method} ${decodeURIComponent(new URL(url).pathname).split('/').slice(5).join('/')}`)
    if (failing.has(method)) {
      failing.delete(method)
      throw httpError(503)
    }
    const u = new URL(url)
    if (u.pathname === '/ocs/v2.php/cloud/user') {
      return reply(200, {}, Buffer.from(JSON.stringify({ ocs: { data: { id: user } } })))
    }
    if (u.pathname === '/ocs/v2.php/core/apppassword') return reply(200)
    if (!u.pathname.startsWith(`${home}/`)) throw httpError(404)
    const rel = decodeURIComponent(u.pathname.slice(home.length + 1)).replace(/\/+$/, '')
    const node = nodes.get(rel)
    switch (method) {
      case 'PROPFIND': {
        if (!node) throw httpError(404)
        const items = [[rel, node]]
        if (headers.Depth === '1' && node.kind === 'folder') {
          for (const k of kidsOf(rel)) items.push([k, nodes.get(k)])
        }
        return reply(207, {}, multistatus(items))
      }
      case 'GET': {
        if (!node || node.kind !== 'file') throw httpError(404)
        checkMatch(headers, node)
        return reply(200, { etag: node.etag }, node.content)
      }
      case 'PUT': {
        const parent = parentOf(rel)
        if (parent && nodes.get(parent)?.kind !== 'folder') throw httpError(409)
        if (headers['If-None-Match'] === '*' && node) throw httpError(412)
        if (!node && headers['If-Match'] !== undefined) throw httpError(412)
        if (node) checkMatch(headers, node)
        mkFile(rel, Buffer.from(body))
        return reply(node ? 204 : 201, { etag: nodes.get(rel).etag })
      }
      case 'MKCOL': {
        if (node) throw httpError(405)
        if (parentOf(rel) && nodes.get(parentOf(rel))?.kind !== 'folder') throw httpError(409)
        mkFolder(rel)
        return reply(201)
      }
      case 'DELETE': {
        if (!node) throw httpError(404)
        checkMatch(headers, node)
        for (const k of subtree(rel)) nodes.delete(k)
        bump(rel)
        return reply(204)
      }
      case 'MOVE': {
        if (!node) throw httpError(404)
        checkMatch(headers, node)
        const to = decodeURIComponent(new URL(headers.Destination).pathname.slice(home.length + 1)).replace(/\/+$/, '')
        if (nodes.has(to) && headers.Overwrite === 'F') throw httpError(412)
        if (parentOf(to) && nodes.get(parentOf(to))?.kind !== 'folder') throw httpError(409)
        moveNode(rel, to)
        return reply(201)
      }
      default:
        throw httpError(405)
    }
  }

  const walkFiles = (folder, out) => {
    for (const [k, node] of nodes) {
      if (node.kind === 'file' && k.startsWith(`Overleaf/${folder}/`)) out[k.slice(`Overleaf/${folder}/`.length)] = node.content.toString()
    }
    return out
  }
  const folderRel = name => `Overleaf/${name}`

  return {
    name: 'nextcloud',
    client: { request },
    requests: () => counts.requests,
    calls,
    resetCounts: () => {
      counts.requests = 0
      calls.length = 0
    },
    failListing() {
      failing.add('PROPFIND')
    },
    clearFailures: () => failing.clear(),
    put: async (folder, rel, text) => {
      ensureFolders(`${folderRel(folder)}/${rel}`)
      mkFile(`${folderRel(folder)}/${rel}`, Buffer.from(text))
    },
    remove: async (folder, rel) => {
      for (const k of subtree(`${folderRel(folder)}/${rel}`)) nodes.delete(k)
      bump(`${folderRel(folder)}/${rel}`)
    },
    rename: async (folder, newName) => moveNode(folderRel(folder), folderRel(newName)),
    moveTo: async (folder, rel, toFolder) => {
      ensureFolders(`${folderRel(toFolder)}/${rel}`)
      moveNode(`${folderRel(folder)}/${rel}`, `${folderRel(toFolder)}/${rel}`)
    },
    renameFile: async (folder, rel, name) => moveNode(`${folderRel(folder)}/${rel}`, `${folderRel(folder)}/${name}`),
    trash: async folder => {
      for (const k of subtree(folderRel(folder))) nodes.delete(k)
      bump(folderRel(folder))
    },
    makeFolder: async folder => {
      if (!nodes.has('Overleaf')) mkFolder('Overleaf')
      if (!nodes.has(folderRel(folder))) mkFolder(folderRel(folder))
    },
    hasFolder: async folder => nodes.get(folderRel(folder))?.kind === 'folder',
    tree: async folder => (nodes.has(folderRel(folder)) ? walkFiles(folder, {}) : null),
    seedRootFolder: () => {
      if (!nodes.has('Overleaf')) mkFolder('Overleaf')
    },
  }
}
