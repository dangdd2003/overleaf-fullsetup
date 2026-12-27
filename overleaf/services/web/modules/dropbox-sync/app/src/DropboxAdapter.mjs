import fs from 'node:fs/promises'
import Settings from '@overleaf/settings'
import os from 'node:os'
import path from 'node:path'
import { createClientForUser } from './DropboxCredentialsManager.mjs'
import { contentHashOfBuffer } from './DropboxContentHash.mjs'
import { findCaseCollisions } from './DropboxPaths.mjs'

function changed() {
  return Object.assign(new Error('Dropbox file changed'), {
    code: 'remote_changed',
  })
}

function folderGone() {
  return Object.assign(new Error('Dropbox folder is missing'), {
    code: 'folder_missing',
  })
}

function rootPath(folderName) {
  const root = `/${String(folderName).replace(/^\/+|\/+$/g, '')}`
  if (
    root === '/' ||
    root.split('/').some(part => part === '.' || part === '..')
  ) {
    throw new Error('Invalid Dropbox folder')
  }
  return root
}

/** Remote half of the file-sync adapter. The caller supplies the local methods. */
// The fields the adapter reads. The checkpoint keeps only these.
const KEPT_FIELDS = ['.tag', 'id', 'rev', 'content_hash', 'path_lower', 'path_display', 'size']
const slim = entry => Object.fromEntries(KEPT_FIELDS.filter(field => entry[field] !== undefined).map(field => [field, entry[field]]))

export async function createDropboxAdapter(
  userId,
  { folder: folderName, folderId, checkpoint = {}, identity, signal }
) {
  const client = createClientForUser(userId, identity)
  let root = rootPath(folderName)
  let cursor = checkpoint.cursor
  let entries = new Map(
    Array.isArray(checkpoint.entries) ? checkpoint.entries : []
  )
  if (!cursor || !Array.isArray(checkpoint.entries)) {
    cursor = null
    entries = new Map()
  }
  const check = () => signal?.throwIfAborted()
  const fullPath = rel => {
    if (
      !rel ||
      rel.startsWith('/') ||
      rel.split('/').some(part => !part || part === '.' || part === '..')
    ) {
      throw new Error('Invalid Dropbox path')
    }
    return `${root}/${rel}`
  }
  const relative = entry => {
    const display = entry.path_display || entry.path_lower
    if (!display || !display.toLowerCase().startsWith(`${root.toLowerCase()}/`))
      return null
    return display.slice(root.length + 1)
  }
  const entryById = id => [...entries.values()].find(entry => entry.id === id)
  const applyEntries = (map, changes) => {
    for (const entry of changes) {
      const key = entry.path_lower
      if (!key) continue
      if (entry['.tag'] === 'deleted') {
        for (const existing of map.keys()) {
          if (existing === key || existing.startsWith(`${key}/`))
            map.delete(existing)
        }
      } else {
        map.set(key, slim(entry))
      }
    }
  }
  const folderAt = async folderPath => {
    try {
      const metadata = await client.getMetadata(folderPath)
      return metadata['.tag'] === 'folder' ? metadata : null
    } catch (err) {
      if (err.tags?.includes('not_found')) return null
      throw err
    }
  }
  const list = async () => {
    check()
    let page
    let next = new Map(entries)
    try {
      page = cursor
        ? await client.listFolderContinue(cursor)
        : await client.listFolder(root)
    } catch (err) {
      if (err.code !== 'cursor_reset') throw err
      next = new Map()
      page = await client.listFolder(root)
    }
    let deletions = false
    for (;;) {
      check()
      applyEntries(next, page.entries)
      deletions ||= page.entries.some(entry => entry['.tag'] === 'deleted')
      if (!page.has_more) break
      page = await client.listFolderContinue(page.cursor)
    }
    // The deletions may be the project folder itself
    if (deletions && !(await folderAt(root))) throw folderGone()
    entries = next
    cursor = page.cursor
  }
  const listRoot = async () => {
    try {
      await list()
    } catch (err) {
      const [kind, reason] = err.tags ?? []
      if (kind === 'path' && ['not_found', 'not_folder'].includes(reason))
        throw folderGone()
      throw err
    }
  }
  // Moving the folder gives its files new revisions. Returns them for the files
  // with the same content, so that they do not look edited.
  const openMoved = async newRoot => {
    const before = new Map([...entries.values()].map(entry => [entry.id, entry]))
    root = newRoot
    cursor = null
    entries = new Map()
    await listRoot()
    return [...entries.values()].flatMap(({ id, rev, content_hash: hash }) => {
      const old = before.get(id)
      return rev && old?.rev && hash && old.content_hash === hash
        ? [[id, old.rev, rev]]
        : []
    })
  }
  const tempFile = async fn => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dropbox-sync-'))
    try {
      return await fn(path.join(dir, 'content'))
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }
  return {
    // delete_v2 always deletes what a folder holds, so folders are left alone
    keepsRemoteFolders: true,
    // A listing that succeeded has confirmed the project folder
    listingProvesDeletion: true,
    // Uploads run in parallel. The client waits and retries
    // too_many_write_operations, so Dropbox's per-namespace write limit is
    // handled there.
    concurrency: 4,
    findCollisions: findCaseCollisions,
    async ensureFolder() {
      check()
      try {
        const metadata = await client.getMetadata(root)
        if (metadata['.tag'] !== 'folder')
          throw new Error('Dropbox sync path is not a folder')
        return { id: metadata.id }
      } catch (err) {
        if (!err.tags?.includes('not_found')) throw err
      }
      const { metadata } = await client.createFolder(root)
      // What was known is about the folder that is gone
      cursor = null
      entries = new Map()
      return { id: metadata.id }
    },
    async folderMissing() {
      check()
      return !(await folderAt(root))
    },
    /**
     * Moves the project folder. The listing before the move gives the revisions
     * to keep; a folder that is already at the target is recognised by folderId.
     */
    async moveFolder(newFolder, { resume = false } = {}) {
      check()
      const target = rootPath(newFolder)
      const source = await folderAt(root)
      // A folder keeps its ID when it is moved
      const id = folderId ?? source?.id ?? entries.get(root.toLowerCase())?.id
      const arrived = async () => {
        const folder = await folderAt(target)
        return Boolean(folder) && (!id || folder.id === id)
      }
      if (!source) {
        if (!resume || !(await arrived())) return { status: 'missing' }
        // Recognised by the stored id: the folder is the one moved earlier
        const status = folderId ? 'moved' : 'adopted'
        return { status, versions: await openMoved(target) }
      }
      // The revisions just before the move, including those of the last uploads
      await listRoot()
      check()
      try {
        await client.moveFile(root, target)
      } catch (err) {
        const [kind, reason] = err.tags ?? []
        const taken = kind === 'to' && reason === 'conflict'
        const missing = kind === 'from_lookup' && reason === 'not_found'
        if (!taken && !missing) throw err
        // The client repeats a request whose reply was lost, so the folder may
        // already have been moved
        if (!(await arrived())) return { status: taken ? 'taken' : 'missing' }
      }
      return { status: 'moved', versions: await openMoved(target) }
    },
    async listRemote() {
      await listRoot()
      return {
        complete: true,
        entries: [...entries.values()].flatMap(entry => {
          const rel = relative(entry)
          if (!rel || !['file', 'folder'].includes(entry['.tag'])) return []
          return [
            [
              rel,
              {
                id: entry.id,
                version: entry.rev ?? 'folder',
                kind: entry['.tag'],
              },
            ],
          ]
        }),
      }
    },
    checkpoint() {
      return { cursor, entries: [...entries] }
    },
    async readRemote(id) {
      check()
      return tempFile(async file => {
        const entry = entryById(id)
        if (!entry?.rev) throw changed()
        // Refused before the download, with the same limit as the other providers
        if (entry.size > Settings.maxUploadSize) throw Object.assign(new Error('too_large'), { code: 'too_large', status: 413 })
        await client.downloadToFile({ rev: entry.rev }, file)
        check()
        return fs.readFile(file)
      })
    },
    async writeRemote(rel, content, { expectedVersion } = {}) {
      check()
      if (expectedVersion === undefined) throw changed()
      try {
        const target = fullPath(rel)
        // Dropbox creates missing parent folders on upload. A known file at a
        // parent path still refuses the upload.
        if (expectedVersion === null) {
          const parts = rel.split('/').slice(0, -1)
          let parent = root
          for (const part of parts) {
            parent += `/${part}`
            if (entries.get(parent.toLowerCase())?.['.tag'] === 'file') throw changed()
          }
        }
        const metadata = await tempFile(async file => {
          await fs.writeFile(file, content)
          return client.uploadFile({
            localPath: file,
            path: target,
            mode:
              expectedVersion === null ? 'add' : { update: expectedVersion },
          })
        })
        // Known at once, so a folder moved before the next listing keeps its files
        if (metadata.path_lower)
          entries.set(metadata.path_lower, slim({ '.tag': 'file', ...metadata }))
        return { id: metadata.id, version: metadata.rev }
      } catch (err) {
        if (err.code === 'upload_conflict') throw changed()
        throw err
      }
    },
    async deleteRemote(id, { expectedVersion } = {}) {
      check()
      const entry = entryById(id)
      const rev = expectedVersion
      if (!rev || (entry && entry['.tag'] !== 'file')) throw changed()
      try {
        await client.deleteFile(id, rev)
        if (entry) entries.delete(entry.path_lower)
      } catch (err) {
        if (err.tags?.includes('conflict') || err.tags?.includes('not_found'))
          throw changed()
        throw err
      }
    },
    async moveRemote(id, newPath) {
      check()
      const listed = entryById(id)
      if (!listed?.rev || !relative(listed)) throw changed()
      // move_v2 has no parent_rev. Never overwrite a destination, and keep the
      // old sync base if a concurrent edit changed the bytes during the move.
      const current = await client.getMetadata(id)
      if (
        current.rev !== listed.rev ||
        current.path_lower !== listed.path_lower
      )
        throw changed()
      check()
      const { metadata } = await client.moveFile(id, fullPath(newPath))
      if (
        !metadata?.rev ||
        metadata.id !== id ||
        metadata.content_hash !== listed.content_hash
      )
        throw changed()
      entries.delete(listed.path_lower)
      entries.set(metadata.path_lower, slim(metadata))
      return { id, version: metadata.rev }
    },
    // Answered from the complete listing, which is what listingProvesDeletion says
    async probeRemote(id) {
      return entryById(id)
        ? { state: 'present' }
        : { state: 'gone', reason: 'not_found' }
    },
    async containerAccessible() {
      check()
      try {
        return (await client.getMetadata(root))['.tag'] === 'folder'
      } catch {
        return false
      }
    },
    async sameContent(local, remote) {
      const entry = entryById(remote.id)
      if (!entry?.content_hash) return false
      return (
        contentHashOfBuffer(await this.readLocal(local.id)) ===
        entry.content_hash
      )
    },
  }
}
