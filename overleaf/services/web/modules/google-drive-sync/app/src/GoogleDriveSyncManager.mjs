import { hasGoogleDriveAccess } from './GoogleDriveAccess.mjs'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import logger from '@overleaf/logger'
import OError from '@overleaf/o-error'
import Settings from '@overleaf/settings'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import GoogleDriveClient from './GoogleDriveClient.mjs'
import GoogleDriveOAuthManager from './GoogleDriveOAuthManager.mjs'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectCreationHandler from '../../../../app/src/Features/Project/ProjectCreationHandler.mjs'
import ProjectDeleter from '../../../../app/src/Features/Project/ProjectDeleter.mjs'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import ProjectRootDocManager from '../../../../app/src/Features/Project/ProjectRootDocManager.mjs'
import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import { driveTarget, reconcileDrive } from './DriveReconciliation.mjs'
import { checkPath, conflictPathFor, hasDeletionProof } from '../../../file-sync/app/src/FileSyncCore.mjs'

/**
 * Regex matching LaTeX compilation artifacts and temporary build files.
 */
const IGNORED_EXTENSIONS_REGEX =
  /\.(aux|log|toc|out|synctex\.gz|fls|fdb_latexmk|bbl|blg|nav|snm|vrb|dvi|ps|lof|lot)$/i

/**
 * Operating system and version control noise files to ignore.
 */
const OS_NOISE_FILES = new Set([
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  '.git',
])

/**
 * Known binary file extensions.
 */
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.pdf',
  '.eps',
  '.bmp',
  '.tiff',
  '.tif',
  '.ico',
  '.svgz',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp4',
  '.webm',
  '.mp3',
  '.wav',
  '.ogg',
  '.exe',
  '.bin',
  '.dat',
])

/**
 * Common MIME types by extension.
 */
const TEXT_EXTENSIONS = new Set([
  '.tex',
  '.bib',
  '.sty',
  '.cls',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.tikz',
  '.dtx',
  '.ins',
  '.rnw',
])

const MIME_TYPES = {
  '.tex': 'text/x-tex',
  '.latex': 'text/x-tex',
  '.bib': 'text/plain',
  '.sty': 'text/plain',
  '.cls': 'text/plain',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.eps': 'application/postscript',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
}

/**
 * Safely converts string / ObjectId to an ObjectId instance if valid.
 *
 * @param {string|ObjectId} id
 * @returns {ObjectId|string}
 */
function _toObjectId(id) {
  if (!id) return null
  if (typeof id === 'object' && id._bsontype === 'ObjectID') {
    return id
  }
  if (typeof id === 'string' && ObjectId?.isValid?.(id)) {
    try {
      return new ObjectId(id)
    } catch {
      return id
    }
  }
  return id
}

/**
 * Normalizes relative entity paths by stripping leading slashes and standardizing separators.
 *
 * @param {string} p
 * @returns {string}
 */
function normalizePath(p) {
  if (!p || typeof p !== 'string') return ''
  return p.replace(/^[/\\]+/, '').replace(/[/\\]+/g, '/')
}

/**
 * Encodes a relative file path for use as a MongoDB field name.
 *
 * Mongo forbids `.` and `$` in field names, and file paths contain both, so
 * `pendingChanges` is keyed by this encoding rather than the raw path.
 * Percent-encoding `%` first keeps the transform reversible.
 *
 * @param {string} filePath
 * @returns {string}
 */
function encodePathKey(filePath) {
  return normalizePath(filePath)
    .replace(/%/g, '%25')
    .replace(/\./g, '%2E')
    .replace(/\$/g, '%24')
}

/**
 * Inverse of encodePathKey.
 *
 * @param {string} key
 * @returns {string}
 */
function decodePathKey(key) {
  return String(key)
    .replace(/%2E/g, '.')
    .replace(/%24/g, '$')
    .replace(/%25/g, '%')
}

// Upper bound on the entries listed from one Drive folder tree, so an enormous
// folder cannot exhaust memory during a single sync.
const MAX_DRIVE_LIST_ENTRIES = 10000

// Project locks are leases. They are renewed while the holder is working, so a
// long sync or flush keeps its lock rather than silently losing it at expiry.
const PROJECT_LOCK_TTL_MS = 60 * 1000
const PROJECT_LOCK_HEARTBEAT_MS = 20 * 1000

// Lease on one user's inbound poll. It stops two web instances (or a poll and a
// webhook) from applying the same Drive changes twice, which would create
// duplicate projects.
const POLL_LEASE_MS = 10 * 60 * 1000
const POLL_LEASE_HEARTBEAT_MS = POLL_LEASE_MS / 3

const DRIVE_FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder'
// Reason recorded when a linked project's Drive folder is trashed or deleted.
const DRIVE_FOLDER_TRASHED = 'drive_folder_trashed'
const DRIVE_NATIVE_MIME_PREFIX = 'application/vnd.google-apps.'
const DEFAULT_MAX_IMPORT_BYTES = 50 * 1024 * 1024

function _maxImportBytes() {
  return Settings.maxUploadSize || DEFAULT_MAX_IMPORT_BYTES
}

/**
 * Escapes a value for use inside a single-quoted Drive `q` string literal.
 *
 * @param {string} value
 * @returns {string}
 */
function _escapeDriveQuery(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
}

/**
 * Makes a Drive item name safe to use as a single path segment. Drive allows
 * '/' in names, and '.' or '..' as names; any of those would create nested
 * folders or escape the project's own tree.
 *
 * @param {string} name
 * @returns {string}
 */
function _sanitizeDriveName(name) {
  const cleaned = String(name ?? '').replace(/[/\\]/g, '_')
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? '_' : cleaned
}

/**
 * Records a Drive file that was skipped because Overleaf cannot store its name.
 * The UI reads skippedFiles; the cursor still moves past the file.
 */
async function _recordSkippedDriveFile(projectId, file, cleanPath, reason) {
  logger.warn(
    { projectId, path: cleanPath, driveFileId: file.id, reason },
    'GoogleDriveSync: skipping Drive file that Overleaf cannot store'
  )
  await db.googleDriveProjectStates.updateOne(
    { projectId: _toObjectId(projectId) },
    {
      $push: {
        skippedFiles: {
          $each: [{ path: cleanPath, driveFileId: file.id, reason, skippedAt: new Date() }],
          $slice: -20,
        },
      },
    }
  )
}

/**
 * Whether a Drive file can be mirrored into Overleaf. Google's own document
 * types have no binary content to download, and oversized files would be
 * buffered whole in memory.
 *
 * @param {object} file
 * @param {number} maxBytes
 * @returns {boolean}
 */
function _isDownloadableDriveFile(file, maxBytes) {
  if (!file || file.mimeType === DRIVE_FOLDER_MIME_TYPE) return false
  if (file.mimeType?.startsWith(DRIVE_NATIVE_MIME_PREFIX)) return false
  if (file.size != null && Number(file.size) > maxBytes) return false
  return true
}

/**
 * Builds an error that callers can recognise as an authorization failure.
 *
 * @param {string} message
 * @param {object} info
 * @returns {OError}
 */
function _forbidden(message, info) {
  const err = new OError(message, info)
  err.code = 'forbidden'
  return err
}

function _lockIsFree(now) {
  return {
    $or: [
      { isSyncing: { $ne: true } },
      { lockExpiresAt: { $lt: now } },
      { lockExpiresAt: null },
      { lockExpiresAt: { $exists: false } },
    ],
  }
}

/**
 * Keeps the given project locks alive while the caller works on them. Each
 * renewal is fenced on the lock token, so a holder whose lease expired and was
 * taken over cannot extend the new holder's lease. The caller must invoke the
 * returned function before releasing the locks.
 *
 * @param {Array<{projectId: string|ObjectId, token: string}>} locks
 * @returns {() => void} stop function
 */
function startProjectLockHeartbeat(locks) {
  const timer = setInterval(() => {
    for (const { projectId, token } of locks) {
      db.googleDriveProjectStates
        .updateOne(
          { projectId: _toObjectId(projectId), lockToken: token },
          {
            $set: {
              lockExpiresAt: new Date(Date.now() + PROJECT_LOCK_TTL_MS),
            },
          }
        )
        .catch(err => {
          logger.warn(
            { err, projectId },
            'Failed to renew Google Drive project lock'
          )
        })
    }
  }, PROJECT_LOCK_HEARTBEAT_MS)
  timer.unref()
  return () => clearInterval(timer)
}

function _splitDriveDocLines(buffer) {
  return (buffer.toString('utf8') || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
}

function _normalizeDocText(str) {
  return (str || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd()
}

/**
 * True when the Overleaf entity changed since the last sync. Without a base
 * (never mapped) it counts as changed.
 */
function _overleafChangedSince(lastMapped, ovEntity) {
  if (!lastMapped) return true
  return ovEntity.type === 'doc'
    ? lastMapped.rev !== ovEntity.rev
    : lastMapped.overleafHash !== ovEntity.hash
}

/**
 * True when the Drive file differs from the last synced checksum. An unmapped
 * Drive file has no base, so it counts as changed and is compared by content.
 */
function _driveChangedSince(lastMapped, driveFile) {
  if (!driveFile) return false
  if (!lastMapped) return true
  return lastMapped.md5Checksum !== driveFile.md5Checksum
}

function _syncedFileMapEntry(driveFile, entity, rev) {
  const base = {
    driveFileId: driveFile.id,
    md5Checksum: driveFile.md5Checksum,
    modifiedTime: driveFile.modifiedTime
      ? new Date(driveFile.modifiedTime)
      : new Date(),
    entityId: entity.id,
  }
  if (entity.type === 'doc') {
    return { ...base, rev: rev ?? null, entityType: 'doc' }
  }
  return {
    ...base,
    rev: null,
    entityType: 'file',
    overleafHash: entity.hash ?? null,
  }
}

function _httpStatusOf(err) {
  return (
    err?.response?.status ??
    err?.info?.status ??
    err?.status ??
    (typeof err?.statusCode === 'number' ? err.statusCode : null)
  )
}

/**
 * Positive evidence about one Drive file id. Only 'gone' (404 or trashed)
 * proves a deletion. 'present' means the file exists. 'error' means nothing
 * can be concluded, so the caller must change nothing.
 *
 * @returns {Promise<{ state: 'gone' | 'present' | 'error', meta?: object }>}
 */
async function _driveFileState(userId, driveFileId) {
  try {
    const meta = await GoogleDriveClient.getFileMetadata(userId, driveFileId)
    if (!meta) return { state: 'error' }
    if (meta.trashed) return { state: 'gone', reason: 'trashed', meta }
    return { state: 'present', meta }
  } catch (err) {
    if (_httpStatusOf(err) === 404) return { state: 'gone', reason: 'not_found' }
    return { state: 'error', err }
  }
}

/**
 * Whether the linked project folder is still readable. Google answers 404 for a
 * file we lost access to as well as for a deleted one, so a 404 counts as proof
 * only while this is true.
 */
async function _driveFolderAccessible(userId, folderId) {
  try {
    const meta = await GoogleDriveClient.getFileMetadata(userId, folderId, 'id,trashed')
    return Boolean(meta) && !meta.trashed
  } catch {
    return false
  }
}

/** Deletion of the Overleaf copy needs proof, see hasDeletionProof in the file-sync core. */
async function _driveDeletionProven(userId, probe, folderId) {
  const accessible =
    probe?.reason === 'not_found' ? await _driveFolderAccessible(userId, folderId) : false
  return hasDeletionProof(probe, accessible)
}

/** Clears a skip notice for a file that has now synced (or was removed). */
async function _clearSkippedFile(projectId, cleanPath) {
  await db.googleDriveProjectStates.updateOne(
    { projectId: _toObjectId(projectId) },
    { $pull: { skippedFiles: { path: cleanPath } } }
  )
}

/** True when the project copy has edits that have not reached Drive yet. */
function _hasPendingEdit(state, filePath) {
  return Boolean(state?.pendingChanges?.[encodePathKey(filePath)])
}

/** True when the Drive bytes are the same content as the Overleaf entity. */
function _driveMatchesOverleaf(driveBuffer, ovEntity) {
  if (ovEntity.type === 'doc') {
    return (
      _normalizeDocText(driveBuffer.toString('utf8')) ===
      _normalizeDocText((ovEntity.lines || []).join('\n'))
    )
  }
  return Boolean(ovEntity.hash) && _gitBlobHash(driveBuffer) === ovEntity.hash
}

/** Overleaf entity for a path, read through the per-poll cache. */
async function _pollOverleafEntity(cache, projectId, cleanPath) {
  const allDocs = await _getPollProjectDocsById(cache, projectId)
  const entities = await _getPollProjectEntities(cache, projectId)
  const docEntry = entities.docsByPath.get(cleanPath)
  if (docEntry) {
    const docContent = allDocs.get(docEntry.doc?._id?.toString())
    return {
      type: 'doc',
      id: docEntry.doc?._id,
      lines: docContent?.lines || [],
      rev: docContent?.rev ?? 0,
    }
  }
  const fileEntry = entities.filesByPath.get(cleanPath)
  if (fileEntry) {
    return { type: 'file', id: fileEntry.file?._id, hash: fileEntry.file?.hash }
  }
  return null
}

/** Moves and/or renames an existing project entity, keeping its history. */
async function _moveProjectEntity(projectId, ovEntity, oldPath, newPath, userObjectId) {
  const entityType = ovEntity.type === 'doc' ? 'doc' : 'file'
  const oldDir = path.posix.dirname(oldPath)
  const newDir = path.posix.dirname(newPath)
  if (newDir !== oldDir) {
    const newFolderId = await _ensureFolderPathInOverleaf(projectId, newDir, userObjectId)
    await EditorController.promises.moveEntity(
      projectId, ovEntity.id, newFolderId, entityType, userObjectId, 'google-drive'
    )
  }
  const newName = path.posix.basename(newPath)
  if (path.posix.basename(oldPath) !== newName) {
    await EditorController.promises.renameEntity(
      projectId, ovEntity.id, entityType, newName, userObjectId, 'google-drive'
    )
  }
}

function _gitBlobHash(buffer) {
  return crypto
    .createHash('sha1')
    .update(`blob ${buffer.length}\x00`)
    .update(buffer)
    .digest('hex')
}

/**
 * Writes Drive content into the project at targetPath (creates or replaces).
 * Returns the entity id and, for documents, the new revision when known.
 */
async function _applyDriveVersion(
  projectId,
  userObjectId,
  targetPath,
  isBinary,
  driveBuffer,
  current
) {
  if (isBinary) {
    const tempDir = process.env.TMPDIR || os.tmpdir()
    const tempFilePath = path.join(
      tempDir,
      `gdrive_sync_${crypto.randomBytes(8).toString('hex')}_${path.basename(targetPath)}`
    )
    await fs.promises.writeFile(tempFilePath, driveBuffer)
    try {
      const res = await EditorController.promises.upsertFileWithPath(
        projectId,
        toElementPath(targetPath),
        tempFilePath,
        null,
        'google-drive',
        userObjectId,
        driveTarget(current)
      )
      return {
        entityId: res?.file?._id || res?._id,
        rev: null,
        overleafHash: _gitBlobHash(driveBuffer),
      }
    } finally {
      try {
        await fs.promises.unlink(tempFilePath)
      } catch {}
    }
  }
  const res = await EditorController.promises.upsertDocWithPath(
    projectId,
    toElementPath(targetPath),
    _splitDriveDocLines(driveBuffer),
    'google-drive',
    userObjectId,
    driveTarget(current)
  )
  return { entityId: res?.doc?._id, rev: res?.doc?.rev ?? res?.rev ?? null }
}

function driveOperations(projectId, userId, editorUserId) {
  return {
    mapEntry: _syncedFileMapEntry,
    matches: _driveMatchesOverleaf,
    download: id => GoogleDriveClient.downloadFileBuffer(userId, id, _maxImportBytes()),
    async apply(target, bytes, current, file) {
      const binary = current ? current.type === 'file' : isBinaryFile(target, file?.mimeType)
      const result = await _applyDriveVersion(projectId, editorUserId, target, binary, bytes, current)
      return {
        id: result.entityId ?? current?.id,
        type: binary ? 'file' : 'doc',
        hash: result.overleafHash,
        rev: result.rev,
      }
    },
    async push(target, entity, forceCreate) {
      const result = entity.type === 'doc'
        ? await handleOutboundDocUpdate(projectId, entity.id, target, entity.rev, { forceCreate })
        : await handleOutboundFileUpdate(projectId, entity.id, target, entity.hash, { forceCreate })
      if (!result?.fileMapEntry) throw new Error('Drive link unavailable')
      return result.fileMapEntry
    },
    removeLocal: (target, entity) => EditorController.promises.deleteEntityWithPath(
      projectId, toElementPath(target), 'google-drive', editorUserId, driveTarget(entity)
    ),
    removeRemote: id => GoogleDriveClient.deleteFile(userId, id),
  }
}


/**
 * Acquires locks for as many of the given projects as are free. Busy projects
 * are returned separately so callers can apply changes to the unlocked ones
 * and defer changes targeting busy projects until the next poll.
 *
 * @param {Array<string|ObjectId>} projectIds
 * @returns {Promise<{ lockedIds: Array<{projectId: string|ObjectId, token: string}>, busyProjectIds: Set<string> }>}
 */
async function _acquireAvailableProjectLocks(projectIds) {
  const lockedIds = []
  const busyProjectIds = new Set()
  // One write takes every free project; the others go through the single lock.
  const sharedToken = crypto.randomUUID()
  let taken = []
  if (projectIds.length > 1) {
    try {
      const lockExpiresAt = new Date(Date.now() + PROJECT_LOCK_TTL_MS)
      await db.googleDriveProjectStates.updateMany(
        { projectId: { $in: projectIds }, ..._lockIsFree(new Date()) },
        { $set: { isSyncing: true, lockExpiresAt, lockToken: sharedToken } }
      )
      taken = await db.googleDriveProjectStates.find(
        { projectId: { $in: projectIds }, lockToken: sharedToken },
        { projection: { projectId: 1 } }
      ).toArray()
    } catch (err) {
      logger.warn({ err }, 'Failed to acquire project locks together')
    }
  }
  const takenIds = new Set(taken.map(state => String(state.projectId)))
  for (const projectId of projectIds) {
    const token = takenIds.has(String(projectId))
      ? sharedToken
      : await acquireProjectLock(projectId)
    if (token) {
      lockedIds.push({ projectId, token })
    } else {
      busyProjectIds.add(String(projectId))
    }
  }
  return { lockedIds, busyProjectIds }
}

/**
 * Which of the projects the user owns, read fresh. An owner can always write,
 * and their Drive access is the account's own, so these need no check each.
 */
async function _ownedProjectIds(userId, projectIds) {
  if (!projectIds.length) return new Set()
  const owned = await db.projects
    .find(
      {
        _id: { $in: projectIds.map(_toObjectId) },
        owner_ref: _toObjectId(userId),
      },
      { projection: { _id: 1 } }
    )
    .toArray()
  return new Set(owned.map(project => String(project._id)))
}

/**
 * Whether the user can still write to the project. A Drive link outlives access:
 * a collaborator can be removed while their Drive stays linked.
 *
 * @param {string|ObjectId} userId
 * @param {string|ObjectId} projectId
 * @returns {Promise<boolean>}
 */
async function _userCanWriteProject(userId, projectId) {
  try {
    return Boolean(
      await AuthorizationManager.promises.canUserWriteProjectContent(
        userId,
        projectId
      )
    )
  } catch (err) {
    logger.warn(
      { err, userId, projectId },
      'Could not check write access for Google Drive sync'
    )
    return false
  }
}

/**
 * Refuses a sync unless the user may write to the project and is either its
 * owner or the account already linked to it. Without this, any collaborator with
 * write access could re-point the owner's project at their own Drive.
 *
 * @param {string|ObjectId} projectId
 * @param {object} project
 * @param {string|ObjectId} userId
 * @returns {Promise<void>}
 */
async function _assertUserMaySyncProject(projectId, project, userId) {
  if (!(await _userCanWriteProject(userId, projectId))) {
    throw _forbidden('Not permitted to sync this project to Google Drive', {
      projectId,
      userId,
    })
  }
  if (String(project?.owner_ref) === String(userId)) {
    return
  }
  const state = await db.googleDriveProjectStates.findOne(
    { projectId: _toObjectId(projectId) },
    { projection: { userId: 1 } }
  )
  if (state && String(state.userId) === String(userId)) {
    return
  }
  throw _forbidden(
    'Only the project owner can link this project to Google Drive',
    { projectId, userId }
  )
}

async function hasProjectAccess(projectId, userId, project) {
  project ||= await ProjectGetter.promises.getProject(projectId, { owner_ref: 1 })
  if (!project?.owner_ref || !userId) return false
  if (!(await hasGoogleDriveAccess(project.owner_ref))) return false
  return String(project.owner_ref) === String(userId) ||
    await hasGoogleDriveAccess(userId)
}

/** The access checks of a manual sync, made before anything is spent on it. */
async function assertUserMayManageProjectSync(projectId, userId) {
  const project = await ProjectGetter.promises.getProject(projectId, { owner_ref: 1 })
  if (!project) throw _forbidden('Project not found', { projectId, userId })
  await _assertUserMaySyncProject(projectId, project, userId)
  await assertProjectAccess(projectId, userId, project)
}

async function assertProjectAccess(projectId, userId, project) {
  if (!(await hasProjectAccess(projectId, userId, project))) {
    const err = _forbidden('Google Drive sync is disabled by an administrator', { projectId, userId })
    err.code = 'disabled_by_admin'
    throw err
  }
}

/**
 * Takes the inbound-poll lease for a user.
 *
 * @param {ObjectId} userObjectId
 * @returns {Promise<boolean>} false if another poll holds the lease
 */
async function _claimPollLease(userObjectId) {
  const now = new Date()
  const token = crypto.randomUUID()
  const result = await db.googleDriveUserCredentials.updateOne(
    {
      user_id: userObjectId,
      $or: [
        { pollLeaseExpiresAt: { $exists: false } },
        { pollLeaseExpiresAt: null },
        { pollLeaseExpiresAt: { $lt: now } },
      ],
    },
    {
      $set: {
        pollLeaseExpiresAt: new Date(now.getTime() + POLL_LEASE_MS),
        pollLeaseToken: token,
      },
    }
  )
  return (result?.matchedCount ?? 0) > 0 ? token : null
}

/**
 * @param {ObjectId} userObjectId
 * @returns {Promise<void>}
 */
async function _releasePollLease(userObjectId, token) {
  // Fenced on the token: a holder whose lease expired must not clear a newer lease.
  await db.googleDriveUserCredentials.updateOne(
    { user_id: userObjectId, pollLeaseToken: token },
    { $unset: { pollLeaseExpiresAt: '', pollLeaseToken: '' } }
  )
}

/**
 * Extends the poll lease while a long poll runs. Fenced on the token, so an
 * expired holder cannot extend a lease that another poll now owns.
 *
 * @returns {() => void} stop function
 */
function _startPollLeaseRenewal(userObjectId, token) {
  const timer = setInterval(() => {
    db.googleDriveUserCredentials
      .updateOne(
        { user_id: userObjectId, pollLeaseToken: token },
        { $set: { pollLeaseExpiresAt: new Date(Date.now() + POLL_LEASE_MS) } }
      )
      .catch(err => {
        logger.warn({ err, userId: userObjectId }, 'Failed to renew Google Drive poll lease')
      })
  }, POLL_LEASE_HEARTBEAT_MS)
  timer.unref()
  return () => clearInterval(timer)
}

const BACKOFF_BASE_MS = 5 * 60 * 1000
const BACKOFF_MAX_MS = 60 * 60 * 1000

/**
 * Unlinks a project from its Drive folder. Sync stops (the outbound worker
 * skips suspended states and the poll ignores unlinked ones), but no Overleaf
 * entities are deleted. The status fields tell the UI why sync stopped.
 *
 * @param {string|ObjectId} projectId
 * @param {string} reason
 * @returns {Promise<void>}
 */
async function _markProjectUnlinked(projectId, reason) {
  const now = new Date()
  const message =
    reason === DRIVE_FOLDER_TRASHED
      ? 'The linked Google Drive folder was trashed or deleted. Sync has stopped; Overleaf files were kept.'
      : 'Google Drive sync has stopped for this project.'
  await db.googleDriveProjectStates.updateOne(
    { projectId: _toObjectId(projectId) },
    {
      $set: {
        unlinked: true,
        unlinkReason: reason,
        unlinkedAt: now,
        syncSuspended: true,
        suspendReason: reason,
        syncStatus: 'error',
        lastError: message,
        updatedAt: now,
      },
      $unset: { pendingChanges: '', outboundDirtyAt: '' },
    }
  )
}

/**
 * Records a sync failure for a project and puts it into an exponential
 * backoff window that every worker honours.
 *
 * @param {string|ObjectId} projectId
 * @param {Error} err
 * @returns {Promise<void>}
 */
async function recordSyncFailure(projectId, err) {
  const projectObjectId = _toObjectId(projectId)
  const existing = await db.googleDriveProjectStates.findOne({
    projectId: projectObjectId,
  })
  const failures = (existing?.consecutiveFailures || 0) + 1
  const backoffMs = Math.min(
    BACKOFF_BASE_MS * Math.pow(2, failures - 1),
    BACKOFF_MAX_MS
  )

  await db.googleDriveProjectStates.updateOne(
    { projectId: projectObjectId },
    {
      $set: {
        consecutiveFailures: failures,
        backoffUntil: new Date(Date.now() + backoffMs),
        syncStatus: 'error',
        lastOutboundError: err?.message || String(err),
      },
    }
  )

  logger.warn(
    { projectId, failures, backoffMs, err },
    'GoogleDriveSync: project entering backoff after sync failure'
  )
}

/**
 * Clears a project's failure state after a successful sync.
 *
 * @param {string|ObjectId} projectId
 * @returns {Promise<void>}
 */
async function clearSyncFailure(projectId) {
  await db.googleDriveProjectStates.updateOne(
    { projectId: _toObjectId(projectId) },
    {
      $set: { consecutiveFailures: 0 },
      $unset: { backoffUntil: '', lastOutboundError: '' },
    }
  )
}

/**
 * Converts a normalizePath()-style relative path (no leading slash) into the
 * leading-slash form that ProjectEntityUpdateHandler's upsertDocWithPath /
 * upsertFileWithPath / deleteEntityWithPath expect for their elementPath
 * argument.
 *
 * Without the leading slash, Node's `path.dirname()` on a root-level file
 * (e.g. "main.tex") returns "." rather than "/". mkdirp() only special-cases
 * "/" as the project root - not "." - so it runs "." through per-segment
 * filename validation, which rejects a bare "." and throws
 * InvalidNameError('invalid element name'). That silently fails every
 * root-level file synced from Google Drive.
 *
 * @param {string} relativePath
 * @returns {string}
 */
function toElementPath(relativePath) {
  return `/${normalizePath(relativePath)}`
}

/**
 * Determines if a file path matches ignored LaTeX compilation artifacts or OS noise files.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function isIgnoredFile(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return true
  }
  const cleanPath = filePath.trim()
  if (!cleanPath) {
    return true
  }

  // Check if any segment is an OS noise file or .git directory
  const segments = cleanPath.split(/[/\\]/)
  for (const segment of segments) {
    const segLower = segment.toLowerCase()
    if (OS_NOISE_FILES.has(segLower) || segLower.startsWith('.git')) {
      return true
    }
  }

  const baseName = path.basename(cleanPath)
  if (OS_NOISE_FILES.has(baseName.toLowerCase())) {
    return true
  }

  // Check LaTeX ignored extensions (including compound .synctex.gz)
  if (IGNORED_EXTENSIONS_REGEX.test(cleanPath)) {
    return true
  }

  return false
}

/**
 * Checks if a file is considered binary based on extension and MIME type.
 *
 * @param {string} filePath
 * @param {string} [mimeType]
 * @returns {boolean}
 */
function isBinaryFile(filePath, mimeType) {
  const ext = path.extname(filePath || '').toLowerCase()
  if (BINARY_EXTENSIONS.has(ext)) {
    return true
  }
  if (mimeType) {
    if (
      mimeType.startsWith('text/') ||
      mimeType === 'application/x-latex' ||
      mimeType === 'application/x-tex' ||
      mimeType === 'application/json' ||
      mimeType === 'application/javascript'
    ) {
      return false
    }
    if (
      mimeType.startsWith('image/') ||
      mimeType === 'application/pdf' ||
      mimeType === 'application/zip' ||
      mimeType === 'application/octet-stream'
    ) {
      if (TEXT_EXTENSIONS.has(ext)) {
        return false
      }
      return true
    }
  }
  return false
}

/**
 * Returns the MIME type for a file name.
 *
 * @param {string} fileName
 * @returns {string}
 */
function _getMimeType(fileName) {
  const ext = path.extname(fileName || '').toLowerCase()
  return MIME_TYPES[ext] || 'application/octet-stream'
}

/**
 * Generates a conflict copy path for concurrent edits:
 * `<baseName> (Google Drive Conflict YYYY-MM-DD-HHmm).<ext>`
 *
 * @param {string} filePath
 * @param {Date} [date=new Date()]
 * @returns {string}
 */
function generateConflictPath(filePath, date = new Date()) {
  return conflictPathFor(normalizePath(filePath), 'Google Drive', date)
}

/**
 * Acquires a distributed project lock for Google Drive synchronization.
 *
 * The lock is owner-fenced: the returned token must be passed to
 * releaseProjectLock and startProjectLockHeartbeat, and those only act while
 * the stored token still matches. An expired lease that another caller has
 * taken over is therefore never released or renewed by its former holder.
 *
 * @param {string|ObjectId} projectId
 * @param {number} [ttlMs=60000]
 * @returns {Promise<string|null>} the lock token, or null if the lock is busy
 */
async function acquireProjectLock(projectId, ttlMs = 60000) {
  const projectObjectId = _toObjectId(projectId)
  const now = new Date()
  const lockExpiresAt = new Date(now.getTime() + ttlMs)
  const token = crypto.randomUUID()

  try {
    const result = await db.googleDriveProjectStates.findOneAndUpdate(
      {
        projectId: projectObjectId,
        ..._lockIsFree(now),
      },
      {
        $set: {
          isSyncing: true,
          lockExpiresAt,
          lockToken: token,
        },
      },
      {
        returnDocument: 'after',
      }
    )

    const doc = result?.value || result
    if (doc && (doc.projectId || doc._id)) {
      return token
    }

    const existing = await db.googleDriveProjectStates.findOne({
      projectId: projectObjectId,
    })

    if (!existing) {
      try {
        await db.googleDriveProjectStates.insertOne({
          projectId: projectObjectId,
          isSyncing: true,
          lockExpiresAt,
          lockToken: token,
          syncStatus: 'syncing',
          fileMap: {},
          createdAt: now,
          updatedAt: now,
        })
        return token
      } catch {
        return null
      }
    }

    return null
  } catch (err) {
    logger.warn({ err, projectId }, 'Failed to acquire project lock')
    return null
  }
}

/**
 * Releases a distributed project lock, but only if the caller still holds it.
 *
 * @param {string|ObjectId} projectId
 * @param {string} token the token returned by acquireProjectLock
 * @returns {Promise<boolean>} false if the lock was not held by this token
 */
async function releaseProjectLock(projectId, token) {
  if (!token) {
    return false
  }
  const projectObjectId = _toObjectId(projectId)
  try {
    const result = await db.googleDriveProjectStates.updateOne(
      { projectId: projectObjectId, lockToken: token },
      {
        $set: {
          isSyncing: false,
          lockExpiresAt: null,
        },
        $unset: { lockToken: '' },
      }
    )
    if (!result?.matchedCount) {
      logger.warn(
        { projectId },
        'Google Drive project lock was no longer held by this owner; not released'
      )
      return false
    }
    return true
  } catch (err) {
    logger.warn({ err, projectId }, 'Failed to release project lock')
    return false
  }
}

/**
 * Enforces a minimum interval between user-triggered manual syncs for a
 * project, independent of the automatic polling / debounced-outbound sync
 * paths (which are expected to run more often than this interval).
 *
 * Uses an atomic findOneAndUpdate so two rapid manual-sync requests for the
 * same project can't both pass the check.
 *
 * @param {string|ObjectId} projectId
 * @param {number} [cooldownMs=60000]
 * @returns {Promise<{allowed: true} | {allowed: false, retryAfterSeconds: number}>}
 */
async function enforceManualSyncCooldown(projectId, cooldownMs) {
  if (cooldownMs == null) {
    cooldownMs = (Settings.googleDrive?.manualSyncCooldownSeconds ?? 60) * 1000
  }
  const projectObjectId = _toObjectId(projectId)
  const now = new Date()
  const cutoff = new Date(now.getTime() - cooldownMs)

  const result = await db.googleDriveProjectStates.findOneAndUpdate(
    {
      projectId: projectObjectId,
      $or: [
        { lastManualSyncAt: { $exists: false } },
        { lastManualSyncAt: null },
        { lastManualSyncAt: { $lt: cutoff } },
      ],
    },
    { $set: { lastManualSyncAt: now } },
    { returnDocument: 'after' }
  )

  const doc = result?.value || result
  if (doc) {
    return { allowed: true }
  }

  const existing = await db.googleDriveProjectStates.findOne({
    projectId: projectObjectId,
  })

  if (!existing || !existing.lastManualSyncAt) {
    // No state document (or no prior manual sync) - nothing to throttle
    // against yet.
    return { allowed: true }
  }

  const elapsedMs =
    now.getTime() - new Date(existing.lastManualSyncAt).getTime()
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((cooldownMs - elapsedMs) / 1000)
  )
  return { allowed: false, retryAfterSeconds }
}

/**
 * Ensures a directory path exists inside a Google Drive parent folder, returning the innermost folder ID.
 *
 * @param {string|ObjectId} userId
 * @param {string} rootParentId
 * @param {string} dirPath
 * @param {string|ObjectId} [projectId]
 * @returns {Promise<string>}
 */
async function _ensureDriveDirectoryPath(
  userId,
  rootParentId,
  dirPath,
  projectId = null
) {
  const parts = dirPath.split(/[/\\]/).filter(Boolean)
  let currentParentId = rootParentId
  let accumulatedPath = ''

  for (const part of parts) {
    accumulatedPath = accumulatedPath ? `${accumulatedPath}/${part}` : part
    currentParentId = await GoogleDriveClient.getOrCreateSubfolder(
      userId,
      currentParentId,
      part
    )
    if (projectId) {
      try {
        await db.googleDriveProjectStates.updateOne(
          { projectId: _toObjectId(projectId) },
          { $set: { [`folderMap.${currentParentId}`]: accumulatedPath } }
        )
      } catch {}
    }
  }

  return currentParentId
}

/**
 * Ensures a directory path exists inside an Overleaf project, returning the destination folder ID.
 *
 * @param {string|ObjectId} projectId
 * @param {string} folderPath - relative folder path (e.g. 'chapters' or 'sub/dir') or '.'
 * @param {string|ObjectId} userId
 * @returns {Promise<string|ObjectId>}
 */
async function _ensureFolderPathInOverleaf(projectId, folderPath, userId) {
  const cleanFolder = normalizePath(folderPath)
  if (!cleanFolder || cleanFolder === '.' || cleanFolder === '/') {
    const project = await ProjectGetter.promises.getProject(projectId, {
      rootFolder: true,
    })
    return project?.rootFolder?.[0]?._id
  }
  const elementPath = toElementPath(cleanFolder)
  const res = await EditorController.promises.mkdirp(
    projectId,
    elementPath,
    userId
  )
  const folder = res?.lastFolder || res?.folder || res
  return folder?._id || folder
}

/**
 * Resolves a Google Drive folder ID to its containing project state and relative path.
 *
 * @param {string|ObjectId} userId
 * @param {string} folderId
 * @param {string} rootFolderId
 * @param {Array<object>} projectStates
 * @param {Record<string, { state: object, relativePath: string }>} folderMap
 * @returns {Promise<{ state: object, relativePath: string } | null>}
 */
async function resolveDriveFolderHierarchy(
  userId,
  folderId,
  rootFolderId,
  projectStates,
  folderMap,
  busyProjectIds = null,
  blockedFolderIds = null
) {
  if (!folderId || folderId === rootFolderId || blockedFolderIds?.has(folderId)) {
    return null
  }
  if (folderMap[folderId]) {
    return folderMap[folderId]
  }

  const matchingState = projectStates.find(st => st.driveFolderId === folderId)
  if (matchingState) {
    const entry = { state: matchingState, relativePath: '' }
    folderMap[folderId] = entry
    return entry
  }

  try {
    const meta = await GoogleDriveClient.getFileMetadata(
      userId,
      folderId,
      'id,name,mimeType,parents,trashed'
    )
    if (!meta || !meta.parents || meta.parents.length === 0) {
      return null
    }

    const parentId = meta.parents[0]
    if (parentId === rootFolderId) {
      const st = projectStates.find(
        s => s.driveFolderId === folderId || (!s.driveFolderId && s.folderName === meta.name)
      )
      if (st) {
        const entry = { state: st, relativePath: '' }
        folderMap[folderId] = entry
        return entry
      }
      return null
    }

    const parentEntry = await resolveDriveFolderHierarchy(
      userId,
      parentId,
      rootFolderId,
      projectStates,
      folderMap,
      busyProjectIds,
      blockedFolderIds
    )

    if (parentEntry && parentEntry.state) {
      const segment = _sanitizeDriveName(meta.name)
      const relPath = parentEntry.relativePath
        ? `${parentEntry.relativePath}/${segment}`
        : segment
      const entry = { state: parentEntry.state, relativePath: relPath }
      folderMap[folderId] = entry

      if (!busyProjectIds?.has(String(parentEntry.state.projectId))) {
        try {
          await db.googleDriveProjectStates.updateOne(
            { projectId: _toObjectId(parentEntry.state.projectId) },
            { $set: { [`folderMap.${folderId}`]: relPath } }
          )
        } catch {}
      }

      return entry
    }
  } catch (err) {
    logger.debug(
      { err, folderId },
      'Could not resolve Google Drive folder hierarchy'
    )
  }

  return null
}

/**
 * Recursively lists all non-trashed files and folders in a Google Drive folder.
 *
 * @param {string|ObjectId} userId
 * @param {string} folderId
 * @returns {Promise<Array<object>>}
 */
/**
 * Recursively lists the non-trashed files and folders in a Google Drive folder.
 *
 * Items that cannot be mirrored (Google-native documents, files over the upload
 * limit) are left out, and names are made safe to use as path segments.
 *
 * @param {string|ObjectId} userId
 * @param {string} folderId
 * @returns {Promise<Array<object>>}
 */
async function listDriveFilesRecursively(userId, folderId) {
  const fileList = []
  const maxBytes = _maxImportBytes()

  async function traverse(currentFolderId, currentPath) {
    const q = `'${_escapeDriveQuery(currentFolderId)}' in parents and trashed = false`
    let pageToken = null
    do {
      const res = await GoogleDriveClient.listFiles(
        userId,
        q,
        'files(id,name,mimeType,parents,trashed,md5Checksum,modifiedTime,size),nextPageToken',
        pageToken
      )
      const files = res.files || []
      for (const file of files) {
        const isFolder = file.mimeType === DRIVE_FOLDER_MIME_TYPE
        if (!isFolder && !_isDownloadableDriveFile(file, maxBytes)) {
          logger.info(
            {
              folderId,
              driveFileId: file.id,
              mimeType: file.mimeType,
              size: file.size,
            },
            'GoogleDriveSync: skipping Drive item that cannot be synced'
          )
          continue
        }
        if (fileList.length >= MAX_DRIVE_LIST_ENTRIES) {
          throw new OError('Google Drive folder has too many items to sync', {
            folderId,
            limit: MAX_DRIVE_LIST_ENTRIES,
          })
        }
        const segment = _sanitizeDriveName(file.name)
        const itemPath = currentPath ? `${currentPath}/${segment}` : segment
        fileList.push({
          ...file,
          relativePath: itemPath,
          isFolder,
        })
        if (isFolder) {
          await traverse(file.id, itemPath)
        }
      }
      pageToken = res.nextPageToken
    } while (pageToken)
  }

  await traverse(folderId, '')
  return fileList
}

/**
 * Pushes a document modification from Overleaf to Google Drive.
 *
 * @param {string|ObjectId} projectId
 * @param {string|ObjectId} docId
 * @param {string} rawPath
 * @param {number} [rev]
 * @returns {Promise<{ success?: boolean, driveFileId?: string, ignored?: boolean, unlinked?: boolean }>}
 */
async function handleOutboundDocUpdate(projectId, docId, rawPath, rev, options = {}) {
  const cleanPath = normalizePath(rawPath)
  if (isIgnoredFile(cleanPath)) {
    return { ignored: true }
  }

  const projectObjectId = _toObjectId(projectId)
  const state = await db.googleDriveProjectStates.findOne({
    projectId: projectObjectId,
  })

  if (!state || !state.driveFolderId || !state.userId) {
    return { unlinked: true }
  }

  const userId = state.userId
  await assertProjectAccess(projectId, userId)
  const { lines, rev: docRev } = await DocstoreManager.promises.getDoc(
    projectId,
    docId
  )

  const docContent = Array.isArray(lines) ? lines.join('\n') : lines || ''
  const contentBuffer = Buffer.from(docContent, 'utf8')

  const dirName = path.posix.dirname(cleanPath)
  const fileName = path.posix.basename(cleanPath)

  let parentFolderId = state.driveFolderId
  if (dirName && dirName !== '.') {
    parentFolderId = await _ensureDriveDirectoryPath(
      userId,
      state.driveFolderId,
      dirName
    )
  }

  const existingEntry = state.fileMap?.[cleanPath]
  const existingFileId = options.forceCreate ? null : existingEntry?.driveFileId || null

  const uploadRes = await GoogleDriveClient.uploadFile(
    userId,
    parentFolderId,
    fileName,
    contentBuffer,
    'text/plain',
    existingFileId
  )

  const fileMapEntry = {
    driveFileId: uploadRes.id,
    md5Checksum: uploadRes.md5Checksum,
    modifiedTime: uploadRes.modifiedTime
      ? new Date(uploadRes.modifiedTime)
      : new Date(),
    rev: rev ?? docRev ?? 0,
    entityId: _toObjectId(docId),
    entityType: 'doc',
  }

  const updatedFileMap = {
    ...(state.fileMap || {}),
    [cleanPath]: fileMapEntry,
  }

  await db.googleDriveProjectStates.updateOne(
    { projectId: projectObjectId },
    {
      $set: {
        fileMap: updatedFileMap,
        lastSyncedAt: new Date(),
      },
    }
  )

  return { success: true, driveFileId: uploadRes.id, fileMapEntry }
}

/**
 * Pushes a binary file modification from Overleaf to Google Drive.
 *
 * @param {string|ObjectId} projectId
 * @param {string|ObjectId} fileId
 * @param {string} rawPath
 * @param {string} [hash]
 * @returns {Promise<{ success?: boolean, driveFileId?: string, ignored?: boolean, unlinked?: boolean }>}
 */
async function handleOutboundFileUpdate(projectId, fileId, rawPath, hash, options = {}) {
  const cleanPath = normalizePath(rawPath)
  if (isIgnoredFile(cleanPath)) {
    return { ignored: true }
  }

  const projectObjectId = _toObjectId(projectId)
  const state = await db.googleDriveProjectStates.findOne({
    projectId: projectObjectId,
  })

  if (!state || !state.driveFolderId || !state.userId) {
    return { unlinked: true }
  }

  const userId = state.userId
  await assertProjectAccess(projectId, userId)
  let fileHash = hash
  if (!fileHash) {
    const project = await ProjectGetter.promises.getProject(projectId)
    const { files } = ProjectEntityHandler.getAllEntitiesFromProject(project)
    const matchingFile = files.find(
      f =>
        f.file?._id?.toString() === fileId?.toString() ||
        f.path === cleanPath ||
        normalizePath(f.path) === cleanPath
    )
    fileHash = matchingFile?.file?.hash
  }

  if (!fileHash) {
    throw new OError('Cannot find file hash for outbound file upload', {
      projectId,
      fileId,
      path: cleanPath,
    })
  }

  const { stream } = await HistoryManager.promises.requestBlobWithProjectId(
    projectId,
    fileHash,
    'GET'
  )

  const dirName = path.posix.dirname(cleanPath)
  const fileName = path.posix.basename(cleanPath)

  let parentFolderId = state.driveFolderId
  if (dirName && dirName !== '.') {
    parentFolderId = await _ensureDriveDirectoryPath(
      userId,
      state.driveFolderId,
      dirName
    )
  }

  const existingEntry = state.fileMap?.[cleanPath]
  const existingFileId = options.forceCreate ? null : existingEntry?.driveFileId || null
  const mimeType = _getMimeType(fileName)

  const uploadRes = await GoogleDriveClient.uploadFile(
    userId,
    parentFolderId,
    fileName,
    stream,
    mimeType,
    existingFileId
  )

  const fileMapEntry = {
    driveFileId: uploadRes.id,
    md5Checksum: uploadRes.md5Checksum,
    modifiedTime: uploadRes.modifiedTime
      ? new Date(uploadRes.modifiedTime)
      : new Date(),
    rev: null,
    entityId: _toObjectId(fileId),
    entityType: 'file',
    // Overleaf-side content hash at the moment of this push, so a later
    // sync can tell "Overleaf changed again" apart from "nothing changed
    // since we pushed" for binary files, which have no diffable content to
    // compare the way docs do via rev.
    overleafHash: fileHash,
  }

  const updatedFileMap = {
    ...(state.fileMap || {}),
    [cleanPath]: fileMapEntry,
  }

  await db.googleDriveProjectStates.updateOne(
    { projectId: projectObjectId },
    {
      $set: {
        fileMap: updatedFileMap,
        lastSyncedAt: new Date(),
      },
    }
  )

  return { success: true, driveFileId: uploadRes.id, fileMapEntry }
}

// Called under the project lock. Move the mapped Drive object itself, keeping
// its content baseline so a simultaneous edit is still reconciled afterwards.
async function handleOutboundMove(projectId, oldPath, newPath, entityId) {
  const projectObjectId = _toObjectId(projectId)
  const state = await db.googleDriveProjectStates.findOne({ projectId: projectObjectId })
  const entry = state?.fileMap?.[oldPath]
  if (!entry?.driveFileId || String(entry.entityId) !== String(entityId) || state.fileMap?.[newPath]) {
    return { skipped: 'mapping-changed' }
  }
  await assertProjectAccess(projectId, state.userId)
  const meta = await GoogleDriveClient.getFileMetadata(state.userId, entry.driveFileId)
  if (!meta || meta.trashed) return { skipped: 'remote-missing' }
  const oldDir = path.posix.dirname(oldPath)
  const oldParent = oldDir === '.' ? state.driveFolderId :
    Object.entries(state.folderMap || {}).find(([, p]) => normalizePath(p) === oldDir)?.[0]
  const newDir = path.posix.dirname(newPath)
  const newParent = newDir === '.' ? state.driveFolderId :
    await _ensureDriveDirectoryPath(state.userId, state.driveFolderId, newDir, projectId)
  const alreadyMoved = meta.name === path.posix.basename(newPath) && meta.parents?.includes(newParent)
  if (!alreadyMoved && (!oldParent || meta.name !== path.posix.basename(oldPath) || !meta.parents?.includes(oldParent))) {
    return { skipped: 'remote-moved' }
  }
  const name = path.posix.basename(newPath)
  const escape = GoogleDriveClient.escapeQueryString
  const query = `name = '${escape(name)}' and '${escape(newParent)}' in parents and trashed = false`
  let token = null
  do {
    const page = await GoogleDriveClient.listFiles(state.userId, query, undefined, token)
    if ((page.files || []).some(file => file.id !== entry.driveFileId)) return { skipped: 'target-exists' }
    token = page.nextPageToken
  } while (token)
  if (!alreadyMoved) await GoogleDriveClient.moveFile(state.userId, entry.driveFileId, name, newParent, meta.parents || [])
  const fileMap = { ...state.fileMap, [newPath]: entry }
  delete fileMap[oldPath]
  await db.googleDriveProjectStates.updateOne({ projectId: projectObjectId }, { $set: { fileMap } })
  return { success: true, entry }
}

/**
 * Pushes a file deletion from Overleaf to Google Drive.
 *
 * @param {string|ObjectId} projectId
 * @param {string} rawPath
 * @returns {Promise<{ success?: boolean, ignored?: boolean, unlinked?: boolean }>}
 */
async function handleOutboundDelete(projectId, rawPath) {
  const cleanPath = normalizePath(rawPath)
  if (isIgnoredFile(cleanPath)) {
    return { ignored: true }
  }

  const projectObjectId = _toObjectId(projectId)
  const state = await db.googleDriveProjectStates.findOne({
    projectId: projectObjectId,
  })

  if (!state || !state.driveFolderId || !state.userId) {
    return { unlinked: true }
  }

  const userId = state.userId
  await assertProjectAccess(projectId, userId)
  const existingEntry = state.fileMap?.[cleanPath]

  if (existingEntry?.driveFileId) {
    // Positive proof before deleting in Drive: the project entity is really gone,
    // and the Drive file is unchanged since the last sync.
    const entities = (await ProjectEntityHandler.promises.getAllEntities(projectId)) || {}
    const stillInProject = [...(entities.docs || []), ...(entities.files || [])].some(
      e => normalizePath(e.path) === cleanPath
    )
    if (stillInProject) return { skipped: 'entity-present' }
    const movedEntity = [...(entities.docs || []), ...(entities.files || [])].some(
      e => String(e.doc?._id || e.file?._id) === String(existingEntry.entityId)
    )
    if (existingEntry.entityId && movedEntity) return { skipped: 'entity-moved' }
    const probe = await _driveFileState(userId, existingEntry.driveFileId)
    if (probe.state === 'error') return { skipped: 'drive-check-failed' }
    if (probe.state === 'present' && probe.meta.md5Checksum !== existingEntry.md5Checksum) {
      logger.warn(
        { projectId, path: cleanPath, driveFileId: existingEntry.driveFileId },
        'GoogleDriveSync: Drive file changed since last sync, keeping it'
      )
      return { skipped: 'drive-changed' }
    }
    try {
      if (probe.state === 'present') {
        await GoogleDriveClient.deleteFile(userId, existingEntry.driveFileId)
      }
    } catch (err) {
      logger.warn(
        {
          err,
          projectId,
          path: cleanPath,
          driveFileId: existingEntry.driveFileId,
        },
        'Error deleting file from Google Drive'
      )
      // Keep the mapping so the next delete can retry.
      return { skipped: 'drive-delete-failed' }
    }
  }

  const updatedFileMap = { ...(state.fileMap || {}) }
  delete updatedFileMap[cleanPath]

  await db.googleDriveProjectStates.updateOne(
    { projectId: projectObjectId },
    {
      $set: {
        fileMap: updatedFileMap,
        lastSyncedAt: new Date(),
      },
    }
  )

  return { success: true }
}

/**
 * Helper to create a subfolder in Google Drive using either getOrCreateProjectFolder or getOrCreateSubfolder.
 *
 * @param {string|ObjectId} userId
 * @param {string} rootFolderId
 * @param {string} folderName
 * @returns {Promise<string>}
 */
async function _createDriveFolder(userId, rootFolderId, folderName) {
  if (typeof GoogleDriveClient.getOrCreateProjectFolder === 'function') {
    const res = await GoogleDriveClient.getOrCreateProjectFolder(
      userId,
      rootFolderId,
      folderName
    )
    if (res) return res
  }
  return GoogleDriveClient.getOrCreateSubfolder(
    userId,
    rootFolderId,
    folderName
  )
}

/**
 * Resolves or creates a Google Drive folder for an Overleaf project under rootFolderId,
 * handling folder name collisions against folders bound to other projects.
 *
 * @param {string|ObjectId} userId
 * @param {string} rootFolderId
 * @param {string} projectName
 * @param {string|ObjectId} [projectId]
 * @returns {Promise<string>} Google Drive Folder ID
 */
async function getOrCreateProjectFolder(
  userId,
  rootFolderId,
  projectName,
  projectId = null
) {
  const projectObjectId = _toObjectId(projectId)
  const userObjectId = _toObjectId(userId)

  // 1. If state.driveFolderId is already stored and still valid in Drive, reuse it.
  if (projectObjectId) {
    const state = await db.googleDriveProjectStates.findOne({
      projectId: projectObjectId,
    })
    if (state?.driveFolderId) {
      try {
        const meta = await GoogleDriveClient.getFileMetadata(
          userId,
          state.driveFolderId,
          'id,name,parents,trashed'
        )
        if (
          meta &&
          !meta.trashed &&
          (!meta.parents || meta.parents.includes(rootFolderId))
        ) {
          const resolvedName = meta.name || state.folderName || projectName
          if (state.folderName !== resolvedName) {
            await db.googleDriveProjectStates.updateOne(
              { projectId: projectObjectId },
              { $set: { folderName: resolvedName } }
            )
          }
          return state.driveFolderId
        }
      } catch (err) {
        logger.debug(
          { err, driveFolderId: state.driveFolderId, projectId },
          'Existing driveFolderId invalid or not found in Google Drive'
        )
      }
    }
  }

  // 2. List folder children of rootFolderId, across every page. A single page
  // could miss an existing folder with this name and create a duplicate.
  const q = `'${_escapeDriveQuery(rootFolderId)}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  const existingFolders = []
  let pageToken = null
  do {
    const res = await GoogleDriveClient.listFiles(
      userId,
      q,
      'files(id,name,trashed,parents),nextPageToken',
      pageToken
    )
    existingFolders.push(...(res?.files || []))
    pageToken = res?.nextPageToken || null
  } while (pageToken)

  // Check if folder named projectName exists
  const exactMatch = existingFolders.find(f => f.name === projectName)
  if (exactMatch) {
    const boundToOther = await db.googleDriveProjectStates.findOne({
      userId: userObjectId,
      driveFolderId: exactMatch.id,
      ...(projectObjectId ? { projectId: { $ne: projectObjectId } } : {}),
    })

    if (!boundToOther) {
      if (projectObjectId) {
        await db.googleDriveProjectStates.updateOne(
          { projectId: projectObjectId },
          { $set: { driveFolderId: exactMatch.id, folderName: projectName } }
        )
      }
      return exactMatch.id
    }
  } else {
    // Exact name does not exist in Drive
    const newFolderId = await _createDriveFolder(
      userId,
      rootFolderId,
      projectName
    )
    if (projectObjectId) {
      await db.googleDriveProjectStates.updateOne(
        { projectId: projectObjectId },
        { $set: { driveFolderId: newFolderId, folderName: projectName } }
      )
    }
    return newFolderId
  }

  // 3. Collision: iterate suffix 1..100 testing "${projectName} ${suffix}"
  for (let suffix = 1; suffix <= 100; suffix++) {
    const candidateName = `${projectName} ${suffix}`
    const candidateFolder = existingFolders.find(f => f.name === candidateName)
    if (candidateFolder) {
      const candidateBound = await db.googleDriveProjectStates.findOne({
        userId: userObjectId,
        driveFolderId: candidateFolder.id,
        ...(projectObjectId ? { projectId: { $ne: projectObjectId } } : {}),
      })
      if (!candidateBound) {
        if (projectObjectId) {
          await db.googleDriveProjectStates.updateOne(
            { projectId: projectObjectId },
            {
              $set: {
                driveFolderId: candidateFolder.id,
                folderName: candidateName,
              },
            }
          )
        }
        return candidateFolder.id
      }
    } else {
      const newFolderId = await _createDriveFolder(
        userId,
        rootFolderId,
        candidateName
      )
      if (projectObjectId) {
        await db.googleDriveProjectStates.updateOne(
          { projectId: projectObjectId },
          { $set: { driveFolderId: newFolderId, folderName: candidateName } }
        )
      }
      return newFolderId
    }
  }

  // 4. Max collision attempts exceeded: set syncSuspended and suspendReason
  if (projectObjectId) {
    await db.googleDriveProjectStates.updateOne(
      { projectId: projectObjectId },
      {
        $set: {
          syncSuspended: true,
          suspendReason: 'duplicate-folder-name',
          syncStatus: 'error',
          lastError: 'Cannot resolve unique folder name after 100 attempts',
        },
      },
      { upsert: true }
    )
  }

  throw new OError('Cannot resolve unique folder name after 100 attempts', {
    projectId,
    projectName,
  })
}

/**
 * Performs full bidirectional reconciliation of an Overleaf project with its Google Drive folder.
 *
 * @param {string|ObjectId} projectId
 * @param {string|ObjectId} [userId]
 * @param {string} [driveFolderId]
 * @returns {Promise<{ success: boolean, syncedAt: Date }>}
 */
async function syncProject(projectId, userId, driveFolderId = null) {
  const projectObjectId = _toObjectId(projectId)
  const project = await ProjectGetter.promises.getProject(projectId)
  if (!project) {
    throw new OError('Project not found for sync', { projectId })
  }
  // A project unlinked because its Drive folder was trashed must not be
  // re-linked by a sync, which would create a fresh Drive folder.
  const unlinkedState = await db.googleDriveProjectStates.findOne({
    projectId: projectObjectId,
  })
  if (unlinkedState?.reconciliationRequired) {
    throw new OError('Google Drive reconciliation required before syncing', { projectId })
  }
  if (unlinkedState?.unlinked) {
    throw _forbidden('Google Drive folder for this project was removed', {
      projectId,
      unlinkReason: unlinkedState.unlinkReason,
    })
  }
  if (userId) {
    await _assertUserMaySyncProject(projectId, project, userId)
  }

  const syncUserId = userId || project.owner_ref
  await assertProjectAccess(projectId, syncUserId, project)
  if (unlinkedState?.userId && String(unlinkedState.userId) !== String(syncUserId)) {
    await assertProjectAccess(projectId, unlinkedState.userId, project)
  }

  if (unlinkedState?.deferredPageToken) {
    const result = await pollUserChanges(unlinkedState.userId || userId || project.owner_ref)
    if (!result.success || result.replayFailures?.includes(String(projectId))) {
      throw new OError('Google Drive deferred changes could not be replayed', { projectId })
    }
  }

  const lockToken = await acquireProjectLock(projectId)
  if (!lockToken) {
    throw new OError('Could not acquire project lock for Google Drive sync', {
      projectId,
    })
  }
  const locks = [{ projectId, token: lockToken }]
  const stopHeartbeat = startProjectLockHeartbeat(locks)
  let stubDeleted = false

  try {
    const effectiveUserId = userId || project.owner_ref
    const userObjectId = _toObjectId(effectiveUserId)

    // The unlink check above ran before the lock was taken. Re-check under the
    // lock, before any folder binding below can re-link the project.
    const lockedState = await db.googleDriveProjectStates.findOne({
      projectId: projectObjectId,
    })
    if (lockedState?.reconciliationRequired) {
      throw new OError('Google Drive reconciliation required before syncing', { projectId })
    }
    if (lockedState?.unlinked) {
      throw _forbidden('Google Drive folder for this project was removed', {
        projectId,
        unlinkReason: lockedState.unlinkReason,
      })
    }

    const rootFolderId =
      await GoogleDriveClient.getOrCreateRootFolder(effectiveUserId)
    let projectFolderId = driveFolderId
    if (!projectFolderId) {
      projectFolderId = await getOrCreateProjectFolder(
        effectiveUserId,
        rootFolderId,
        project.name,
        projectId
      )
    }

    let state = await db.googleDriveProjectStates.findOne({
      projectId: projectObjectId,
    })
    const folderName = state?.folderName || project.name

    if (!state) {
      state = {
        projectId: projectObjectId,
        userId: userObjectId,
        driveFolderId: projectFolderId,
        folderName,
        fileMap: {},
        syncStatus: 'syncing',
        isSyncing: true,
      }
      await db.googleDriveProjectStates.insertOne(state)
    } else {
      await db.googleDriveProjectStates.updateOne(
        { projectId: projectObjectId },
        {
          $set: {
            driveFolderId: projectFolderId,
            folderName,
            userId: userObjectId,
            syncStatus: 'syncing',
          },
        }
      )
    }

    const fileMap = { ...(state.fileMap || {}) }

    // 1. Flush Redis doc edits to Mongo before reading (safe read-only flush)
    const syncFlushStartedAt = new Date()
    await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)

    // Gather all entities from Overleaf (PURE READ-ONLY - ZERO WRITES TO OVERLEAF)
    const entities =
      await ProjectEntityHandler.promises.getAllEntities(projectId)
    const docs = await DocstoreManager.promises.getAllDocs(projectId)
    const docMap = {}
    for (const d of docs || []) {
      if (d?._id) {
        docMap[d._id.toString()] = d
      }
    }

    const overleafEntities = Object.create(null)
    for (const docEntry of entities.docs || []) {
      const docPath = normalizePath(docEntry.path)
      if (!isIgnoredFile(docPath)) {
        const docIdStr = docEntry.doc?._id?.toString()
        const docContent = docMap[docIdStr]
        overleafEntities[docPath] = {
          type: 'doc',
          id: docEntry.doc?._id,
          name: docEntry.doc?.name,
          lines: docContent?.lines || [],
          rev: docContent?.rev || 0,
        }
      }
    }

    for (const fileEntry of entities.files || []) {
      const filePath = normalizePath(fileEntry.path)
      if (!isIgnoredFile(filePath)) {
        overleafEntities[filePath] = {
          type: 'file',
          id: fileEntry.file?._id,
          name: fileEntry.file?.name,
          hash: fileEntry.file?.hash,
        }
      }
    }

    // 2. Gather existing files from Google Drive project folder
    // A different project folder than the one the mapping was built from makes
    // every mapped file look deleted. Treat the mapping as having no base:
    // push everything, delete nothing.
    const folderReplaced = Boolean(lockedState?.driveFolderId) && String(lockedState.driveFolderId) !== String(projectFolderId)
    if (folderReplaced) {
      logger.warn(
        { projectId, previousFolderId: lockedState.driveFolderId, projectFolderId },
        'GoogleDriveSync: project Drive folder changed, mapping treated as having no base'
      )
      for (const key of Object.keys(fileMap)) delete fileMap[key]
    }
    const driveFiles = await listDriveFilesRecursively(
      effectiveUserId,
      projectFolderId
    )
    const driveFileMap = Object.create(null)
    const folderMap = { ...(state.folderMap || {}) }
    for (const df of driveFiles) {
      if (!df.isFolder) {
        const cleanPath = normalizePath(df.relativePath)
        if (!isIgnoredFile(cleanPath)) {
          driveFileMap[cleanPath] = df
        }
      } else {
        folderMap[df.id] = normalizePath(df.relativePath)
      }
    }

    // Reconcile project-side moves before processing additions and deletions.
    // A failed or conflicting move blocks both paths instead of replacing the
    // remote object with a newly uploaded file.
    const blockedMoves = new Set()
    for (const [oldPath, entry] of Object.entries({ ...fileMap })) {
      if (!entry?.entityId || overleafEntities[oldPath]) continue
      const localMove = Object.entries(overleafEntities).find(
        ([, entity]) => String(entity.id) === String(entry.entityId)
      )
      if (!localMove) continue
      const [newPath] = localMove
      if (fileMap[newPath] || driveFileMap[newPath] || driveFileMap[oldPath]?.id !== entry.driveFileId) {
        blockedMoves.add(oldPath)
        blockedMoves.add(newPath)
        continue
      }
      const result = await handleOutboundMove(projectId, oldPath, newPath, entry.entityId)
      if (!result.success) {
        blockedMoves.add(oldPath)
        blockedMoves.add(newPath)
        continue
      }
      fileMap[newPath] = entry
      delete fileMap[oldPath]
      driveFileMap[newPath] = { ...driveFileMap[oldPath], name: path.posix.basename(newPath), relativePath: newPath }
      delete driveFileMap[oldPath]
    }

    // The same Drive file under another name or folder inside the project is a
    // rename or move: move the project copy so its history survives.
    for (const [oldPath, entry] of Object.entries({ ...fileMap })) {
      if (driveFileMap[oldPath] || !entry?.driveFileId || !overleafEntities[oldPath]) continue
      const hit = Object.entries(driveFileMap).find(([, df]) => df.id === entry.driveFileId)
      if (!hit) continue
      const [newPath] = hit
      if (checkPath(newPath) || fileMap[newPath] || overleafEntities[newPath] || _hasPendingEdit(state, oldPath)) {
        blockedMoves.add(oldPath)
        blockedMoves.add(newPath)
        continue
      }
      const ovEntity = overleafEntities[oldPath]
      await _moveProjectEntity(projectId, ovEntity, oldPath, newPath, userObjectId)
      overleafEntities[newPath] = ovEntity
      delete overleafEntities[oldPath]
      fileMap[newPath] = entry
      delete fileMap[oldPath]
    }

    const operations = driveOperations(projectId, effectiveUserId, userObjectId)
    const probes = new Map()
    // Drive can hide a file because it was shared, moved or converted. Keep
    // hidden objects out of the listing until deletion is positively proven.
    for (const [relPath, base] of Object.entries(fileMap)) {
      if (blockedMoves.has(relPath)) continue
      const local = overleafEntities[relPath]
      const remote = driveFileMap[relPath]
      if ((!remote || !local) && _hasPendingEdit(state, relPath)) {
        blockedMoves.add(relPath)
        continue
      }
      if (!remote && local) {
        const probe = await _driveFileState(effectiveUserId, base.driveFileId)
        probes.set(base.driveFileId, probe)
        if (probe.state === 'present') {
          const inside = probe.meta.parents?.includes(projectFolderId)
          await _recordSkippedDriveFile(projectId, { id: base.driveFileId }, relPath,
            inside ? 'not_syncable' : 'moved_outside_project')
          if (!inside) delete fileMap[relPath]
          blockedMoves.add(relPath)
        }
      }
      if (local?.type === 'doc' && remote && (_overleafChangedSince(base, local) !==
          _driveChangedSince(base, remote)) && _driveMatchesOverleaf(await operations.download(remote.id), local)) {
        fileMap[relPath] = _syncedFileMapEntry(remote, local, local.rev)
      }
    }
    operations.probe = id => probes.get(id) || { state: 'error' }
    operations.accessible = () => _driveFolderAccessible(effectiveUserId, projectFolderId)
    const report = await reconcileDrive({
      local: overleafEntities, remote: driveFileMap, fileMap, operations, blocked: blockedMoves,
    })
    for (const { path, error } of report.errors) {
      if (overleafEntities[path] || !fileMap[path] || _driveChangedSince(fileMap[path], driveFileMap[path])) throw error
      logger.warn({ projectId, path }, 'Drive deletion deferred until the next sync')
    }

    await assertProjectAccess(projectId, effectiveUserId)
    // Clear skip warnings for files that now sync.
    const syncedPaths = Object.keys(fileMap).filter(p => !blockedMoves.has(p) && !report.skipped.some(skip => skip.path === p))
    await db.googleDriveProjectStates.updateOne(
      { projectId: projectObjectId },
      {
        $set: {
          fileMap,
          folderMap,
          syncStatus: 'idle',
          lastSyncedAt: new Date(),
          lastError: null,
        },
        ...(syncedPaths.length && {
          $pull: { skippedFiles: { path: { $in: syncedPaths } } },
        }),
      }
    )

    // Do not acknowledge pending edits when a move or a provider operation
    // was deferred. The next run must see the same pending work.
    if (!blockedMoves.size && !report.skipped.length) {
      await db.googleDriveProjectStates.updateOne(
        {
          projectId: projectObjectId,
          $or: [
            { outboundDirtyAt: { $lte: syncFlushStartedAt } },
            { outboundDirtyAt: null },
            { outboundDirtyAt: { $exists: false } },
          ],
        },
        { $set: { pendingChanges: {} }, $unset: { outboundDirtyAt: '' } }
      )
    }

    return { success: true, syncedAt: new Date() }
  } catch (err) {
    logger.error({ err, projectId }, 'Error during Google Drive project sync')
    const deleteRes = await db.googleDriveProjectStates.deleteOne?.({
      projectId: projectObjectId,
      driveFolderId: { $exists: false },
      syncSuspended: { $ne: true },
    })
    if (deleteRes?.deletedCount) {
      stubDeleted = true
    } else {
      await db.googleDriveProjectStates.updateOne(
        { projectId: projectObjectId },
        {
          $set: {
            syncStatus: 'error',
            lastError: err.message || 'Sync error',
          },
        }
      )
    }
    throw err
  } finally {
    stopHeartbeat()
    if (!stubDeleted) {
      await releaseProjectLock(projectId, lockToken)
    }
  }
}

/**
 * Inbound download: downloads all files from a Google Drive folder into an Overleaf project.
 * Used exclusively when importing from Google Drive to Overleaf.
 * Normalizes CRLF line endings to prevent LaTeX syntax corruption and automatically sets rootDoc_id.
 *
 * @param {string|ObjectId} projectId
 * @param {string|ObjectId} userId
 * @param {string} driveFolderId
 * @returns {Promise<{ success: boolean }>}
 */
async function downloadDriveFolderToOverleaf(projectId, userId, driveFolderId) {
  if (!(await _userCanWriteProject(userId, projectId))) {
    throw _forbidden('Not permitted to import into this project', {
      projectId,
      userId,
    })
  }
  await assertProjectAccess(projectId, userId)
  const lockToken = await acquireProjectLock(projectId)
  if (!lockToken) {
    throw new OError(
      'Could not acquire project lock for Google Drive import',
      { projectId }
    )
  }
  const stopHeartbeat = startProjectLockHeartbeat([
    { projectId, token: lockToken },
  ])
  try {
    return await _importDriveFolderIntoProject(projectId, userId, driveFolderId)
  } finally {
    stopHeartbeat()
    await releaseProjectLock(projectId, lockToken)
  }
}

/**
 * Does the download itself. Callers must hold the project lock.
 *
 * @param {string|ObjectId} projectId
 * @param {string|ObjectId} userId
 * @param {string} driveFolderId
 * @returns {Promise<{ success: boolean }>}
 */
async function _importDriveFolderIntoProject(projectId, userId, driveFolderId) {
  const projectObjectId = _toObjectId(projectId)
  const userObjectId = _toObjectId(userId)

  await DocumentUpdaterHandler.promises?.flushProjectToMongo?.(projectId)

  const driveFiles = await listDriveFilesRecursively(userId, driveFolderId)

  // 1. Create subfolders in Overleaf
  const folders = driveFiles.filter(f => f.isFolder)
  for (const folder of folders) {
    const cleanPath = normalizePath(folder.relativePath)
    if (cleanPath) {
      await EditorController.promises.mkdirp(
        projectId,
        toElementPath(cleanPath),
        userObjectId
      )
    }
  }

  const fileMap = {}
  const operations = driveOperations(projectId, userId, userObjectId)
  for (const file of driveFiles) {
    if (file.isFolder || isIgnoredFile(file.relativePath)) continue
    const target = normalizePath(file.relativePath)
    const entity = await operations.apply(target, await operations.download(file.id), null, file)
    fileMap[target] = _syncedFileMapEntry(file, entity, entity.rev)
  }

  // 3. Automatically detect and set root document so Overleaf compiler works immediately
  try {
    await ProjectRootDocManager.promises.setRootDocAutomatically(projectId)
  } catch (err) {
    logger.warn(
      { err, projectId },
      'downloadDriveFolderToOverleaf: failed to set root doc automatically'
    )
  }

  await db.googleDriveProjectStates.updateOne(
    { projectId: projectObjectId },
    {
      $set: {
        driveFolderId,
        fileMap,
        lastSyncedAt: new Date(),
        syncStatus: 'idle',
        lastError: null,
      },
    },
    { upsert: true }
  )

  return { success: true }
}

async function _createProjectFromDriveFolder(
  userId,
  userObjectIdOrFile,
  fileMaybe,
  projectByFolderId = {},
  folderMap = {},
  projectStates = []
) {
  if (!(await hasGoogleDriveAccess(userId))) {
    const err = _forbidden('Google Drive sync is disabled by an administrator', { userId })
    err.code = 'disabled_by_admin'
    throw err
  }
  let userObjectId
  let file
  if (
    userObjectIdOrFile &&
    typeof userObjectIdOrFile === 'object' &&
    userObjectIdOrFile.id &&
    userObjectIdOrFile.name
  ) {
    file = userObjectIdOrFile
    userObjectId = _toObjectId(userId)
  } else {
    userObjectId = userObjectIdOrFile || _toObjectId(userId)
    file = fileMaybe
  }

  logger.info(
    { userId, folderName: file.name, folderId: file.id },
    'Creating new Overleaf project from Google Drive folder'
  )

  // Check for project name collisions against existing projects (including active, archived, and trashed)
  let resolvedProjectName = file.name
  const existingProjects = await ProjectGetter.promises.findUsersProjectsByName(
    userId,
    file.name
  )

  if (existingProjects && existingProjects.length > 0) {
    let uniqueFound = false
    for (let suffix = 1; suffix <= 100; suffix++) {
      const candidateName = `${file.name} (${suffix})`
      const collisions = await ProjectGetter.promises.findUsersProjectsByName(
        userId,
        candidateName
      )
      if (!collisions || collisions.length === 0) {
        resolvedProjectName = candidateName
        uniqueFound = true
        break
      }
    }

    if (!uniqueFound) {
      const suspendedState = {
        userId: userObjectId,
        driveFolderId: file.id,
        folderName: file.name,
        syncSuspended: true,
        suspendReason: 'duplicate-project-name',
        syncStatus: 'error',
        lastError: 'Cannot resolve unique project name after 100 attempts',
        createdAt: new Date(),
      }
      await db.googleDriveProjectStates.insertOne(suspendedState)
      if (projectByFolderId) projectByFolderId[file.id] = suspendedState
      if (projectStates) projectStates.push(suspendedState)

      throw new OError(
        'Cannot resolve unique project name after 100 attempts',
        {
          userId,
          folderName: file.name,
          folderId: file.id,
        }
      )
    }
  }

  // A folder binds to at most one project (unique driveFolderId index). If a
  // concurrent scan already bound it, reuse that project instead of creating
  // a second one.
  const boundState = await db.googleDriveProjectStates.findOne({
    driveFolderId: file.id,
  })
  if (boundState) {
    return boundState
  }

  const newProject = await ProjectCreationHandler.promises.createBlankProject(
    userId,
    resolvedProjectName
  )

  const newState = {
    projectId: newProject._id,
    userId: userObjectId,
    driveFolderId: file.id,
    folderName: file.name,
    fileMap: {},
    folderMap: {},
    syncStatus: 'idle',
    lastSyncedAt: new Date(),
  }
  try {
    await db.googleDriveProjectStates.insertOne(newState)
  } catch (insertErr) {
    if (insertErr?.code !== 11000) {
      throw insertErr
    }
    // Lost the race: another caller bound this folder first. Discard the
    // blank project we just created and reuse the winner's mapping.
    await ProjectDeleter.promises
      .deleteProject(newProject._id)
      .catch(deleteErr => {
        logger.warn(
          { err: deleteErr, projectId: newProject._id },
          'GoogleDriveSync: could not discard duplicate project after race'
        )
      })
    const winner = await db.googleDriveProjectStates.findOne({
      driveFolderId: file.id,
    })
    if (!winner) {
      throw insertErr
    }
    return winner
  }
  if (projectByFolderId) projectByFolderId[file.id] = newState
  if (folderMap) folderMap[file.id] = { state: newState, relativePath: '' }
  if (projectStates) projectStates.push(newState)

  try {
    await downloadDriveFolderToOverleaf(newProject._id, userId, file.id)
  } catch (syncErr) {
    logger.warn(
      { syncErr, projectId: newProject._id },
      'Error during initial sync of newly created project from Google Drive'
    )
  }

  return newState
}

/**
 * Actively lists the current direct subfolders of a user's root Google Drive
 * folder and creates a matching Overleaf project for any that aren't linked
 * to a known project yet. If an existing project is already linked, it syncs
 * it to ensure any pending or modified remote files are imported.
 *
 * Unlike pollUserChanges, which only reacts to live Changes API events and
 * so never sees folders that already existed before the account was linked
 * (or before the polling cursor started), this actively enumerates the
 * folder's current contents via files.list - so pre-existing project
 * folders in Drive are picked up too. Intended to run once right after
 * linking, and on-demand via a "Scan for existing projects" action.
 *
 * @param {string|ObjectId} userId
 * @param {object} [options]
 * @param {boolean} [options.syncExisting=true] Whether to run sync on already-linked projects
 * @returns {Promise<{scannedCount: number, createdCount: number, createdProjects: Array<{projectId: ObjectId, name: string}>, syncedCount: number, syncedProjects: Array<{projectId: ObjectId, name: string}>}>}
 */
async function reconcileExistingDriveProjects(userId, options = {}) {
  const syncExisting = options.syncExisting ?? true
  const userObjectId = _toObjectId(userId)
  const rootFolderId = await GoogleDriveClient.getOrCreateRootFolder(userId)

  const projectStates = await db.googleDriveProjectStates
    .find({ userId: userObjectId })
    .toArray()

  const projectByFolderId = {}
  const folderMap = {}
  for (const st of projectStates) {
    if (st.driveFolderId) {
      projectByFolderId[st.driveFolderId] = st
      folderMap[st.driveFolderId] = { state: st, relativePath: '' }
    }
  }

  const query = `mimeType = 'application/vnd.google-apps.folder' and trashed = false and '${rootFolderId}' in parents`
  const fields = 'files(id,name,trashed),nextPageToken'

  let scannedCount = 0
  const createdProjects = []
  const syncedProjects = []
  let pageToken = null

  do {
    const res = await GoogleDriveClient.listFiles(
      userId,
      query,
      fields,
      pageToken
    )
    const files = res?.files || []
    scannedCount += files.length

    for (const file of files) {
      const existingState =
        projectByFolderId[file.id] ||
        projectStates.find(s => s.folderName === file.name)
      if (existingState) {
        if (syncExisting) {
          try {
            await syncProject(
              existingState.projectId,
              userId,
              existingState.driveFolderId || file.id
            )
            syncedProjects.push({
              projectId: existingState.projectId,
              name: existingState.folderName || file.name,
            })
          } catch (syncErr) {
            logger.warn(
              { syncErr, projectId: existingState.projectId },
              'Error syncing existing project during reconcileExistingDriveProjects'
            )
          }
        }
        continue
      }

      try {
        const newState = await _createProjectFromDriveFolder(
          userId,
          userObjectId,
          file,
          projectByFolderId,
          folderMap,
          projectStates
        )
        createdProjects.push({
          projectId: newState.projectId,
          name: newState.folderName,
        })
      } catch (createErr) {
        logger.warn(
          { err: createErr, userId, folderId: file.id },
          'GoogleDriveSync: could not create project for Drive folder during scan; continuing'
        )
      }
    }

    pageToken = res?.nextPageToken || null
  } while (pageToken)

  return {
    scannedCount,
    createdCount: createdProjects.length,
    createdProjects,
    syncedCount: syncedProjects.length,
    syncedProjects,
  }
}

/**
 * Polls incremental Google Drive changes for a user and applies them across affected projects.
 *
 * @param {string|ObjectId} userId
 * @returns {Promise<{ success?: boolean, unlinked?: boolean, initialized?: boolean, processedCount?: number, startPageToken?: string, newStartPageToken?: string }>}
 */
async function pollUserChanges(userId) {
  const userObjectId = _toObjectId(userId)
  const leaseToken = await _claimPollLease(userObjectId)
  if (!leaseToken) {
    const linked = await db.googleDriveUserCredentials.findOne(
      { user_id: userObjectId },
      { projection: { _id: 1 } }
    )
    return linked ? { skipped: 'poll-in-progress' } : { unlinked: true }
  }
  const stopRenewal = _startPollLeaseRenewal(userObjectId, leaseToken)
  try {
    return await _pollUserChangesLeased(userId, userObjectId)
  } finally {
    stopRenewal()
    await _releasePollLease(userObjectId, leaseToken)
  }
}

/**
 * Per-poll lookup cache entry for a project, created on first use. Each part
 * is loaded at most once per poll; callers drop the whole entry with
 * `cache.delete(String(projectId))` before writing to that project.
 *
 * @param {Map<string, object>} cache
 * @param {string|ObjectId} projectId
 * @returns {object}
 */
function _pollProjectEntry(cache, projectId) {
  const key = String(projectId)
  if (!cache.has(key)) {
    cache.set(key, {})
  }
  return cache.get(key)
}

/**
 * Flushes live editor state in document-updater's Redis to Mongo at most once
 * per project cache entry so poll lookups see the latest Overleaf content.
 *
 * @param {object} entry
 * @param {string|ObjectId} projectId
 * @returns {Promise<void>}
 */
async function _ensurePollProjectFlushed(entry, projectId) {
  if (!entry.flushed) {
    await DocumentUpdaterHandler.promises?.flushProjectToMongo?.(projectId)
    entry.flushed = true
  }
}

/**
 * @param {Map<string, object>} cache
 * @param {string|ObjectId} projectId
 * @returns {Promise<{ docsByPath: Map<string, object>, filesByPath: Map<string, object> }>}
 */
async function _getPollProjectEntities(cache, projectId) {
  const entry = _pollProjectEntry(cache, projectId)
  if (!entry.entities) {
    await _ensurePollProjectFlushed(entry, projectId)
    const entities =
      await ProjectEntityHandler.promises.getAllEntities(projectId)
    const docsByPath = new Map()
    for (const d of entities.docs || []) {
      const p = normalizePath(d.path)
      if (!docsByPath.has(p)) docsByPath.set(p, d)
    }
    const filesByPath = new Map()
    for (const f of entities.files || []) {
      const p = normalizePath(f.path)
      if (!filesByPath.has(p)) filesByPath.set(p, f)
    }
    entry.entities = { docsByPath, filesByPath }
  }
  return entry.entities
}

/**
 * @param {Map<string, object>} cache
 * @param {string|ObjectId} projectId
 * @returns {Promise<Map<string, object>>} doc contents keyed by doc id string
 */
async function _getPollProjectDocsById(cache, projectId) {
  const entry = _pollProjectEntry(cache, projectId)
  if (!entry.docsById) {
    await _ensurePollProjectFlushed(entry, projectId)
    const allDocs = await DocstoreManager.promises.getAllDocs(projectId)
    const docsById = new Map()
    for (const d of allDocs || []) {
      const id = d._id?.toString()
      if (!docsById.has(id)) docsById.set(id, d)
    }
    entry.docsById = docsById
  }
  return entry.docsById
}

/**
 * Does the poll itself. Callers must hold the user's poll lease.
 *
 * @param {string|ObjectId} userId
 * @param {ObjectId} userObjectId
 * @returns {Promise<object>}
 */
async function _pollUserChangesLeased(userId, userObjectId, replay = null) {
  if (!(await hasGoogleDriveAccess(userId))) return { skipped: 'access-denied' }
  // The file and folder maps are read below, once the locks are held.
  const linked = await db.googleDriveProjectStates.find(
    { userId: userObjectId },
    { projection: { projectId: 1, unlinked: 1, driveFolderId: 1, deferredPageToken: 1 } }
  ).toArray()
  const deniedProjectIds = new Set()
  let ownedIds = await _ownedProjectIds(userId, linked.filter(state => !state.unlinked).map(state => state.projectId))
  for (const state of linked) {
    if (!state.unlinked && !ownedIds.has(String(state.projectId)) && (!(await hasProjectAccess(state.projectId, userId)) || !(await _userCanWriteProject(userObjectId, state.projectId)))) {
      deniedProjectIds.add(String(state.projectId))
    }
  }

  if (replay && (!linked.some(state => String(state.projectId) === replay.projectId && !state.unlinked) || deniedProjectIds.has(replay.projectId))) {
    return { skipped: 'access-denied' }
  }

  const creds = await db.googleDriveUserCredentials.findOne({
    user_id: userObjectId,
  })

  if (!creds) {
    return { unlinked: true }
  }

  const replayFailures = []
  if (!replay && creds.startPageToken) {
    // Save the oldest unprocessed cursor before advancing the account cursor.
    // A crash or failed write leaves the account cursor untouched.
    for (const state of linked) {
      if (state.unlinked) continue
      const id = String(state.projectId)
      if (deniedProjectIds.has(id)) {
        replayFailures.push(id)
        await db.googleDriveProjectStates.updateOne(
          { projectId: state.projectId, deferredPageToken: { $exists: false } },
          { $set: { deferredPageToken: creds.startPageToken } }
        )
      } else if (state.deferredPageToken) {
        try {
          const result = await _pollUserChangesLeased(userId, userObjectId, {
            projectId: id, pageToken: state.deferredPageToken,
          })
          if (result.success && !result.deferredChanges) {
            await db.googleDriveProjectStates.updateOne(
              { projectId: state.projectId, deferredPageToken: state.deferredPageToken },
              { $set: { deferredPageToken: result.newStartPageToken || state.deferredPageToken } }
            )
          } else {
            replayFailures.push(id)
          }
        } catch (err) {
          logger.warn({ err, projectId: state.projectId }, 'Google Drive deferred replay failed')
          replayFailures.push(id)
        }
        // Projects with their own cursor are never applied by the account
        // cursor, even after a successful replay to a newer Drive head.
        deniedProjectIds.add(id)
      }
    }
  }

  const rootFolderId =
    creds.rootFolderId ||
    (await GoogleDriveClient.getOrCreateRootFolder(userId))

  let pageToken = replay?.pageToken || creds.startPageToken
  if (!pageToken) {
    // No historical cursor exists. Mark links before acquiring a baseline;
    // never pretend an outbound-only sync can reconstruct past Drive edits.
    for (const state of linked) {
      if (!state.unlinked && deniedProjectIds.has(String(state.projectId))) {
        await db.googleDriveProjectStates.updateOne(
          { projectId: state.projectId },
          { $set: { reconciliationRequired: true } }
        )
      }
    }
    pageToken = await GoogleDriveClient.getStartPageToken(userId, { persist: false })
    if (!pageToken) throw new OError('Google Drive did not return a start page token')
    for (const state of linked) {
      if (!state.unlinked && deniedProjectIds.has(String(state.projectId))) {
        await db.googleDriveProjectStates.updateOne(
          { projectId: state.projectId, deferredPageToken: { $exists: false } },
          { $set: { deferredPageToken: pageToken } }
        )
      }
    }
    await db.googleDriveUserCredentials.updateOne(
      { user_id: userObjectId, startPageToken: null },
      { $set: { startPageToken: pageToken, updatedAt: new Date() } }
    )
    return { initialized: true, startPageToken: pageToken }
  }

  const allChanges = []
  let currentPageToken = pageToken
  let newStartPageToken = null

  while (currentPageToken) {
    const res = await GoogleDriveClient.getChanges(userId, currentPageToken)
    if (res.changes && res.changes.length > 0) {
      allChanges.push(...res.changes)
    }
    if (res.nextPageToken) {
      currentPageToken = res.nextPageToken
    } else {
      newStartPageToken = res.newStartPageToken
      break
    }
  }

  if (allChanges.length === 0) {
    if (!(await hasGoogleDriveAccess(userId))) return { skipped: 'access-denied' }
    if (!replay && newStartPageToken && newStartPageToken !== pageToken) {
      await db.googleDriveUserCredentials.updateOne(
        { user_id: userObjectId },
        {
          $set: {
            startPageToken: newStartPageToken,
            updatedAt: new Date(),
          },
        }
      )
    }
    return { success: true, processedCount: 0, newStartPageToken, ...(replayFailures.length ? { replayFailures } : {}) }
  }

  const linkedStates = linked.filter(st => !st.unlinked)

  // Only projects the user can still write to are applied to. The link can
  // outlive the access, for example after a collaborator is removed.
  const projectStates = []
  const blockedStates = []
  const candidates = linkedStates.filter(st => (!replay || String(st.projectId) === replay.projectId) && !deniedProjectIds.has(String(st.projectId)))
  ownedIds = await _ownedProjectIds(userId, candidates.map(st => st.projectId))
  for (const st of linkedStates) {
    if (candidates.includes(st) && (ownedIds.has(String(st.projectId)) || await _userCanWriteProject(userObjectId, st.projectId))) {
      projectStates.push(st)
    } else {
      blockedStates.push(st)
    }
  }

  // Lock every non-busy project so no sync, outbound flush or other poll
  // interleaves with it and overwrites fileMap. Changes targeting any busy
  // project set deferredChanges = true and stay queued via the unchanged page
  // token while unlocked projects still apply normally.
  const { lockedIds, busyProjectIds } = await _acquireAvailableProjectLocks(
    projectStates.map(st => st.projectId)
  )
  const stopHeartbeat =
    lockedIds.length > 0 ? startProjectLockHeartbeat(lockedIds) : () => {}

  try {
    // Re-read the states now that the locks are held. A sync that finished while
    // this poll was waiting may have changed fileMap, and writing from the
    // earlier read would undo it.
    const freshStates = await db.googleDriveProjectStates
      .find({ userId: userObjectId })
      .toArray()
    const freshByProjectId = new Map(
      freshStates.map(st => [String(st.projectId), st])
    )
    for (let i = 0; i < projectStates.length; i++) {
      const fresh = freshByProjectId.get(String(projectStates[i].projectId))
      if (fresh) projectStates[i] = fresh
      // Unlinked since the first read: its file map is gone, so apply nothing.
      else busyProjectIds.add(String(projectStates[i].projectId))
    }

    const blockedFolderIds = new Set()
    const blockedFileIds = new Set()
    for (const { projectId, driveFolderId } of blockedStates) {
      const fresh = freshByProjectId.get(String(projectId))
      if (driveFolderId) blockedFolderIds.add(driveFolderId)
      for (const id of Object.keys(fresh?.folderMap || {})) blockedFolderIds.add(id)
      for (const file of Object.values(fresh?.fileMap || {})) {
        if (file?.driveFileId) blockedFileIds.add(file.driveFileId)
      }
    }

    const projectByFolderId = {}
    const projectByFileId = {}
    const folderMap = {}
    // Overleaf tree and doc lookups for this poll, see _pollProjectEntry.
    const pollProjectCache = new Map()
    // Set when a change could not be checked against Overleaf state. Its page
    // token is then not saved, so the next poll fetches it again.
    let deferredChanges = Boolean(replay && deniedProjectIds.has(replay.projectId))

    for (const st of projectStates) {
      if (st.driveFolderId) {
        projectByFolderId[st.driveFolderId] = st
        folderMap[st.driveFolderId] = { state: st, relativePath: '' }
      }
      if (st.folderMap) {
        for (const [subFolderId, relFolderPath] of Object.entries(st.folderMap)) {
          folderMap[subFolderId] = { state: st, relativePath: relFolderPath }
        }
      }
      if (st.fileMap) {
        for (const [p, fInfo] of Object.entries(st.fileMap)) {
          if (fInfo?.driveFileId) {
            projectByFileId[fInfo.driveFileId] = {
              state: st,
              path: p,
              info: fInfo,
            }
          }
        }
      }
    }

    for (const change of allChanges) {
      const fileId = change.fileId
      const isRemoved = change.removed === true || change.file?.trashed === true
      const file = change.file
      if (blockedFolderIds.has(fileId) || blockedFileIds.has(fileId) ||
          file?.parents?.some(id => blockedFolderIds.has(id))) continue

      // Case 1: Folder change in Google Drive
      if (file && file.mimeType === 'application/vnd.google-apps.folder') {
        const isDirectChildOfRoot = file.parents?.includes(rootFolderId)

        if (isDirectChildOfRoot) {
          if (blockedFolderIds.has(file.id)) {
            continue
          }
          if (!isRemoved) {
            const existingState =
              projectByFolderId[file.id] ||
              projectStates.find(s => s.folderName === file.name)
            if (!existingState && !replay) {
              try {
                await _createProjectFromDriveFolder(
                  userId,
                  userObjectId,
                  file,
                  projectByFolderId,
                  folderMap,
                  projectStates
                )
                await db.googleDriveUserCredentials.updateOne(
                  { user_id: userObjectId },
                  { $pull: { skippedFolders: { driveFolderId: file.id } } }
                )
              } catch (err) {
                // One folder that cannot become a project must not stall the account.
                logger.warn(
                  { err, userId, driveFolderId: file.id },
                  'GoogleDriveSync: skipping Drive folder that could not be created as a project'
                )
                await db.googleDriveUserCredentials.updateOne(
                  { user_id: userObjectId },
                  {
                    $push: {
                      skippedFolders: {
                        $each: [{ name: file.name, driveFolderId: file.id, reason: 'project_create_failed', skippedAt: new Date() }],
                        $slice: -20,
                      },
                    },
                  }
                )
              }
              continue
            }
          } else {
            // The folder is gone, so a notice that it could not be created is stale.
            await db.googleDriveUserCredentials.updateOne(
              { user_id: userObjectId },
              { $pull: { skippedFolders: { driveFolderId: fileId } } }
            )
            // Project folder removed / trashed in Drive: unlink the project and
            // stop syncing it, but keep every Overleaf file untouched.
            const st = projectByFolderId[fileId]
            if (st) {
              if (busyProjectIds.has(String(st.projectId))) {
                deferredChanges = true
                continue
              }
              logger.info(
                { projectId: st.projectId, userId },
                'Google Drive project folder trashed or deleted: unlinking project, Overleaf files kept'
              )
              await _markProjectUnlinked(st.projectId, DRIVE_FOLDER_TRASHED)
              continue
            }
          }
        } else if (!isRemoved && file.parents && file.parents.length > 0) {
          // Nested subfolder added in Google Drive
          const parentFolderEntry = await resolveDriveFolderHierarchy(
            userId,
            file.parents[0],
            rootFolderId,
            projectStates,
            folderMap,
            busyProjectIds,
            blockedFolderIds
          )
          if (parentFolderEntry && parentFolderEntry.state) {
            if (busyProjectIds.has(String(parentFolderEntry.state.projectId))) {
              deferredChanges = true
              continue
            }
            const relPath = parentFolderEntry.relativePath
              ? `${parentFolderEntry.relativePath}/${_sanitizeDriveName(file.name)}`
              : _sanitizeDriveName(file.name)
            folderMap[file.id] = {
              state: parentFolderEntry.state,
              relativePath: relPath,
            }
            try {
              await db.googleDriveProjectStates.updateOne(
                { projectId: _toObjectId(parentFolderEntry.state.projectId) },
                { $set: { [`folderMap.${file.id}`]: relPath } }
              )
            } catch {
              deferredChanges = true
            }
          }
        }
      }

      // Case 2: File removed
      if (isRemoved) {
        const mapping = projectByFileId[fileId]
        if (mapping) {
          const { state: st, path: filePath } = mapping
          if (!isIgnoredFile(filePath)) {
            if (busyProjectIds.has(String(st.projectId))) {
              deferredChanges = true
              continue
            }
            // The changes feed reports removed for lost access too. Only a
            // gone file (404 or trashed) is evidence of deletion.
            const probe = await _driveFileState(userId, fileId)
            if (probe.state === 'error') {
              deferredChanges = true
              continue
            }
            if (probe.state === 'present') {
              logger.warn(
                { projectId: st.projectId, filePath, fileId },
                'GoogleDriveSync: Drive file removed from view but still exists, unlinking project'
              )
              await _markProjectUnlinked(st.projectId, 'drive_access_lost')
              pollProjectCache.delete(String(st.projectId))
              continue
            }
            if (!(await _driveDeletionProven(userId, probe, st.driveFolderId))) {
              deferredChanges = true
              continue
            }
            const ovEntity = await _pollOverleafEntity(pollProjectCache, st.projectId, filePath)
            pollProjectCache.delete(String(st.projectId))
            try {
              const updatedMap = { ...(st.fileMap || {}) }
              const operations = driveOperations(st.projectId, userId, userId)
              operations.probe = () => probe
              // _driveDeletionProven already verified access in this poll.
              operations.accessible = () => true
              if (ovEntity && _hasPendingEdit(st, filePath)) {
                const base = updatedMap[filePath]
                updatedMap[filePath] = { ...base, rev: null, overleafHash: null }
              }
              const report = await reconcileDrive({
                local: ovEntity ? { [filePath]: ovEntity } : {},
                remote: {},
                fileMap: updatedMap,
                operations,
                change: { id: fileId, path: filePath, removed: true },
              })
              if (report.retry || report.errors.length || report.skipped.length) {
                deferredChanges = true
                continue
              }
              st.fileMap = updatedMap
              delete projectByFileId[fileId]
              await db.googleDriveProjectStates.updateOne(
                { projectId: st.projectId },
                { $set: { fileMap: updatedMap, lastSyncedAt: new Date() } }
              )
              await _clearSkippedFile(st.projectId, filePath)
            } catch (err) {
              logger.warn(
                { err, projectId: st.projectId, filePath },
                'Error deleting entity'
              )
              deferredChanges = true
              continue
            }
          }
        }
        continue
      }

      // Case 3: File modified / created in Drive
      if (file && file.mimeType !== 'application/vnd.google-apps.folder') {
        if (!_isDownloadableDriveFile(file, _maxImportBytes())) {
          continue
        }
        let targetState = null
        let relativePath = null

        if (file.parents && file.parents.length > 0) {
          for (const parentId of file.parents) {
            const folderEntry = await resolveDriveFolderHierarchy(
              userId,
              parentId,
              rootFolderId,
              projectStates,
              folderMap,
              busyProjectIds,
              blockedFolderIds
            )
            if (folderEntry && folderEntry.state) {
              targetState = folderEntry.state
              relativePath = folderEntry.relativePath
                ? `${folderEntry.relativePath}/${_sanitizeDriveName(file.name)}`
                : _sanitizeDriveName(file.name)
              break
            }
          }
        }

        const mapping = projectByFileId[file.id]
        if (!targetState && mapping) {
          targetState = mapping.state
          if (file.name) {
            const oldDir = path.posix.dirname(mapping.path)
            const name = _sanitizeDriveName(file.name)
            relativePath = oldDir === '.' ? name : `${oldDir}/${name}`
          } else {
            relativePath = mapping.path
          }
        }

        if (!targetState || !relativePath) {
          continue
        }

        const cleanPath = normalizePath(relativePath)
        if (isIgnoredFile(cleanPath)) {
          continue
        }

        const projectId = targetState.projectId
        if (checkPath(cleanPath) === 'invalid_name') {
          await _recordSkippedDriveFile(projectId, file, cleanPath, 'invalid_name')
          continue
        }
        if (
          busyProjectIds.has(String(projectId)) ||
          (mapping?.state && busyProjectIds.has(String(mapping.state.projectId)))
        ) {
          deferredChanges = true
          continue
        }

        // Handle rename or move for a known Drive file ID
        if (mapping && normalizePath(mapping.path) !== cleanPath) {
          const oldPath = normalizePath(mapping.path)
          const oldState = mapping.state
          const oldInfo = mapping.info || oldState.fileMap?.[oldPath] || {}

          let entityId = oldInfo.entityId
          let entityType = oldInfo.entityType

          if (!entityId || !entityType) {
            try {
              const entities = await _getPollProjectEntities(
                pollProjectCache,
                projectId
              )
              const docEntry = entities.docsByPath.get(oldPath)
              if (docEntry) {
                entityId = docEntry.doc?._id
                entityType = 'doc'
              } else {
                const fileEntry = entities.filesByPath.get(oldPath)
                if (fileEntry) {
                  entityId = fileEntry.file?._id
                  entityType = 'file'
                }
              }
            } catch (entityLookupErr) {
              logger.debug(
                { entityLookupErr, oldPath, projectId },
                'Could not lookup entity during rename/move'
              )
              deferredChanges = true
              continue
            }
          }

          if (!entityType) {
            entityType = isBinaryFile(oldPath, file.mimeType) ? 'file' : 'doc'
          }

          const oldDir = path.posix.dirname(oldPath)
          const newDir = path.posix.dirname(cleanPath)
          const oldName = path.posix.basename(oldPath)
          const newName = path.posix.basename(cleanPath)

          pollProjectCache.delete(String(projectId))
          if (oldDir !== newDir) {
            const newFolderId = await _ensureFolderPathInOverleaf(
              projectId,
              newDir,
              userId
            )
            logger.info(
              { projectId, entityId, oldPath, cleanPath, newFolderId },
              'Moving Overleaf entity by stable Drive file ID'
            )
            await EditorController.promises.moveEntity(
              projectId,
              entityId,
              newFolderId,
              entityType,
              userId,
              'google-drive'
            )
          }

          if (oldName !== newName) {
            logger.info(
              { projectId, entityId, oldPath, cleanPath, newName },
              'Renaming Overleaf entity by stable Drive file ID'
            )
            await EditorController.promises.renameEntity(
              projectId,
              entityId,
              entityType,
              newName,
              userId,
              'google-drive'
            )
          }

          const updatedFileMap = { ...(oldState.fileMap || {}) }
          delete updatedFileMap[oldPath]
          const updatedEntry = {
            ...oldInfo,
            driveFileId: file.id,
            entityId,
            entityType,
            md5Checksum: oldInfo.md5Checksum,
            modifiedTime: file.modifiedTime
              ? new Date(file.modifiedTime)
              : oldInfo.modifiedTime || new Date(),
          }
          updatedFileMap[cleanPath] = updatedEntry
          oldState.fileMap = updatedFileMap
          if (targetState !== oldState) {
            targetState.fileMap = {
              ...(targetState.fileMap || {}),
              [cleanPath]: updatedEntry,
            }
          }

          mapping.path = cleanPath
          mapping.info = updatedEntry
          mapping.state = targetState

          await db.googleDriveProjectStates.updateOne(
            { projectId: _toObjectId(oldState.projectId) },
            { $set: { fileMap: updatedFileMap, lastSyncedAt: new Date() } }
          )
          if (
            targetState !== oldState &&
            targetState.projectId !== oldState.projectId
          ) {
            await db.googleDriveProjectStates.updateOne(
              { projectId: _toObjectId(targetState.projectId) },
              {
                $set: { fileMap: targetState.fileMap, lastSyncedAt: new Date() },
              }
            )
          }
        }

        // The Changes API reports a real change regardless of who caused it -
        // including our own outbound pushes to Drive. If this file's checksum
        // already matches what we last recorded, it's already fully
        // reflected in our state (either we already pulled it, or we're the
        // ones who just wrote it), so there's nothing new to do. Without this
        // check, every self-caused Drive write loops back through here on
        // the next poll and gets needlessly re-fetched - and, if Overleaf's
        // rev happens to have moved on since, misclassified as a concurrent
        // edit conflict.
        const lastMappedForFile = targetState.fileMap?.[cleanPath]
        if (
          file.md5Checksum &&
          lastMappedForFile?.md5Checksum &&
          file.md5Checksum === lastMappedForFile.md5Checksum
        ) {
          continue
        }

        let ovEntity = null
        try {
          const allDocs = await _getPollProjectDocsById(
            pollProjectCache,
            projectId
          )
          const entities = await _getPollProjectEntities(
            pollProjectCache,
            projectId
          )
          const docEntry = entities.docsByPath.get(cleanPath)
          if (docEntry) {
            const docContent = allDocs.get(docEntry.doc?._id?.toString())
            ovEntity = {
              type: 'doc',
              id: docEntry.doc?._id,
              lines: docContent?.lines || [],
              rev: docContent?.rev ?? 0,
            }
          } else {
            const fileEntry = entities.filesByPath.get(cleanPath)
            if (fileEntry) {
              ovEntity = {
                type: 'file',
                id: fileEntry.file?._id,
                hash: fileEntry.file?.hash,
              }
            }
          }
        } catch (checkErr) {
          // Local state is unknown, so applying the Drive copy could overwrite
          // unsynced Overleaf edits. Skip this change and retry it next poll.
          logger.warn(
            { checkErr, projectId, path: cleanPath },
            'Could not check entity conflict state in pollUserChanges, deferring change'
          )
          deferredChanges = true
          continue
        }

        pollProjectCache.delete(String(projectId))
        const updatedMap = { ...(targetState.fileMap || {}) }
        const report = await reconcileDrive({
          local: ovEntity ? { [cleanPath]: ovEntity } : {},
          remote: { [cleanPath]: file },
          fileMap: updatedMap,
          operations: driveOperations(projectId, userId, userId),
          change: { id: file.id, path: cleanPath, version: file.md5Checksum },
        })
        if (report.retry || report.errors.length || report.skipped.length) {
          deferredChanges = true
          continue
        }
        const update = { $set: { fileMap: updatedMap, lastSyncedAt: new Date() } }
        if (report.conflicts.length) {
          update.$push = { conflicts: {
            $each: report.conflicts.map(item => ({ ...item, detectedAt: new Date() })),
            $slice: -20,
          } }
        }
        await db.googleDriveProjectStates.updateOne({ projectId: _toObjectId(projectId) }, update)
        targetState.fileMap = updatedMap
        projectByFileId[file.id] = { state: targetState, path: cleanPath, info: updatedMap[cleanPath] }
        await _clearSkippedFile(projectId, cleanPath)
      }
    }

    // Keep the old token when a change was deferred, so the next poll fetches
    // it again. Changes applied in this poll are then seen again, and the
    // checksum check skips those that carry an md5Checksum.
    if (!(await hasGoogleDriveAccess(userId))) deferredChanges = true
    ownedIds = await _ownedProjectIds(userId, projectStates.map(state => state.projectId))
    for (const state of projectStates) {
      if (!ownedIds.has(String(state.projectId)) && !(await hasProjectAccess(state.projectId, userId))) deferredChanges = true
    }
    if (!replay && newStartPageToken && !deferredChanges) {
      await db.googleDriveUserCredentials.updateOne(
        { user_id: userObjectId },
        {
          $set: {
            startPageToken: newStartPageToken,
            updatedAt: new Date(),
          },
        }
      )
    }

    return {
      success: true,
      processedCount: allChanges.length,
      newStartPageToken,
      ...(deferredChanges ? { deferredChanges: true } : {}),
      ...(replayFailures.length ? { replayFailures } : {}),
    }
  } finally {
    stopHeartbeat()
    if (lockedIds.length) {
      const result = await db.googleDriveProjectStates.updateMany(
        {
          projectId: { $in: lockedIds.map(lock => lock.projectId) },
          lockToken: { $in: lockedIds.map(lock => lock.token) },
        },
        { $set: { isSyncing: false, lockExpiresAt: null }, $unset: { lockToken: '' } }
      ).catch(err => logger.warn({ err, userId }, 'Failed to release project locks'))
      if (result && result.matchedCount !== lockedIds.length) {
        logger.warn({ userId }, 'Some Google Drive project locks were no longer held by this owner; not released')
      }
    }
  }
}

/**
 * Returns the current synchronization status for an Overleaf project.
 *
 * @param {string|ObjectId} projectId
 * @returns {Promise<{ linked: boolean, driveFolderId?: string, folderName?: string, syncStatus: string, lastSyncedAt?: Date|null, lastError?: string|null, isSyncing: boolean, fileCount: number }>}
 */
async function getProjectStatus(projectId, userId) {
  // Whether Google Drive is linked at all is an account-level property
  // (googleDriveUserCredentials), not something recorded per-project. A
  // project only gets a googleDriveProjectStates document once it has been
  // synced at least once, so a missing state must not be reported as
  // "unlinked" when the user's account is in fact linked - otherwise the
  // "Sync this project now" action (which is what creates that first state
  // document) can never be reached, because the UI disables it whenever
  // linked is false.
  let accountLinked = true
  if (userId) {
    const linkStatus = await GoogleDriveOAuthManager.isLinked(userId)
    accountLinked = Boolean(linkStatus?.isLinked)
  }

  const projectObjectId = _toObjectId(projectId)
  const state = await db.googleDriveProjectStates.findOne({
    projectId: projectObjectId,
  })

  if (!accountLinked) {
    return {
      linked: false,
      syncStatus: 'unlinked',
      isSyncing: false,
      fileCount: 0,
    }
  }

  // Background sync is skipped while Google Drive is turned off for the credential
  // holder or project owner; report it so the panel can say why.
  const turnedOff = !(await hasProjectAccess(projectId, state?.userId || userId))

  if (!state) {
    // Account is linked, but this project has never been synced yet.
    return { linked: true, syncStatus: 'idle', isSyncing: false, fileCount: 0, turnedOff }
  }

  return {
    linked: true,
    turnedOff,
    driveFolderId: state.driveFolderId || null,
    folderName: state.folderName || null,
    ...(state.skippedFiles?.length ? { skippedFiles: state.skippedFiles } : {}),
    syncStatus: state.reconciliationRequired ? 'reconciliation-required' : (state.syncStatus || 'idle'),
    ...(state.reconciliationRequired ? { reconciliationRequired: true } : {}),
    lastSyncedAt: state.lastSyncedAt || null,
    lastManualSyncAt: state.lastManualSyncAt || null,
    lastError: state.reconciliationRequired
      ? 'Google Drive history is unavailable. Compare both copies and contact an administrator before resuming sync.'
      : state.lastError || null,
    isSyncing: Boolean(state.isSyncing),
    fileCount: state.fileMap ? Object.keys(state.fileMap).length : 0,
    ...(state.syncSuspended !== undefined
      ? { syncSuspended: Boolean(state.syncSuspended) }
      : {}),
    ...(state.suspendReason ? { suspendReason: state.suspendReason } : {}),
    ...(state.unlinked
      ? { unlinked: true, unlinkReason: state.unlinkReason || null }
      : {}),
    ...(state.conflicts ? { conflicts: state.conflicts } : {}),
  }
}

const GoogleDriveSyncManager = {
  isIgnoredFile,
  isBinaryFile,
  generateConflictPath,
  normalizePath,
  encodePathKey,
  decodePathKey,
  recordSyncFailure,
  clearSyncFailure,
  acquireProjectLock,
  releaseProjectLock,
  startProjectLockHeartbeat,
  enforceManualSyncCooldown,
  hasProjectAccess,
  assertUserMayManageProjectSync,
  handleOutboundDocUpdate,
  handleOutboundFileUpdate,
  handleOutboundMove,
  handleOutboundDelete,
  syncProject,
  pollUserChanges,
  reconcileExistingDriveProjects,
  getProjectStatus,
  resolveDriveFolderHierarchy,
  _ensureFolderPathInOverleaf,
  getOrCreateProjectFolder,
  _createProjectFromDriveFolder,
  downloadDriveFolderToOverleaf,
}

export default GoogleDriveSyncManager
export {
  isIgnoredFile,
  isBinaryFile,
  generateConflictPath,
  normalizePath,
  encodePathKey,
  decodePathKey,
  recordSyncFailure,
  clearSyncFailure,
  acquireProjectLock,
  releaseProjectLock,
  startProjectLockHeartbeat,
  enforceManualSyncCooldown,
  hasProjectAccess,
  assertUserMayManageProjectSync,
  handleOutboundDocUpdate,
  handleOutboundFileUpdate,
  handleOutboundMove,
  handleOutboundDelete,
  syncProject,
  pollUserChanges,
  reconcileExistingDriveProjects,
  getProjectStatus,
  resolveDriveFolderHierarchy,
  _ensureFolderPathInOverleaf,
  getOrCreateProjectFolder,
  _createProjectFromDriveFolder,
  downloadDriveFolderToOverleaf,
}
