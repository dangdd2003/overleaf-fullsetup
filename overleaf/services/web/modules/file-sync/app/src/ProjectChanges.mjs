import logger from '@overleaf/logger'

// Quiet time after the last edit before the project is checked, and the longest
// a project that is edited without a pause waits for its check
export const SETTLE_MS = 15_000
export const MAX_WAIT_MS = 60_000
// A project without a link is looked up at most once in this time
export const UNLINKED_MS = 60_000

/**
 * Module hooks that tell a sync provider about project edits.
 *
 * The hooks run on the user's edit path, so they only note the change in memory.
 * Once the edits have settled, check() runs once for all of them and decides
 * whether the project differs from what the provider last synced.
 *
 * docModified carries no source, so check() must recognise documents written by
 * the provider's own sync. File changes with the provider's source are dropped
 * here.
 *
 * @param {object} args
 * @param {string} args.source the source of the provider's own project writes
 * @param {() => boolean} args.isEnabled
 * @param {(projectId: string, changes: {docIds: string[], changedAt: Date|null}) => Promise<'unlinked'|'busy'|void>} args.check
 *   changedAt is the time of the last file change or deletion. 'busy', like an
 *   error, repeats the check later with the same changes.
 */
export function createChangeHooks({ source, isEnabled, check }) {
  const pending = new Map()

  function entryFor(key) {
    let entry = pending.get(key)
    if (!entry) {
      entry = {
        docIds: new Set(),
        changedAt: null,
        deadline: Date.now() + MAX_WAIT_MS,
        held: false,
      }
      pending.set(key, entry)
    }
    return entry
  }

  function wait(key, entry, delay) {
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => settle(key, entry), delay)
    entry.timer.unref()
  }

  function note(projectId, docIds, changedAt) {
    if (!isEnabled() || !projectId) return
    const key = String(projectId)
    const entry = entryFor(key)
    for (const docId of docIds) entry.docIds.add(String(docId))
    if (changedAt > entry.changedAt) entry.changedAt = changedAt
    if (!entry.held) {
      wait(key, entry, Math.min(SETTLE_MS, entry.deadline - Date.now()))
    }
  }

  async function settle(key, { docIds, changedAt }) {
    pending.delete(key)
    if (!docIds.size && !changedAt) return
    try {
      const result = await check(key, { docIds: [...docIds], changedAt })
      if (result === 'busy') {
        note(key, docIds, changedAt)
      } else if (result === 'unlinked') {
        // Later edits are kept until the hold ends, so a new link misses none
        const entry = entryFor(key)
        entry.held = true
        wait(key, entry, UNLINKED_MS)
      }
    } catch (err) {
      logger.warn({ err, projectId: key, source }, 'failed to check project changes for sync')
      note(key, docIds, changedAt)
    }
  }

  return {
    async fileModified(projectId, entityId, filePath, changeSource) {
      if (changeSource !== source) note(projectId, [], new Date())
    },
    async entityDeleted(projectId, filePath, entityType, changeSource) {
      if (changeSource !== source) note(projectId, [], new Date())
    },
    async docModified(projectId, docId) {
      note(projectId, [docId], null)
    },
  }
}
