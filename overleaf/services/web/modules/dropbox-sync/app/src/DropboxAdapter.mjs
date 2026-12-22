import fs from 'node:fs/promises'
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

/** Remote half of the file-sync adapter. The caller supplies the local methods. */
export async function createDropboxAdapter(
  userId,
  folderName,
  signal,
  checkpoint = {},
  identity
) {
  const client = createClientForUser(userId, identity)
  const root = `/${String(folderName).replace(/^\/+|\/+$/g, '')}`
  if (
    root === '/' ||
    root.split('/').some(part => part === '.' || part === '..')
  ) {
    throw new Error('Invalid Dropbox folder')
  }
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
        map.set(key, entry)
      }
    }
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
    findCollisions: findCaseCollisions,
    async ensureFolder() {
      check()
      try {
        const metadata = await client.getMetadata(root)
        if (metadata['.tag'] !== 'folder')
          throw new Error('Dropbox sync path is not a folder')
      } catch (err) {
        if (!err.tags?.includes('not_found')) throw err
        await client.createFolder(root)
      }
    },
    async listRemote() {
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
      for (;;) {
        check()
        applyEntries(next, page.entries)
        if (!page.has_more) break
        page = await client.listFolderContinue(page.cursor)
      }
      entries = next
      cursor = page.cursor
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
        if (expectedVersion === null) {
          const parts = rel.split('/').slice(0, -1)
          let parent = root
          for (const part of parts) {
            parent += `/${part}`
            check()
            try {
              const metadata = await client.getMetadata(parent)
              if (metadata['.tag'] !== 'folder') throw changed()
            } catch (err) {
              if (!err.tags?.includes('not_found')) throw err
              await client.createFolder(parent)
            }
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
      entries.set(metadata.path_lower, metadata)
      return { id, version: metadata.rev }
    },
    async probeRemote(id) {
      check()
      try {
        await client.getMetadata(id)
        return { state: 'present' }
      } catch (err) {
        if (err.tags?.includes('not_found'))
          return { state: 'gone', reason: 'not_found' }
        return { state: 'error' }
      }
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
