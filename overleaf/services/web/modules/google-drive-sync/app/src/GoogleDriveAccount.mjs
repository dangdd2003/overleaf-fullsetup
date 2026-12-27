import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import GoogleDriveWatchManager from './GoogleDriveWatchManager.mjs'

const FOLDER_TYPE = 'application/vnd.google-apps.folder'
// With push notifications the account is still checked, less often
const PUSH_CHECK_MS = 30 * 60 * 1000
const MAX_DEPTH = 64
// A check that needs more pages or parent lookups than this marks every project unknown
const MAX_FEED_PAGES = 10
const MAX_OWNER_LOOKUPS = 100

async function renewChannel(userId) {
  try {
    const result = await GoogleDriveWatchManager.ensureChannel(userId)
    return result.success || result.reused ? PUSH_CHECK_MS : undefined
  } catch (err) {
    logger.warn({ err, userId }, 'could not renew the Google Drive watch channel')
    return undefined
  }
}

/**
 * Account side of Google Drive sync: one changes.list page chain per check,
 * mapped to projects by the parents the links know.
 *
 * @param {string} userId
 * @param {{ signal?: AbortSignal }} options
 * @param {object} drive client for this user
 */
export function createGoogleDriveAccount(userId, { signal } = {}, drive) {
  const check = () => signal?.throwIfAborted()

  async function readFeed(cursor) {
    const latest = new Map()
    let token = cursor
    // null when the feed is longer than the cap
    for (let pages = 1; ; pages++) {
      if (pages > MAX_FEED_PAGES) return null
      check()
      const page = await drive.listChanges(token)
      for (const change of page.changes) latest.set(change.fileId, change)
      if (!page.nextPageToken) {
        return { changes: [...latest.values()], cursor: page.newStartPageToken }
      }
      token = page.nextPageToken
    }
  }

  return {
    async checkAccount({ cursor, links }) {
      check()
      const nextCheckMs = await renewChannel(userId)
      if (!cursor) {
        return {
          cursor: await drive.startPageToken(),
          changes: new Map(),
          moved: [],
          newFolders: [],
          nextCheckMs,
        }
      }
      // Every project is unknown and the check starts from a new cursor
      const unknownAll = async () => ({
        cursor: await drive.startPageToken(),
        changes: new Map(links.map(link => [link.projectId, null])),
        moved: [],
        newFolders: [],
        nextCheckMs,
      })
      let feed
      try {
        feed = await readFeed(cursor)
      } catch (err) {
        // The provider no longer knows the cursor
        if (![400, 410].includes(err.status)) throw err
        return unknownAll()
      }
      if (!feed) return unknownAll()

      const rootId = await drive.knownRootFolder()
      const ROOT = Settings.googleDrive.folderName
      const linkByFolder = new Map(links.map(link => [link.folderId, link]))
      const changes = new Map()
      const moved = []
      const newFolders = []
      // Owner of each folder id seen in this check; null means outside
      const owners = new Map()
      let lookups = 0
      let overLimit = false

      // null (unknown) overrides a list of changes
      const note = (projectId, entry) => {
        if (changes.get(projectId) === null) return
        if (entry === null) return changes.set(projectId, null)
        changes.set(projectId, [...(changes.get(projectId) ?? []), entry])
      }

      async function ownerOf(startId) {
        if (overLimit) return null
        const trail = []
        let found = null
        let id = startId
        for (let depth = 0; depth < MAX_DEPTH && id; depth++) {
          if (linkByFolder.has(id)) {
            found = linkByFolder.get(id).projectId
            break
          }
          if (owners.has(id)) {
            found = owners.get(id)
            break
          }
          if (id === rootId) break
          trail.push(id)
          // A folder a project already has needs no request
          const known = links.find(link => link.pathOf(id) !== undefined)
          if (known) {
            found = known.projectId
            break
          }
          if (++lookups > MAX_OWNER_LOOKUPS) {
            overLimit = true
            break
          }
          let meta
          try {
            meta = await drive.getFile(id, 'id,parents,trashed')
          } catch (err) {
            if (err.status !== 404) throw err
            break
          }
          if (meta.trashed || !meta.parents?.length) break
          id = meta.parents[0]
        }
        for (const seen of trail) owners.set(seen, found)
        return found
      }

      // The path in the project, or undefined when the parent is new to it
      function pathIn(projectId, file) {
        const link = links.find(link => link.projectId === projectId)
        const parent = file.parents?.[0]
        if (parent === link.folderId) return file.name
        const parentPath = link.pathOf(parent)
        return parentPath === undefined ? undefined : `${parentPath}/${file.name}`
      }

      for (const change of feed.changes) {
        check()
        if (overLimit) break
        const { fileId: id, file } = change
        const link = linkByFolder.get(id)
        if (change.removed || !file) {
          // No parent is named, so only the links that know the id can be concerned
          if (link) note(link.projectId, null)
          for (const known of links) {
            if (known.pathOf(id) === undefined) continue
            note(
              known.projectId,
              change.removed ? { remoteId: id, version: null } : null
            )
          }
          continue
        }
        if (link) {
          if (file.trashed) {
            note(link.projectId, null)
          } else if (file.parents?.[0] !== rootId) {
            note(link.projectId, null)
          } else if (`${ROOT}/${file.name}` !== link.folder) {
            moved.push({
              projectId: link.projectId,
              folder: `${ROOT}/${file.name}`,
              folderId: id,
            })
          }
          continue
        }
        // With no linked projects nothing can be noted, so skip the lookups
        const owner = links.length ? await ownerOf(file.parents?.[0]) : null
        if (owner) {
          const path = pathIn(owner, file)
          if (file.trashed) {
            note(owner, { remoteId: id, version: null })
          } else if (path === undefined) {
            note(owner, null)
          } else {
            note(owner, {
              remoteId: id,
              path,
              version:
                file.mimeType === FOLDER_TYPE
                  ? 'folder'
                  : (file.md5Checksum ?? null),
            })
          }
        }
        // Drive names only the new parent, so a project that knew the id
        // hears that it left
        for (const known of links) {
          if (known.projectId !== owner && known.pathOf(id) !== undefined) {
            note(known.projectId, { remoteId: id, version: null })
          }
        }
        if (
          rootId &&
          !file.trashed &&
          file.mimeType === FOLDER_TYPE &&
          file.parents?.[0] === rootId
        ) {
          newFolders.push({ id, name: file.name })
        }
      }

      if (overLimit) return unknownAll()
      return { cursor: feed.cursor, changes, moved, newFolders, nextCheckMs }
    },

    /** Top-level folders under Overleaf, for the import panel. */
    async listProjectFolders() {
      check()
      const list = async root =>
        (await drive.listChildren([root]))
          .filter(file => file.mimeType === FOLDER_TYPE && !file.trashed)
          .map(file => ({ id: file.id, name: file.name }))
      const root = await drive.rootFolder()
      try {
        return await list(root)
      } catch (err) {
        if (err.status !== 404) throw err
        await drive.forgetRoot()
        return list(await drive.rootFolder())
      }
    },
  }
}

export default createGoogleDriveAccount
