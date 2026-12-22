import { createHash } from 'node:crypto'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import {
  runDelta,
  runListing,
} from '../../../file-sync/app/src/FileSyncCore.mjs'

export function driveTarget(entity) {
  if (!entity) return 'new'
  const hash =
    entity.type === 'doc'
      ? 'doc:' +
        createHash('sha1').update(entity.lines.join('\n')).digest('hex')
      : `file:${entity.hash}`
  return { id: String(entity.id), hash }
}

// Drive has an account-wide feed, not one cursor per project. The manager
// routes each change to its project, retaining the account cursor on failure.
// Both sources use the same per-project state translation and write paths.
export async function reconcileDrive({
  local,
  remote,
  fileMap,
  operations,
  change,
  blocked = new Set(),
}) {
  const files = Object.create(null)
  const locals = new Map()
  const remotes = new Map()
  const localById = new Map()
  const remoteById = new Map()
  const written = new Map()
  const version = entity => (entity.type === 'doc' ? entity.rev : entity.hash)
  const paths = new Set([...Object.keys(local), ...Object.keys(remote)])
  if (change?.removed) paths.add(change.path)
  for (const path of paths) {
    if (blocked.has(path)) continue
    const entity = local[path]
    const file = remote[path]
    const base = fileMap[path]
    if (entity) {
      const id = String(entity.id)
      locals.set(path, { id, version: version(entity), kind: entity.type })
      localById.set(id, entity)
    }
    if (file) {
      remotes.set(path, {
        id: file.id,
        version: file.md5Checksum,
        kind: 'file',
      })
      remoteById.set(file.id, file)
    }
    if (base) {
      files[path] = {
        localId: String(base.entityId ?? entity?.id),
        localVersion: base.rev ?? base.overleafHash,
        remoteId: base.driveFileId,
        remoteVersion: base.md5Checksum ?? null,
      }
    }
  }
  const adapter = {
    listLocal: () => locals,
    listRemote: () => ({ entries: remotes, complete: true }),
    statLocal: path => locals.get(path),
    changes: () => ({ changes: [change] }),
    probeRemote: operations.probe,
    containerAccessible: operations.accessible,
    readRemote: operations.download,
    // The upload routines stream binary blobs from history by hash.
    readLocal: id => localById.get(id),
    async sameContent(a, b) {
      return operations.matches(
        await operations.download(b.id),
        localById.get(a.id)
      )
    },
    async writeLocal(path, bytes, { expectedVersion }) {
      const current = expectedVersion === null ? null : local[path]
      let result
      try {
        result = await operations.apply(
          path,
          bytes,
          current,
          remote[path] ?? remote[change?.path]
        )
      } catch (err) {
        if (!(err instanceof Errors.UploadConflictError)) throw err
        throw Object.assign(new Error('Drive sync target changed'), {
          code: 'local_changed',
        })
      }
      written.set(path, result)
      return { id: result.id, version: version(result) }
    },
    async writeRemote(path, entity, { remoteId }) {
      const entry = await operations.push(path, entity, !remoteId)
      written.set(path, { entry })
      return { id: entry.driveFileId, version: entry.md5Checksum }
    },
    deleteLocal: (_, path) => operations.removeLocal(path, local[path]),
    deleteRemote: operations.removeRemote,
    // Native moves and folder routing happen before this reconciliation.
    // Never reinterpret an unresolved move as a deletion.
    moveLocal: rejectMove,
    moveRemote: rejectMove,
    deferConflictPush: Boolean(change),
  }
  const args = { adapter, files, label: 'Google Drive' }
  const report = change ? await runDelta(args) : await runListing(args)
  for (const { path, action } of report.actions) {
    if (report.skipped.some(skip => skip.path === path)) continue
    const state = files[path]
    if (!state) {
      delete fileMap[path]
      continue
    }
    const result = written.get(path)
    if (result?.entry) fileMap[path] = result.entry
    else {
      const file = remoteById.get(state.remoteId)
      const entity = result || local[path]
      if (file && entity) {
        const rev =
          change && action === 'conflict'
            ? (fileMap[path]?.rev ?? entity.rev)
            : entity.rev
        fileMap[path] = operations.mapEntry(file, entity, rev)
      }
    }
  }
  return report
}

function rejectMove() {
  throw new Error('Unresolved Drive move')
}
