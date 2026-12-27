import { createClientForUser } from './DropboxCredentialsManager.mjs'
import { DropboxCursorResetError } from './DropboxClient.mjs'
import { DropboxSyncUserCredentials } from './models/DropboxSyncModels.mjs'

const WEBHOOK_FRESH_MS = 24 * 60 * 60 * 1000
const WEBHOOK_CHECK_MS = 30 * 60 * 1000

/**
 * Account half of the sync adapter. One recursive cursor covers the whole app
 * folder, so an idle account costs one list_folder/continue per check.
 */
export async function openDropboxAccount(userId, { identity, signal }) {
  const client = createClientForUser(userId, identity)
  const check = () => signal?.throwIfAborted()

  // Dropbox pushes a webhook when files change, so checks are rare while it works
  async function nextCheckMs() {
    const doc = await DropboxSyncUserCredentials.findOne({ user_id: userId }, { lastWebhookAt: 1 }).lean()
    const at = doc?.lastWebhookAt?.getTime() ?? 0
    return Date.now() - at < WEBHOOK_FRESH_MS ? WEBHOOK_CHECK_MS : undefined
  }

  async function latest() {
    const { cursor } = await client.getLatestCursor('')
    return cursor
  }

  async function everyEntry(first) {
    const entries = [...first.entries]
    let page = first
    while (page.has_more) {
      check()
      page = await client.listFolderContinue(page.cursor)
      entries.push(...page.entries)
    }
    return { entries, cursor: page.cursor }
  }

  return {
    async checkAccount({ cursor, links }) {
      check()
      const wait = await nextCheckMs()
      const result = (fields) => ({ moved: [], newFolders: [], ...fields, ...(wait ? { nextCheckMs: wait } : {}) })
      if (!cursor) return result({ cursor: await latest(), changes: new Map() })
      let batch
      try {
        batch = await everyEntry(await client.listFolderContinue(cursor))
      } catch (err) {
        if (!(err instanceof DropboxCursorResetError)) throw err
        // Changes since the lost cursor are unknown, so every project is checked
        return result({
          cursor: await latest(),
          changes: new Map(links.map(link => [link.projectId, null])),
        })
      }
      return classify(batch, links, result)
    },

    async listProjectFolders() {
      const folders = []
      let page = await client.listFolder('', { recursive: false })
      for (;;) {
        for (const entry of page.entries) {
          if (entry['.tag'] === 'folder') folders.push({ id: entry.id, name: entry.name })
        }
        if (!page.has_more) return folders
        check()
        page = await client.listFolderContinue(page.cursor)
      }
    },
  }
}

// Maps app folder entries to projects by their top-level folder
function classify({ entries, cursor }, links, result) {
  const byName = new Map(links.map(link => [link.folder.toLowerCase(), link]))
  const byId = new Map(links.map(link => [link.folderId, link]))
  const changes = new Map()
  const moved = []
  const newFolders = []
  const lost = link => changes.set(link.projectId, null)

  // Top-level folders first: moves, removals and new folders
  for (const entry of entries) {
    const segments = (entry.path_lower || '').split('/').filter(Boolean)
    if (segments.length !== 1) continue
    const name = (entry.path_display || entry.path_lower).split('/').filter(Boolean)[0]
    const link = byName.get(segments[0])
    if (entry['.tag'] === 'deleted') {
      if (link) lost(link)
    } else if (entry['.tag'] === 'folder') {
      const linked = byId.get(entry.id)
      if (linked) {
        if (linked.folder.toLowerCase() !== segments[0]) {
          moved.push({ projectId: linked.projectId, folder: name, folderId: entry.id })
          lost(linked)
        }
      } else if (link) {
        // Another folder now has the name of a linked project
        lost(link)
      } else {
        newFolders.push({ id: entry.id, name })
      }
    }
  }

  // Files and deletions inside linked folders
  for (const entry of entries) {
    const segments = (entry.path_lower || '').split('/').filter(Boolean)
    if (segments.length < 2) continue
    const link = byName.get(segments[0])
    if (!link || changes.get(link.projectId) === null) continue
    const relative = (entry.path_display || entry.path_lower).split('/').filter(Boolean).slice(1).join('/')
    const list = changes.get(link.projectId) ?? []
    if (entry['.tag'] === 'deleted') {
      list.push({ path: relative, version: null })
    } else if (entry['.tag'] === 'file') {
      list.push({ remoteId: entry.id, path: relative, version: entry.rev })
    } else {
      continue
    }
    changes.set(link.projectId, list)
  }

  return result({ cursor, changes, moved, newFolders })
}
