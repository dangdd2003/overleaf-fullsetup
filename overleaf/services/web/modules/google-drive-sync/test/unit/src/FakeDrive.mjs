import crypto from 'node:crypto'

// In-memory stand-in for the Drive client methods the adapter and account use.
// Every API method counts one request under its name. Changes made with the
// user* helpers appear in the change feed, as edits in Drive do.

export const FOLDER = 'application/vnd.google-apps.folder'
const QUERY_LIMIT = 2048

const md5 = buffer => crypto.createHash('md5').update(buffer).digest('hex')

function httpError(status, code) {
  return Object.assign(new Error(`HTTP ${status}`), { status, code })
}

function parseToken(token) {
  const start = /^tok-(\d+)$/.exec(token ?? '')
  if (start) return { from: Number(start[1]), offset: 0 }
  const page = /^pg-(\d+)-(\d+)$/.exec(token ?? '')
  if (page) return { from: Number(page[1]), offset: Number(page[2]) }
  throw httpError(400, 'invalid')
}

export function createFakeDrive({ pageSize = 1000 } = {}) {
  const files = new Map()
  const log = []
  const counts = {}
  let seq = 0
  let created = 0
  let tokenFloor = 0
  let onListChildren = null

  const count = name => {
    counts[name] = (counts[name] ?? 0) + 1
  }
  const touch = (id, removed = false) => {
    seq++
    log.push({ seq, id, removed })
  }
  const view = file => ({
    id: file.id,
    name: file.name,
    parents: [...file.parents],
    mimeType: file.mimeType,
    trashed: file.trashed,
    createdTime: file.createdTime,
    ...(file.mimeType === FOLDER || file.native
      ? {}
      : { md5Checksum: md5(file.content) }),
  })

  function add({
    id,
    name,
    parent,
    folder = false,
    content = '',
    native = false,
    mimeType,
  }) {
    created++
    const fileId = id ?? `f${created}`
    files.set(fileId, {
      id: fileId,
      name,
      parents: parent ? [parent] : [],
      mimeType:
        mimeType ?? (folder ? FOLDER : native ? 'application/vnd.google-apps.document' : 'text/plain'),
      trashed: false,
      content: Buffer.from(content),
      native,
      createdTime: new Date(Date.UTC(2026, 0, 1) + created * 1000).toISOString(),
    })
    touch(fileId)
    return fileId
  }

  add({ id: 'root', name: 'My Drive', folder: true })
  add({ id: 'overleaf', name: 'Overleaf', parent: 'root', folder: true })

  const api = {
    counts,
    total: () => Object.values(counts).reduce((sum, n) => sum + n, 0),
    reset: () => {
      for (const key of Object.keys(counts)) delete counts[key]
    },
    /** Makes every token older than now invalid, as Drive does after a while. */
    expireTokens: () => {
      tokenFloor = seq + 1
    },
    /** Runs once, the first time the adapter lists folder children. */
    onceOnListChildren: fn => {
      onListChildren = fn
    },

    // User actions, not counted as requests
    userAdd: (name, parent, options = {}) => add({ name, parent, ...options }),
    userEdit(id, content) {
      const file = files.get(id)
      file.content = Buffer.from(content)
      touch(id)
    },
    userMove(id, parent) {
      files.get(id).parents = [parent]
      touch(id)
    },
    userRename(id, name) {
      files.get(id).name = name
      touch(id)
    },
    userTrash(id) {
      files.get(id).trashed = true
      touch(id)
    },
    userDelete(id) {
      files.delete(id)
      touch(id, true)
    },
    content: id => files.get(id)?.content.toString(),
    fileCount: () => files.size,
    get: id => (files.get(id) ? view(files.get(id)) : null),

    // The client's methods
    async startPageToken() {
      count('startPageToken')
      return `tok-${seq}`
    },

    async listChanges(pageToken) {
      count('listChanges')
      const { from, offset } = parseToken(pageToken)
      if (from < tokenFloor || from > seq) throw httpError(400, 'invalid')
      const list = log.filter(entry => entry.seq > from)
      const page = list.slice(offset, offset + pageSize)
      const more = offset + pageSize < list.length
      return {
        changes: page.map(entry => {
          const file = files.get(entry.id)
          return {
            fileId: entry.id,
            removed: !file,
            ...(file ? { file: view(file) } : {}),
          }
        }),
        nextPageToken: more ? `pg-${from}-${offset + pageSize}` : null,
        newStartPageToken: more ? null : `tok-${seq}`,
      }
    },

    async listChildren(parentIds) {
      count('listChildren')
      const query = parentIds.map(id => `'${id}' in parents`).join(' or ')
      if (query.length > QUERY_LIMIT) throw httpError(400, 'queryTooLong')
      if (onListChildren) {
        const hook = onListChildren
        onListChildren = null
        hook()
      }
      return [...files.values()]
        .filter(file => !file.trashed && file.parents.some(p => parentIds.includes(p)))
        .map(view)
    },

    async getFile(id) {
      count('getFile')
      const file = files.get(id)
      if (!file) throw httpError(404, 'notFound')
      return view(file)
    },

    async findFolders(name, parentId) {
      count('findFolders')
      return [...files.values()]
        .filter(
          file =>
            file.mimeType === FOLDER &&
            file.name === name &&
            !file.trashed &&
            file.parents.includes(parentId)
        )
        .sort((a, b) => a.createdTime.localeCompare(b.createdTime))
        .map(view)
    },

    async createFolder(name, parentId) {
      count('createFolder')
      return view(files.get(add({ name, parent: parentId, folder: true })))
    },

    async createFile(name, parentId, buffer) {
      count('createFile')
      return view(files.get(add({ name, parent: parentId, content: buffer })))
    },

    async updateFile(id, buffer) {
      count('updateFile')
      const file = files.get(id)
      if (!file || file.trashed) throw httpError(404, 'notFound')
      file.content = Buffer.from(buffer)
      touch(id)
      return view(file)
    },

    async patchFile(id, body, { addParents, removeParents } = {}) {
      count('patchFile')
      const file = files.get(id)
      if (!file) throw httpError(404, 'notFound')
      if (removeParents) {
        const drop = removeParents.split(',')
        file.parents = file.parents.filter(p => !drop.includes(p))
      }
      if (addParents && !file.parents.includes(addParents)) {
        file.parents.push(addParents)
      }
      if (body.name !== undefined) file.name = body.name
      if (body.trashed) file.trashed = true
      touch(id)
      return view(file)
    },

    async download(id, maxBytes) {
      count('download')
      const file = files.get(id)
      if (!file) throw httpError(404, 'notFound')
      if (file.content.length > maxBytes) throw httpError(413, 'too_large')
      return Buffer.from(file.content)
    },

    async rootFolder() {
      count('rootFolder')
      return 'overleaf'
    },

    async forgetRoot() {
      count('forgetRoot')
    },

    knownRootFolder: async () => 'overleaf',
  }
  return api
}
