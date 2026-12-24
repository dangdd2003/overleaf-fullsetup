import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import { createWriteStream } from 'node:fs'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import { classifySyncEntry, isExcludedSyncPath } from './Exclusions.mjs'
import SyncEngine from './SyncEngine.mjs'
import { encodeLike } from './TextFile.mjs'

// Caps on how much of a project or repo one sync may hold and copy. Fixed in
// code: exceeding either fails the sync with a 413 `project_too_large` error.
export const MAX_SYNC_ENTRIES = 5000
export const MAX_SYNC_BYTES = 500 * 1024 * 1024

function _limits() {
  return { maxEntries: MAX_SYNC_ENTRIES, maxBytes: MAX_SYNC_BYTES }
}

function _tooLarge(message) {
  const err = new Error(message)
  err.code = 'project_too_large'
  err.status = 413
  return err
}

function _checkBytes(totalBytes, maxBytes) {
  if (totalBytes > maxBytes) {
    throw _tooLarge(`project content exceeds the git sync limit of ${maxBytes} bytes`)
  }
}

// Files that live in the git repo but never in Overleaf. `materializeProject`
// must leave these alone: `commitAll` runs `git add -A`, so deleting one here
// makes the next push drop it from the user's git repo.
const REPO_ONLY_PATHS = new Set(['.gitignore'])

function _isRepoManaged(entry) {
  if (REPO_ONLY_PATHS.has(entry.relPath)) return true
  // Anything sync deliberately skips (.github/workflows, symlinks, oversized
  // blobs) never reaches Overleaf, so it is absent from the manifest too.
  const { verdict } = classifySyncEntry(entry.relPath, {
    sizeBytes: entry.sizeBytes,
    symlinkTarget: entry.symlinkTarget,
    isSymlink: entry.isSymlink,
  })
  return verdict === 'skip'
}

function _safePath(baseDir, relPath) {
  const absPath = path.join(baseDir, relPath)
  if (!path.resolve(absPath).startsWith(path.resolve(baseDir) + path.sep)) {
    return null
  }
  return absPath
}

/**
 * Where a file from Overleaf may be written inside repoDir, or null. Every
 * existing component on the way, the file included, must be a real file or
 * directory: a symlink in the working tree can point anywhere on the server,
 * and writing through it would overwrite that target. The lexical check in
 * _safePath does not see symlinks. Index-recorded symlinks must also remain
 * untouched when Git has checked them out as regular files.
 */
export async function resolveSafeWritePath(repoDir, relPath, symlinkPaths) {
  const absPath = _safePath(repoDir, relPath)
  if (!absPath) return null
  // Apply the same path exclusions in both directions. In particular, project
  // content must never overwrite the working repository's Git configuration
  // or hooks, which subsequent Git commands would trust. Check the resolved
  // relative path so leading slashes and dot segments cannot bypass the rule.
  if (isExcludedSyncPath(path.relative(repoDir, absPath))) return null
  symlinkPaths ??= await SyncEngine.promises.getSymlinkPaths(repoDir)
  let current = repoDir
  for (const part of path.relative(repoDir, absPath).split(path.sep)) {
    current = path.join(current, part)
    if (symlinkPaths.has(path.relative(repoDir, current).split(path.sep).join('/'))) {
      return null
    }
    const stat = await fs.lstat(current).catch(() => null)
    if (!stat) break
    if (stat.isSymbolicLink()) return null
  }
  return absPath
}

async function _isRegularFile(absPath) {
  const stat = await fs.lstat(absPath).catch(() => null)
  return Boolean(stat && stat.isFile())
}

export function docHash(lines) {
  return `doc:${crypto.createHash('sha1').update(lines.join('\n')).digest('hex')}`
}

function docTarget(doc, lines) {
  return { id: String(doc._id), hash: docHash(lines) }
}

// The hash of one document as Overleaf holds it now, or null when it is gone
async function getDocHash(projectId, docId) {
  try {
    const { lines } = await DocstoreManager.promises.getDoc(projectId, docId)
    return docHash(lines)
  } catch (err) {
    if (err instanceof Errors.NotFoundError) return null
    throw err
  }
}

/**
 * Per-path content hashes of the project as Overleaf holds it now: a document
 * hashes its text, a file its stored hash. A sync compares the map taken when it
 * wrote the working tree with one taken just before it applies remote changes;
 * a path that differs was edited in the editor meanwhile and must not be
 * overwritten.
 */
async function snapshotProject(projectId) {
  const entities = await ProjectEntityHandler.promises.getAllEntities(projectId)
  const docs = await DocstoreManager.promises.getAllDocs(projectId)
  const docsById = new Map()
  for (const doc of Array.isArray(docs) ? docs : []) {
    if (doc && doc._id) docsById.set(String(doc._id), doc)
  }
  const snapshot = new Map()
  for (const { path: entityPath, doc } of entities.docs || []) {
    const relPath = entityPath.replace(/^\/+/, '')
    const lines = docsById.get(String(doc._id))?.lines ?? []
    snapshot.set(relPath, docTarget(doc, lines))
  }
  for (const { path: entityPath, file } of entities.files || []) {
    const relPath = entityPath.replace(/^\/+/, '')
    snapshot.set(relPath, { id: String(file._id), hash: `file:${file.hash}` })
  }
  return snapshot
}

// Writes current Overleaf content into destDir (the git working tree).
// The caller must flush document-updater first
// (DocumentUpdaterHandler.promises.flushProjectToMongo). When `snapshot` is a
// Map it is filled with the hash of every entity, written or not, so that it
// matches snapshotProject.
// keep: paths Overleaf refused. Their remote files stay in the clone, so the next
// commit does not delete them from the remote.
async function materializeProject(projectId, destDir, { snapshot, keep } = {}) {
  const limits = _limits()
  const entities = await ProjectEntityHandler.promises.getAllEntities(projectId)
  const entryCount = (entities.docs || []).length + (entities.files || []).length
  if (entryCount > limits.maxEntries) {
    throw _tooLarge(
      `project has ${entryCount} files, the git sync limit is ${limits.maxEntries}`
    )
  }
  const manifest = []
  const symlinkPaths = await SyncEngine.promises.getSymlinkPaths(destDir)
  let totalBytes = 0

  const docs = await DocstoreManager.promises.getAllDocs(projectId)
  const docsById = new Map()
  for (const doc of Array.isArray(docs) ? docs : []) {
    if (doc && doc._id) docsById.set(String(doc._id), doc)
  }

  for (const { path: entityPath, doc } of entities.docs || []) {
    const relPath = entityPath.replace(/^\/+/, '')
    const docData = docsById.get(String(doc._id))
    const lines = docData?.lines !== undefined ? docData.lines : []
    snapshot?.set(relPath, docTarget(doc, lines))
    const absPath = await resolveSafeWritePath(destDir, relPath, symlinkPaths)
    if (!absPath) continue
    await fs.mkdir(path.dirname(absPath), { recursive: true })
    const bytes = await encodeLike(absPath, lines)
    totalBytes += bytes.length
    _checkBytes(totalBytes, limits.maxBytes)
    await fs.writeFile(absPath, bytes)
    manifest.push(relPath)
  }

  // Overleaf's file hash is git's blob id, so a file the index already holds
  // with the same id is in place and need not be downloaded again.
  const blobIds = await SyncEngine.promises.getBlobIds(destDir)
  for (const { path: entityPath, file } of entities.files || []) {
    const relPath = entityPath.replace(/^\/+/, '')
    snapshot?.set(relPath, { id: String(file._id), hash: `file:${file.hash}` })
    const absPath = await resolveSafeWritePath(destDir, relPath, symlinkPaths)
    if (!absPath) continue
    if (blobIds.get(relPath) === String(file.hash) && (await _isRegularFile(absPath))) {
      manifest.push(relPath)
      continue
    }
    await fs.mkdir(path.dirname(absPath), { recursive: true })
    const { stream } = await HistoryManager.promises.requestBlobWithProjectId(
      projectId,
      file.hash,
      'GET'
    )
    // Counts bytes as they stream, so an oversized blob is cut off mid-copy
    // rather than written in full.
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        totalBytes += chunk.length
        if (totalBytes > limits.maxBytes) {
          callback(
            _tooLarge(`project content exceeds the git sync limit of ${limits.maxBytes} bytes`)
          )
          return
        }
        callback(null, chunk)
      },
    })
    await pipeline(stream, counter, createWriteStream(absPath))
    manifest.push(relPath)
  }

  // remove on-disk files that no longer exist in Overleaf
  const onDisk = await readProjectTree(destDir, symlinkPaths)
  const manifestSet = new Set(manifest.map(p => p.replace(/\\/g, '/')))
  for (const entry of onDisk) {
    if (manifestSet.has(entry.relPath.replace(/\\/g, '/'))) continue
    if (_isRepoManaged(entry) || keep?.has(entry.relPath)) continue
    const absPath = _safePath(destDir, entry.relPath)
    if (absPath) {
      await fs.rm(absPath, { force: true }).catch(() => {})
    }
  }

  return manifest
}

async function readProjectTree(repoDir, symlinkPaths) {
  symlinkPaths ??= await SyncEngine.promises.getSymlinkPaths(repoDir)
  const limits = _limits()
  const entries = []
  let totalBytes = 0
  async function walk(dir, prefix) {
    const dirents = await fs.readdir(dir, { withFileTypes: true })
    // Git has no empty folders: this is a submodule, listed so that it is reported
    if (dirents.length === 0 && prefix) {
      entries.push({ relPath: prefix, sizeBytes: 0, symlinkTarget: null })
    }
    for (const dirent of dirents) {
      const relPath = prefix ? `${prefix}/${dirent.name}` : dirent.name
      if (relPath === '.git' || relPath.startsWith('.git/')) continue
      const absPath = path.join(dir, dirent.name)
      if (dirent.isSymbolicLink()) {
        const target = await fs.readlink(absPath)
        entries.push({ relPath, sizeBytes: 0, symlinkTarget: target })
      } else if (symlinkPaths.has(relPath)) {
        entries.push({ relPath, sizeBytes: 0, symlinkTarget: null, isSymlink: true })
      } else if (dirent.isDirectory()) {
        await walk(absPath, relPath)
      } else if (dirent.isFile()) {
        const stat = await fs.stat(absPath)
        entries.push({ relPath, sizeBytes: stat.size, symlinkTarget: null })
        totalBytes += stat.size
      }
      if (entries.length > limits.maxEntries) {
        throw _tooLarge(
          `repository exceeds the git sync limit of ${limits.maxEntries} files`
        )
      }
      _checkBytes(totalBytes, limits.maxBytes)
    }
  }
  await walk(repoDir, '')
  return entries
}

const ProjectContentIO = {
  promises: { materializeProject, readProjectTree, snapshotProject, getDocHash },
}

export default ProjectContentIO
