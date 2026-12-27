import crypto from 'node:crypto'
import Settings from '@overleaf/settings'

/**
 * Remote half of the file-sync adapter for one project folder on Google Drive.
 *
 * The adapter keeps the folder's tree in its checkpoint, keyed by Drive file
 * id. A sync normally applies one changes.list page to that tree. A full
 * listing (breadth first, many parents per query) runs when there is no
 * checkpoint, the page token is rejected, or the feed is longer than
 * MAX_FEED_PAGES.
 */

const FOLDER_TYPE = 'application/vnd.google-apps.folder'
const NATIVE_PREFIX = 'application/vnd.google-apps.'
const MAX_FEED_PAGES = 3
const MAX_DEPTH = 64
// Short, as an edit made in Drive meanwhile would be overwritten
const LISTING_TTL_MS = 10 * 1000
const QUERY_LIMIT = 1500
const FOLDER_FIELDS = 'id,name,mimeType,parents,trashed'

function fail(code) {
  return Object.assign(new Error(code), { code })
}

function changed() {
  return fail('remote_changed')
}

function folderMissing() {
  return fail('folder_missing')
}

function statusOf(err) {
  return err?.status ?? err?.response?.status ?? null
}

function validName(name) {
  return (
    typeof name === 'string' &&
    name !== '' &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/')
  )
}

function splitRel(rel) {
  const segments = String(rel).split('/')
  if (!segments.every(validName)) throw fail('invalid_name')
  return { dir: segments.slice(0, -1), name: segments.at(-1) }
}

function md5(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex')
}

/**
 * Splits ids into groups whose `'<id>' in parents or ...` query stays under
 * the length limit. Each group is one files.list request.
 */
export function chunkIds(ids) {
  const chunks = []
  let current = []
  let size = 0
  for (const id of ids) {
    // `'<id>' in parents or ` per id
    const cost = id.length + 20
    if (current.length && size + cost > QUERY_LIMIT) {
      chunks.push(current)
      current = []
      size = 0
    }
    current.push(id)
    size += cost
  }
  if (current.length) chunks.push(current)
  return chunks
}

/**
 * @param {object} args
 * @param {string} args.folder project folder path, Overleaf/<project>
 * @param {string|null} [args.folderId]
 * @param {{ pageToken: string|null, entries: Array<object> }|null} [args.checkpoint]
 * @param {AbortSignal} [args.signal]
 * @param {boolean} [args.full] true for a manual sync: list everything
 * @param {object} drive client for one user, see GoogleDriveClient.mjs
 */
export function createGoogleDriveAdapter(
  { folder, folderId: initialFolderId, checkpoint, signal, full = false },
  drive
) {
  let folderId = initialFolderId ?? null
  const projectName = String(folder).split('/').pop()
  const check = () => signal?.throwIfAborted()
  const known = Array.isArray(checkpoint?.entries) ? checkpoint.entries : null
  const previousIds = new Set((known ?? []).map(entry => entry.id))
  let entries = new Map((known ?? []).map(entry => [entry.id, entry]))
  let pageToken = known ? (checkpoint.pageToken ?? null) : null
  let listedAt = 0
  let pathIndex = null
  const folderPromises = new Map()
  const outside = new Set()

  const dirty = () => {
    pathIndex = null
  }

  const statusIs = (err, status) => statusOf(err) === status

  async function fileOrNull(id, fields) {
    try {
      return await drive.getFile(id, fields)
    } catch (err) {
      if (statusIs(err, 404)) return null
      throw err
    }
  }

  // Drive's files keep their parents as ids; the core only sees paths
  function toEntry(file) {
    const isFolder = file.mimeType === FOLDER_TYPE
    return {
      id: file.id,
      name: file.name,
      parent: file.parents?.[0] ?? null,
      folder: isFolder,
      native:
        !isFolder && String(file.mimeType ?? '').startsWith(NATIVE_PREFIX),
      md5: isFolder ? null : (file.md5Checksum ?? null),
      created: file.createdTime ?? '',
    }
  }

  function inside(id) {
    return id === folderId || entries.has(id)
  }

  function segmentsOf(id) {
    const segments = []
    let entry = entries.get(id)
    for (let depth = 0; entry && depth < MAX_DEPTH; depth++) {
      segments.unshift(entry.name)
      if (entry.parent === folderId) return segments
      entry = entries.get(entry.parent)
    }
    return null
  }

  function indexByPath() {
    if (!pathIndex) {
      pathIndex = new Map()
      for (const entry of entries.values()) {
        const segments = segmentsOf(entry.id)
        if (segments) pathIndex.set(segments.join('/'), entry)
      }
    }
    return pathIndex
  }

  // Drops entries whose ancestor is no longer in the project, such as the
  // children of a trashed folder
  function prune() {
    let removed = true
    while (removed) {
      removed = false
      for (const [id, entry] of entries) {
        if (entry.parent !== folderId && !entries.has(entry.parent)) {
          entries.delete(id)
          removed = true
        }
      }
    }
    dirty()
  }

  // Runs fn with the stored root folder id. If Drive says the root is gone,
  // the cached id is dropped and the root is looked up or created once more.
  async function withRoot(fn) {
    const root = await drive.rootFolder()
    try {
      return await fn(root)
    } catch (err) {
      if (!statusIs(err, 404)) throw err
      await drive.forgetRoot()
      return fn(await drive.rootFolder())
    }
  }

  function adopt(id) {
    folderId = id
    entries = new Map()
    pageToken = null
    folderPromises.clear()
    outside.clear()
    dirty()
  }

  async function listEverything() {
    if (!folderId) throw folderMissing()
    // Taken before listing: changes made meanwhile are applied again next time
    const token = await drive.startPageToken()
    const root = await fileOrNull(folderId, FOLDER_FIELDS)
    if (!root || root.trashed || root.mimeType !== FOLDER_TYPE) {
      throw folderMissing()
    }
    const found = new Map()
    const visited = new Set([folderId])
    let frontier = [folderId]
    while (frontier.length) {
      const next = []
      for (const chunk of chunkIds(frontier)) {
        check()
        for (const file of await drive.listChildren(chunk)) {
          if (file.trashed || visited.has(file.id)) continue
          visited.add(file.id)
          const entry = toEntry(file)
          found.set(entry.id, entry)
          if (entry.folder) next.push(entry.id)
        }
      }
      frontier = next
    }
    entries = found
    pageToken = token
    dirty()
  }

  // Reads the feed pages. Returns null when the feed is longer than allowed.
  async function readFeed(token) {
    const items = new Map()
    let next = token
    for (let pages = 1; ; pages++) {
      check()
      const page = await drive.listChanges(next)
      for (const change of page.changes) items.set(change.fileId, change)
      if (!page.nextPageToken) {
        return { items, cursor: page.newStartPageToken }
      }
      if (pages >= MAX_FEED_PAGES) return null
      next = page.nextPageToken
    }
  }

  // Walks up from a folder id until a known item or the project folder is found.
  // Ids on a walk that ends outside the project are remembered for this run.
  async function insideProject(startId) {
    const trail = []
    let id = startId
    for (let depth = 0; depth < MAX_DEPTH && id; depth++) {
      if (inside(id)) return true
      if (outside.has(id)) break
      trail.push(id)
      const meta = await fileOrNull(id, 'id,parents,trashed')
      if (!meta || meta.trashed || !meta.parents?.length) break
      id = meta.parents[0]
    }
    for (const seen of trail) outside.add(seen)
    return false
  }

  // A folder moved into the project: list its subtree once
  async function adoptSubtree(top, pending) {
    entries.set(top.id, top)
    pending.delete(top.id)
    const seen = new Set([top.id])
    let frontier = [top.id]
    while (frontier.length) {
      const next = []
      for (const chunk of chunkIds(frontier)) {
        check()
        for (const file of await drive.listChildren(chunk)) {
          if (file.trashed || seen.has(file.id)) continue
          seen.add(file.id)
          const entry = toEntry(file)
          entries.set(entry.id, entry)
          pending.delete(entry.id)
          if (entry.folder) next.push(entry.id)
        }
      }
      frontier = next
    }
    dirty()
  }

  // Applies the feed to the tree. Returns false, with nothing changed, when a
  // full listing is needed instead.
  async function applyFeed() {
    let feed
    try {
      feed = await readFeed(pageToken)
    } catch (err) {
      if ([400, 410].includes(statusOf(err))) return false
      throw err
    }
    if (!feed || !feed.cursor) return false
    for (const [id, change] of feed.items) {
      if (id === folderId && (change.removed || change.file?.trashed)) {
        throw folderMissing()
      }
    }

    const pending = new Map()
    for (const [id, change] of feed.items) {
      check()
      if (id === folderId) continue
      if (change.removed || change.file?.trashed) {
        entries.delete(id)
        continue
      }
      // A change without file details says nothing about the file: keep it
      if (!change.file) continue
      pending.set(id, toEntry(change.file))
    }
    dirty()

    let placed = true
    while (pending.size && placed) {
      placed = false
      for (const [id, entry] of pending) {
        if (!inside(entry.parent)) continue
        // A folder new to the tree may hold children the feed does not name
        if (entry.folder && !entries.has(id)) {
          await adoptSubtree(entry, pending)
        } else {
          entries.set(id, entry)
          pending.delete(id)
        }
        placed = true
      }
      if (placed) continue
      // Stuck: a folder may have been moved in with its subtree
      for (const entry of pending.values()) {
        if (!entry.folder || !(await insideProject(entry.parent))) continue
        await adoptSubtree(entry, pending)
        placed = true
        break
      }
    }
    // Moved out of the project, or outside it from the start
    for (const id of pending.keys()) entries.delete(id)
    prune()
    pageToken = feed.cursor
    return true
  }

  function buildListing() {
    const groups = new Map()
    const skipped = []
    for (const entry of entries.values()) {
      const segments = segmentsOf(entry.id)
      if (!segments) continue
      const rel = segments.join('/')
      if (segments.some(segment => !validName(segment))) {
        skipped.push({ path: rel, reason: 'invalid_name' })
      } else if (entry.native) {
        skipped.push({ path: rel, reason: 'not_syncable' })
      } else {
        groups.set(rel, [...(groups.get(rel) ?? []), entry])
      }
    }
    const listing = []
    for (const [rel, group] of groups) {
      // The entry already mapped wins, else the oldest; the others are reported
      group.sort(
        (a, b) =>
          Number(previousIds.has(b.id)) - Number(previousIds.has(a.id)) ||
          a.created.localeCompare(b.created) ||
          a.id.localeCompare(b.id)
      )
      const [winner, ...losers] = group
      for (let i = 0; i < losers.length; i++) {
        skipped.push({ path: rel, reason: 'name_collision' })
      }
      listing.push([
        rel,
        winner.folder
          ? { id: winner.id, version: 'folder', kind: 'folder' }
          : { id: winner.id, version: winner.md5, kind: 'file' },
      ])
    }
    return { complete: true, entries: listing, skipped }
  }

  // Refuses a write or delete when the entry may have changed since the
  // listing. Drive has no conditional write, so the checksum is read again.
  async function assertFresh(entry) {
    if (Date.now() - listedAt < LISTING_TTL_MS) return
    const meta = await fileOrNull(
      entry.id,
      'id,name,parents,md5Checksum,trashed'
    )
    if (
      !meta ||
      meta.trashed ||
      meta.md5Checksum !== entry.md5 ||
      meta.name !== entry.name ||
      meta.parents?.[0] !== entry.parent
    ) {
      throw changed()
    }
  }

  // The folder for the directory segments, created once even when parallel
  // uploads ask for it at the same time
  function ensureDir(segments) {
    if (!segments.length) return Promise.resolve(folderId)
    const key = segments.join('/')
    if (!folderPromises.has(key)) {
      const promise = (async () => {
        const parent = await ensureDir(segments.slice(0, -1))
        const name = segments.at(-1)
        const existing = [...entries.values()].find(
          entry => entry.folder && entry.parent === parent && entry.name === name
        )
        if (existing) return existing.id
        const created = await drive.createFolder(name, parent)
        entries.set(created.id, toEntry(created))
        dirty()
        return created.id
      })()
      folderPromises.set(key, promise)
      promise.catch(() => folderPromises.delete(key))
    }
    return folderPromises.get(key)
  }

  async function trash(id) {
    try {
      await drive.patchFile(id, { trashed: true })
    } catch (err) {
      if (statusIs(err, 404)) throw changed()
      throw err
    }
    entries.delete(id)
    dirty()
  }

  function record(file) {
    entries.set(file.id, toEntry(file))
    dirty()
    return { id: file.id, version: file.md5Checksum }
  }

  return {
    listingProvesDeletion: true,
    concurrency: 4,

    async ensureFolder() {
      check()
      if (folderId) {
        const meta = await fileOrNull(folderId, 'id,trashed')
        if (meta && !meta.trashed) return { id: folderId }
      }
      const file = await withRoot(async root => {
        const [existing] = await drive.findFolders(projectName, root)
        return existing ?? drive.createFolder(projectName, root)
      })
      adopt(file.id)
      return { id: folderId }
    },

    /** Moves or renames the project folder, found by its id. */
    async moveFolder(newFolder) {
      check()
      const name = String(newFolder).split('/').pop()
      const meta = folderId ? await fileOrNull(folderId, FOLDER_FIELDS) : null
      if (!meta || meta.trashed) return { status: 'missing' }
      return withRoot(async root => {
        const others = (await drive.findFolders(name, root)).filter(
          folder => folder.id !== folderId
        )
        if (others.length) return { status: 'taken' }
        const inPlace = meta.parents?.includes(root)
        if (meta.name !== name || !inPlace) {
          await drive.patchFile(
            folderId,
            { name },
            inPlace
              ? {}
              : {
                  addParents: root,
                  removeParents: (meta.parents ?? []).join(','),
                }
          )
        }
        return { status: 'moved', versions: [] }
      })
    },

    async listRemote() {
      check()
      if (!folderId) throw folderMissing()
      // A manual sync ignores the stored tree
      if (full || !pageToken || !(await applyFeed())) await listEverything()
      listedAt = Date.now()
      return buildListing()
    },

    checkpoint() {
      return { pageToken, entries: [...entries.values()] }
    },

    async readRemote(id) {
      check()
      const entry = entries.get(id)
      if (!entry || entry.folder || entry.native) throw changed()
      const content = await drive.download(id, Settings.maxUploadSize)
      check()
      if (md5(content) !== entry.md5) throw changed()
      return content
    },

    async writeRemote(rel, content, { expectedVersion } = {}) {
      check()
      if (expectedVersion === undefined) throw changed()
      const { dir, name } = splitRel(rel)
      const existing = indexByPath().get(rel)
      if (expectedVersion === null) {
        if (existing) throw changed()
        const parent = await ensureDir(dir)
        check()
        return record(await drive.createFile(name, parent, content))
      }
      if (!existing || existing.folder || existing.md5 !== expectedVersion) {
        throw changed()
      }
      await assertFresh(existing)
      check()
      return record(await drive.updateFile(existing.id, content))
    },

    async deleteRemote(id, { expectedVersion } = {}) {
      check()
      const entry = entries.get(id)
      if (!entry) throw changed()
      if (entry.folder) {
        // Trashed only when one call shows it is empty
        if ((await drive.listChildren([id])).length) throw changed()
        return trash(id)
      }
      if (expectedVersion == null || entry.md5 !== expectedVersion) {
        throw changed()
      }
      await assertFresh(entry)
      return trash(id)
    },

    async moveRemote(id, newPath) {
      check()
      const entry = entries.get(id)
      if (!entry || entry.folder || entry.native) throw changed()
      const { dir, name } = splitRel(newPath)
      if (indexByPath().has(newPath)) throw changed()
      await assertFresh(entry)
      const parent = await ensureDir(dir)
      const moved =
        parent === entry.parent
          ? {}
          : { addParents: parent, removeParents: entry.parent }
      const file = await drive.patchFile(id, { name }, moved)
      record(file)
      return { id, version: file.md5Checksum }
    },

    async probeRemote(id) {
      check()
      try {
        const meta = await drive.getFile(id, 'id,trashed')
        return meta.trashed
          ? { state: 'gone', reason: 'trashed' }
          : { state: 'present' }
      } catch (err) {
        if (statusIs(err, 404)) return { state: 'gone', reason: 'not_found' }
        return { state: 'error' }
      }
    },

    async containerAccessible() {
      check()
      const meta = folderId ? await fileOrNull(folderId, 'id,trashed') : null
      return Boolean(meta && !meta.trashed)
    },

    async folderMissing() {
      check()
      return !(await this.containerAccessible())
    },

    async sameContent(local, remote) {
      const entry = entries.get(remote.id)
      if (!entry?.md5) return false
      return md5(await this.readLocal(local.id)) === entry.md5
    },
  }
}
