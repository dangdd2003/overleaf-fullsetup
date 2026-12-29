import ProjectGetter from '../../../../app/src/Features/Project/ProjectGetter.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import LockManager from '../../../../app/src/infrastructure/LockManager.mjs'
import SafePath from '../../../../app/src/Features/Project/SafePath.mjs'
import ProjectContentIO, {
  docHash,
} from '../../../git-sync/app/src/ProjectContentIO.mjs'
import { overleafRejects } from '../../../git-sync/app/src/Exclusions.mjs'
import { readText } from '../../../git-sync/app/src/TextFile.mjs'
import GitBridgeFileTokenManager from './GitBridgeFileTokenManager.mjs'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { fetchJson, fetchNothing, RequestFailedError } from '@overleaf/fetch-utils'
import { Snapshot } from 'overleaf-editor-core'
import { db, ObjectId } from '../../../../app/src/infrastructure/mongodb.mjs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

// Longer than the 6 minutes git-bridge waits for a postback, so a push it still
// waits for keeps its lock. A web process that dies blocks pushes this long.
const PUSH_LOCK_SECONDS = 10 * 60
const pushLockManager = LockManager.withTimeout(PUSH_LOCK_SECONDS)
const _pushLocks = new Map()

/**
 * Serializes async work per projectId so concurrent pushes to the same project
 * do not interleave downloads, writes, or entity deletions — both within this
 * process and across web replicas via the Redis LockManager.
 */
function _withPushLock(projectId, fn) {
  const key = String(projectId)
  const runDistributed = () =>
    pushLockManager.promises.runWithLock('git-bridge-push', key, fn)
  const prev = _pushLocks.get(key) || Promise.resolve()
  const next = prev.then(runDistributed)
  const tail = next.catch(() => {})
  _pushLocks.set(key, tail)
  tail.then(() => {
    if (_pushLocks.get(key) === tail) {
      _pushLocks.delete(key)
    }
  })
  return next
}

/**
 * Origin of the git-bridge service that sends pushes. The file URLs and the
 * postback URL in a push point back at git-bridge, so anything else is refused.
 * Otherwise a push could make this process fetch an arbitrary URL, or send one
 * a request, from inside the network.
 */
function gitBridgeOrigin() {
  if (Settings.gitBridgePublicBaseUrl) {
    try {
      return new URL(Settings.gitBridgePublicBaseUrl).origin
    } catch {}
  }
  // Same defaults as the nginx proxy (server-ce/init_scripts/200_nginx_config_template.sh)
  const host = process.env.GIT_BRIDGE_HOST || 'git-bridge'
  const port = process.env.GIT_BRIDGE_PORT || '8000'
  return new URL(`http://${host}:${port}`).origin
}

function isGitBridgeUrl(url) {
  if (typeof url !== 'string') return false
  try {
    return new URL(url).origin === gitBridgeOrigin()
  } catch {
    return false
  }
}

// git-bridge caps pushed files too; never hold more than one upload's worth here
async function _readCapped(response, filePath) {
  const limit = Settings.maxUploadSize
  const tooLarge = () => new Error(`${filePath} is larger than ${limit} bytes`)
  if (Number(response.headers?.get('content-length')) > limit) throw tooLarge()
  if (!response.body) return Buffer.alloc(0)
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw tooLarge()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

async function _getProject(projectId, projection) {
  const fn =
    ProjectGetter.promises?.getProjectWithoutLock ||
    ProjectGetter.getProjectWithoutLock
  if (typeof fn === 'function') {
    return await fn(projectId, projection)
  }
  return null
}

async function _getUser(userId, projection) {
  if (UserGetter.promises?.getUser) {
    return await UserGetter.promises.getUser(userId, projection)
  }
  if (typeof UserGetter.getUser === 'function') {
    return await new Promise(resolve => {
      UserGetter.getUser(userId, projection, (err, user) => {
        if (err) resolve(null)
        else resolve(user)
      })
    })
  }
  return null
}

/**
 * Link git-bridge fetches for a current binary file. The token is minted per
 * file and expires after an hour.
 */
function _fileLink(baseUrl, projectId, fileId, userId) {
  // Git Bridge binary file endpoint. git-bridge fetches this URL itself with an
  // unauthenticated GET, so the URL carries a short-lived token scoped to this
  // project + file. The parameter must be named `token` for git-bridge's
  // resource cache to strip it from its cache keys.
  const url = `${baseUrl}/api/v0/docs/${projectId}/file/${fileId}`
  const token = GitBridgeFileTokenManager.createSubjectToken(projectId, fileId, userId)
  return _appendToken(url, token)
}

/**
 * Link git-bridge fetches for a binary file by content hash, used for files in
 * an older version that have no current copy. Same token rules as _fileLink.
 */
function _blobLink(baseUrl, projectId, hash, userId) {
  const url = `${baseUrl}/api/v0/docs/${projectId}/blob/${hash}`
  const token = GitBridgeFileTokenManager.createSubjectToken(projectId, `blob:${hash}`, userId)
  return _appendToken(url, token)
}

/** Appends the `token` query parameter when a token was minted. */
function _appendToken(url, token) {
  return token ? `${url}?token=${encodeURIComponent(token)}` : url
}

/** Maps the content hash of each current binary file to its file id. */
function _currentFileIdsByHash(folder, map = new Map()) {
  for (const file of folder?.fileRefs || []) {
    if (file?._id && file.hash && !map.has(file.hash)) {
      map.set(file.hash, file._id.toString())
    }
  }
  for (const subFolder of folder?.folders || []) {
    _currentFileIdsByHash(subFolder, map)
  }
  return map
}

/**
 * The project tree at an older version, read from history-v1. Text files are
 * content in srcs. Binary files are atts: a current file with the same hash
 * gives its existing link, otherwise the blob is served by hash.
 *
 * @returns {Promise<{srcs: Array, atts: Array}|null>} null if history has no
 *   such version
 */
async function _getSnapshotFromHistory(projectId, versionId, baseUrl, project, userId) {
  let raw
  try {
    raw = await HistoryManager.promises.getContentAtVersion(
      projectId,
      versionId
    )
  } catch (err) {
    if (
      err.message?.includes('does not have a history id') ||
      (err instanceof RequestFailedError &&
        [400, 404, 422].includes(err.response?.status))
    ) {
      logger.debug(
        { projectId, versionId },
        'version not found in project-history for snapshot'
      )
      return null
    }
    throw err
  }
  const snapshot = Snapshot.fromRaw(raw)
  const currentFileIds = _currentFileIdsByHash(project.rootFolder?.[0])

  const srcs = []
  const atts = []
  for (const pathname of snapshot.getFilePathnames().sort()) {
    const file = snapshot.getFile(pathname)
    const content = file.getContent()
    if (file.isEditable() && typeof content === 'string') {
      srcs.push([content, pathname])
      continue
    }
    const hash = file.getHash()
    if (!hash) {
      throw new Error(`${pathname} in version ${versionId} has no content hash`)
    }
    const fileId = currentFileIds.get(hash)
    const url = fileId
      ? _fileLink(baseUrl, projectId, fileId, userId)
      : _blobLink(baseUrl, projectId, hash, userId)
    atts.push([url, pathname])
  }
  return { srcs, atts }
}

function _isTextPath(filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase()
  const textExtensions = Settings.textExtensions || [
    'tex',
    'latex',
    'sty',
    'cls',
    'bst',
    'bib',
    'bibtex',
    'txt',
    'tikz',
    'mtx',
    'rtex',
    'md',
    'asy',
    'dtx',
    'ins',
    'csv',
  ]
  const baseName = path.basename(filePath).toLowerCase()
  const isKnownTextFile = [
    'makefile',
    'dockerfile',
    'licence',
    'license',
    'readme',
    '.gitignore',
    '.latexmkrc',
    'latexmkrc',
  ].includes(baseName)
  return (
    textExtensions.includes(ext) ||
    isKnownTextFile ||
    (!ext && !baseName.includes('.'))
  )
}

/**
 * The function that reports a push's result to git-bridge. The postback is sent
 * only to git-bridge. Any other URL is dropped.
 */
function _postbackTo(projectId, postbackUrl) {
  const trustedPostbackUrl = isGitBridgeUrl(postbackUrl) ? postbackUrl : null
  if (postbackUrl && !trustedPostbackUrl) {
    logger.warn(
      { projectId },
      'ignoring git-bridge push postback outside the git-bridge origin'
    )
  }
  return async json => {
    if (!trustedPostbackUrl) return
    await fetchNothing(trustedPostbackUrl, {
      method: 'POST',
      json,
      // The project's push lock is held until this returns
      signal: AbortSignal.timeout(30_000),
    })
  }
}

async function _postbackError(postback, message) {
  try {
    await postback({ code: 'error', message })
  } catch (postbackErr) {
    logger.error({ postbackErr }, 'failed to send error postback to git-bridge')
  }
}

/**
 * Runs one guarded change. Returns false when the path was edited, moved or
 * deleted in the editor since the push was checked; that version is kept.
 */
async function _unlessEdited(change) {
  try {
    await change()
    return true
  } catch (err) {
    if (
      err instanceof Errors.UploadConflictError ||
      err instanceof Errors.NotFoundError
    ) {
      return false
    }
    throw err
  }
}

/**
 * Whether the project holds anything other than what was pushed.
 *
 * @param {Map} before the project before the push, by path
 * @param {Map} after the project after it
 * @param {Set<string>} pushed every path in the push
 * @param {Map<string, string|null>} written the paths it changed, with the
 *   content hash of each doc
 */
function _changedDuringPush(before, after, pushed, written) {
  for (const relPath of after.keys()) {
    if (!pushed.has(relPath)) return true
  }
  for (const relPath of pushed) {
    const expected = written.has(relPath)
      ? written.get(relPath)
      : before.get(relPath)?.hash
    if (!after.has(relPath)) return true
    if (expected && after.get(relPath).hash !== expected) return true
  }
  return false
}

const GitBridgeSnapshotManager = {
  /** Removes git-bridge's copy of a project that no longer exists. */
  async deleteRepository(projectId) {
    await fetchNothing(`${gitBridgeOrigin()}/api/projects/${projectId}`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(30_000),
    })
  },

  /** The project with its latest version, or null if it does not exist. */
  async _getLatestVersion(projectId) {
    try {
      if (DocumentUpdaterHandler?.promises?.flushProjectToMongo) {
        await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
      } else if (
        typeof DocumentUpdaterHandler?.flushProjectToMongo === 'function'
      ) {
        await new Promise(resolve => {
          DocumentUpdaterHandler.flushProjectToMongo(projectId, () => resolve())
        })
      }
    } catch (err) {
      logger.debug({ err, projectId }, 'failed to flush project before getDoc')
    }

    const project = await _getProject(projectId, {
      _id: 1,
      version: 1,
      lastUpdatedAt: 1,
      lastUpdatedBy: 1,
      owner_ref: 1,
    })
    if (!project) return null

    let historyVersion = null
    if (Settings.apis?.project_history?.url) {
      try {
        const historyData = await fetchJson(
          `${Settings.apis.project_history.url}/project/${projectId}/version`,
          { signal: AbortSignal.timeout(5000) }
        )
        if (typeof historyData?.version === 'number') {
          historyVersion = historyData.version
        }
      } catch (err) {
        logger.debug(
          { err, projectId },
          'could not get version from project-history'
        )
      }
    }

    let docVersionsSum = 0
    try {
      let docVersions = []
      if (DocstoreManager.promises?.getAllDocVersions) {
        docVersions =
          await DocstoreManager.promises.getAllDocVersions(projectId)
      } else if (typeof DocstoreManager.getAllDocVersions === 'function') {
        docVersions = await new Promise((resolve, reject) => {
          DocstoreManager.getAllDocVersions(projectId, (err, docs) =>
            err ? reject(err) : resolve(docs)
          )
        })
      }
      if (Array.isArray(docVersions)) {
        for (const doc of docVersions) {
          if (typeof doc?.version === 'number') {
            docVersionsSum += doc.version
          }
        }
      }
    } catch (err) {
      logger.debug(
        { err, projectId },
        'could not get doc versions from docstore'
      )
    }

    const baseProjectVersion = project.version || 0
    const docstoreVersion = baseProjectVersion + docVersionsSum
    const latestVerId = Math.max(
      historyVersion || 0,
      docstoreVersion,
      baseProjectVersion
    )
    return { project, latestVerId }
  },

  async getDoc(projectId) {
    const latest = await this._getLatestVersion(projectId)
    if (!latest) return null
    const { project, latestVerId } = latest

    let authorEmail = `git@${new URL(Settings.siteUrl).hostname}`
    let authorName = `${Settings.appName} User`

    // The commit is credited to whoever made the latest change
    const authorRef = project.lastUpdatedBy || project.owner_ref
    if (authorRef) {
      let user = authorRef
      if (
        typeof user === 'string' ||
        (user && !user.email && !user.first_name)
      ) {
        try {
          const fetchedUser = await _getUser(authorRef, {
            email: 1,
            first_name: 1,
            last_name: 1,
            name: 1,
          })
          if (fetchedUser) {
            user = fetchedUser
          }
        } catch (err) {
          logger.warn({ err, projectId }, 'failed to fetch the author of the latest change')
        }
      }
      if (user && user.email) {
        authorEmail = user.email
      }
      const fullName =
        `${user?.first_name || ''} ${user?.last_name || ''}`.trim() ||
        user?.name
      if (fullName) {
        authorName = fullName
      }
    }

    return {
      latestVerId,
      latestVerAt: project.lastUpdatedAt
        ? new Date(project.lastUpdatedAt).toISOString()
        : new Date().toISOString(),
      latestVerBy: {
        email: authorEmail,
        name: authorName,
      },
    }
  },

  async getSavedVers(projectId) {
    const docInfo = await this.getDoc(projectId)
    if (!docInfo) return []

    const savedVers = []
    const seenVersionIds = new Set()

    try {
      if (db.projectHistoryLabels?.find && ObjectId.isValid(projectId)) {
        // Labels the AI makes by itself would each become a git version
        const labels = await db.projectHistoryLabels
          .find({
            project_id: new ObjectId(projectId),
            automatic: { $exists: false },
          })
          .sort({ version: 1, created_at: 1 })
          .toArray()

        // Labels are often made by the same person, so each user is fetched once.
        const labelUsers = new Map()
        for (const label of labels || []) {
          const verId =
            typeof label.version === 'number'
              ? label.version
              : parseInt(label.version, 10)
          if (isNaN(verId)) continue

          let labelAuthorEmail = docInfo.latestVerBy.email
          let labelAuthorName = docInfo.latestVerBy.name

          if (label.user_id) {
            try {
              const userKey = String(label.user_id)
              if (!labelUsers.has(userKey)) {
                labelUsers.set(
                  userKey,
                  await _getUser(label.user_id, {
                    email: 1,
                    first_name: 1,
                    last_name: 1,
                    name: 1,
                  })
                )
              }
              const labelUser = labelUsers.get(userKey)
              if (labelUser?.email) {
                labelAuthorEmail = labelUser.email
              }
              const fullName =
                `${labelUser?.first_name || ''} ${labelUser?.last_name || ''}`.trim() ||
                labelUser?.name
              if (fullName) {
                labelAuthorName = fullName
              }
            } catch (err) {
              logger.debug(
                { err, labelUserId: label.user_id },
                'failed to fetch label user'
              )
            }
          }

          seenVersionIds.add(verId)
          savedVers.push({
            versionId: verId,
            comment: label.comment || `Version ${verId}`,
            user: {
              email: labelAuthorEmail,
              name: labelAuthorName,
            },
            createdAt: label.created_at
              ? new Date(label.created_at).toISOString()
              : new Date().toISOString(),
          })
        }
      }
    } catch (err) {
      logger.warn(
        { err, projectId },
        'failed to fetch projectHistoryLabels for getSavedVers'
      )
    }

    if (!seenVersionIds.has(docInfo.latestVerId)) {
      savedVers.push({
        versionId: docInfo.latestVerId,
        comment: 'Current version',
        user: docInfo.latestVerBy,
        createdAt: docInfo.latestVerAt,
      })
    }

    return savedVers
  },

  /**
   * The project tree at versionId. The latest version is read from the live
   * project; an older one comes from project-history. Returns null if the
   * project or the version does not exist.
   *
   * @param {string} projectId
   * @param {number} versionId
   * @param {string} baseUrl the web origin git-bridge can reach this process at
   *   (see requestOrigin in GitBridgeApiController); file URLs are built on it
   */
  async getSnapshotForVersion(projectId, versionId, baseUrl, userId) {
    if (!baseUrl) {
      throw new Error('getSnapshotForVersion needs the base URL for file links')
    }
    if (!Number.isInteger(versionId) || versionId < 0) return null
    const docInfo = await this._getLatestVersion(projectId)
    if (!docInfo) return null

    try {
      if (DocumentUpdaterHandler?.promises?.flushProjectToMongo) {
        await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
      } else if (
        typeof DocumentUpdaterHandler?.flushProjectToMongo === 'function'
      ) {
        await new Promise(resolve => {
          DocumentUpdaterHandler.flushProjectToMongo(projectId, () => resolve())
        })
      }
    } catch (err) {
      logger.debug(
        { err, projectId },
        'failed to flush project before getSnapshotForVersion'
      )
    }

    const project = await _getProject(projectId, {
      _id: 1,
      version: 1,
      rootFolder: 1,
    })
    if (!project) return null

    // An older version that history cannot resolve returns null. Serving the
    // current tree in its place would import today's content as that version.
    if (versionId !== docInfo.latestVerId) {
      return _getSnapshotFromHistory(projectId, versionId, baseUrl, project, userId)
    }

    const srcs = []
    const atts = []

    // Fetch all docs in batch to avoid N+1 queries
    let allDocsMap = {}
    try {
      const getAllDocsFn =
        DocstoreManager.promises?.getAllDocs || DocstoreManager.getAllDocs
      if (typeof getAllDocsFn === 'function') {
        const batchDocs = await getAllDocsFn(projectId)
        if (Array.isArray(batchDocs)) {
          for (const doc of batchDocs) {
            if (doc?._id) {
              allDocsMap[doc._id.toString()] = doc
            }
          }
        } else if (batchDocs && typeof batchDocs === 'object') {
          allDocsMap = batchDocs
        }
      }
    } catch (err) {
      logger.warn(
        { err, projectId },
        'error fetching batch docs from docstore, falling back to individual'
      )
    }

    async function traverseFolder(folder, currentPath = '') {
      for (const doc of folder.docs || []) {
        if (!doc?._id) continue
        const filePath = currentPath ? `${currentPath}/${doc.name}` : doc.name
        let content = ''
        const docIdStr = doc._id.toString()

        if (allDocsMap[docIdStr] !== undefined) {
          const docData = allDocsMap[docIdStr]
          const lines = docData?.lines !== undefined ? docData.lines : docData
          content = Array.isArray(lines) ? lines.join('\n') : lines || ''
        } else {
          try {
            let lines
            if (DocstoreManager.promises?.getDoc) {
              const docData = await DocstoreManager.promises.getDoc(
                projectId,
                docIdStr
              )
              lines = docData?.lines !== undefined ? docData.lines : docData
            } else {
              const docData = await new Promise((resolve, reject) => {
                DocstoreManager.getDoc(projectId, docIdStr, (err, doc) =>
                  err ? reject(err) : resolve(doc)
                )
              })
              lines = docData?.lines !== undefined ? docData.lines : docData
            }
            content = Array.isArray(lines) ? lines.join('\n') : lines || ''
          } catch (err) {
            logger.warn(
              { err, projectId, docId: doc._id },
              'error getting doc lines from docstore'
            )
          }
        }
        srcs.push([content, filePath])
      }
      for (const file of folder.fileRefs || []) {
        if (!file?._id) continue
        const filePath = currentPath ? `${currentPath}/${file.name}` : file.name
        atts.push([_fileLink(baseUrl, projectId, file._id.toString(), userId), filePath])
      }
      for (const subFolder of folder.folders || []) {
        const subPath = currentPath
          ? `${currentPath}/${subFolder.name}`
          : subFolder.name
        await traverseFolder(subFolder, subPath)
      }
    }

    if (project.rootFolder && project.rootFolder[0]) {
      await traverseFolder(project.rootFolder[0])
    }

    return { srcs, atts }
  },

  async validatePushVersion(projectId, latestVerId) {
    const docInfo = await this._getLatestVersion(projectId)
    if (!docInfo) {
      return { valid: false, code: 'invalidProject' }
    }
    const currentVer = docInfo.latestVerId
    if (
      latestVerId !== undefined &&
      latestVerId !== null &&
      currentVer !== latestVerId
    ) {
      return { valid: false, code: 'outOfDate' }
    }
    return { valid: true }
  },

  /**
   * Cheap checks on a push's file list, done before the push is accepted.
   * Returns the reason the push is refused, or null.
   *
   * `files` must be an array: a missing list would be read as "no files", and
   * every project entity would then be deleted as removed from git.
   *
   * @param {unknown} files
   * @returns {string|null}
   */
  validatePushFiles(files) {
    if (!Array.isArray(files)) {
      return 'files must be an array'
    }
    for (const file of files) {
      const rawPath = file && typeof file === 'object' ? file.name || file.path : ''
      if (typeof rawPath !== 'string' || !rawPath) {
        return 'every file needs a name'
      }
      if (file.url && !isGitBridgeUrl(file.url)) {
        return `file ${rawPath} is not served by git-bridge`
      }
    }
    return null
  },

  async processPush(projectId, user, files, postbackUrl, latestVerId) {
    const postback = _postbackTo(projectId, postbackUrl)
    let started = false
    try {
      return await _withPushLock(projectId, () => {
        started = true
        return this._runProcessPush(projectId, user, files, postback, latestVerId)
      })
    } catch (err) {
      // A push that started has sent its own postback
      if (!started) {
        // 'Timeout' is the lock's wait running out. Other errors are not.
        await _postbackError(
          postback,
          err.message === 'Timeout'
            ? 'the project is locked by another push'
            : err.message
        )
      }
      throw err
    }
  },

  async _runProcessPush(projectId, user, files, postback, latestVerId) {
    const userId = typeof user === 'object' && user !== null ? user._id : user
    logger.info(
      { projectId, userId, fileCount: files?.length },
      'processing git-bridge push'
    )
    const source = 'git-bridge'
    const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'git-push-'))

    try {
      // Refuse the whole push before any change is made if the file list is
      // malformed or a file URL does not point at git-bridge.
      const pushError = this.validatePushFiles(files)
      if (pushError) {
        throw new Error(pushError)
      }

      const pushed = new Set()
      const changed = []
      for (const file of files) {
        const relPath = (file.name || file.path).replace(/^\/+/, '')
        pushed.add(relPath)
        if (file.url) changed.push({ relPath, url: file.url })
      }

      // 1. Everything that can be refused is refused before the project changes
      const badPaths = changed
        .map(file => file.relPath)
        .filter(relPath => overleafRejects(relPath))
      if (badPaths.length > 0) {
        logger.warn({ projectId, badPaths }, 'invalid file names in git push')
        await postback({
          code: 'invalidFiles',
          errors: badPaths.map(relPath => {
            const cleanFile = relPath
              .split('/')
              .map(segment => SafePath.clean(segment))
              .join('/')
            return overleafRejects(cleanFile)
              ? { file: relPath, state: 'error' }
              : { file: relPath, cleanFile }
          }),
        })
        return
      }
      for (const file of changed) {
        // Relative paths are kept in tmpDir, so equal names do not collide
        file.fsPath = path.join(tmpDir, file.relPath)
        // The URL is not in the error: it carries a key.
        const response = await fetch(file.url, {
          signal: AbortSignal.timeout(60_000),
        })
        if (!response.ok) {
          throw new Error(`Failed to fetch /${file.relPath} from git-bridge`)
        }
        const buffer = await _readCapped(response, `/${file.relPath}`)
        await fsPromises.mkdir(path.dirname(file.fsPath), { recursive: true })
        await fsPromises.writeFile(file.fsPath, buffer)
      }

      // 2. The project may have been edited since the push was accepted. The
      // content is read before the version is checked, so when the version
      // still matches, this is the content the push was made on.
      await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
      const { folders } =
        await ProjectEntityHandler.promises.getAllEntities(projectId)
      const before = await ProjectContentIO.promises.snapshotProject(projectId)
      const validation = await this.validatePushVersion(projectId, latestVerId)
      if (!validation.valid) {
        await postback({ code: validation.code })
        return
      }

      // Apply. Each change is made only if its path is still as it was in that
      // content; an edit made meanwhile is kept.
      const written = new Map()
      let edited = false

      // 3. Delete what was removed in git, first, so that a file can take the
      // name of a folder and the reverse. A file added meanwhile is not in
      // `before`, so it stays.
      for (const [relPath, target] of before) {
        if (pushed.has(relPath)) continue
        const applied = await _unlessEdited(() =>
          EditorController.promises.deleteEntityWithPath(
            projectId,
            `/${relPath}`,
            source,
            userId,
            target
          )
        )
        if (!applied) edited = true
      }

      // git-bridge sends files only, never folders, so folders that hold no
      // pushed file go too, deepest first. One that is not empty is kept.
      const keptFolders = new Set(['.'])
      for (const relPath of pushed) {
        for (
          let dir = path.dirname(relPath);
          !keptFolders.has(dir);
          dir = path.dirname(dir)
        ) {
          keptFolders.add(dir)
        }
      }
      const removedFolders = (folders || [])
        .map(({ path: folderPath, folder }) => ({
          relPath: folderPath.replace(/^\/+/, ''),
          folder,
        }))
        .filter(({ relPath }) => relPath && !keptFolders.has(relPath))
        .sort((a, b) => b.relPath.length - a.relPath.length)
      for (const { relPath, folder } of removedFolders) {
        await _unlessEdited(() =>
          EditorController.promises.deleteEntityWithPath(
            projectId,
            `/${relPath}`,
            source,
            userId,
            { id: String(folder._id), hash: 'folder' }
          )
        )
      }

      // 4. Add and update the changed files
      for (const { relPath, fsPath } of changed) {
        const target = before.get(relPath) ?? 'new'
        const isDoc = Boolean(target.hash?.startsWith('doc:'))
        const text =
          isDoc || _isTextPath(relPath) ? await readText(fsPath) : null
        const applied = await _unlessEdited(async () => {
          if (text !== null) {
            const lines = text.split(/\r\n|\n|\r/)
            await EditorController.promises.upsertDocWithPath(
              projectId,
              `/${relPath}`,
              lines,
              source,
              userId,
              target
            )
            written.set(relPath, docHash(lines))
            return
          }
          // A doc is only ever replaced by a file in two guarded steps
          if (isDoc) {
            await EditorController.promises.deleteEntityWithPath(
              projectId,
              `/${relPath}`,
              source,
              userId,
              target
            )
          }
          await EditorController.promises.upsertFileWithPath(
            projectId,
            `/${relPath}`,
            fsPath,
            null,
            source,
            userId,
            isDoc ? 'new' : target
          )
          written.set(relPath, null)
        })
        if (!applied) edited = true
      }

      if (edited) {
        // Git tells the user to pull, which merges the edits that were kept
        logger.info({ projectId }, 'project was edited during a git push')
        await postback({ code: 'outOfDate' })
        return
      }

      const docInfo = await this._getLatestVersion(projectId)
      const newVersion = docInfo?.latestVerId || 0
      const after = await ProjectContentIO.promises.snapshotProject(projectId)
      // git-bridge takes the reported version as equal to what was pushed. When
      // the project holds other edits too, the version before is reported, so
      // that the next fetch brings them.
      const latest = _changedDuringPush(before, after, pushed, written)
        ? Math.max(newVersion - 1, 0)
        : newVersion
      logger.info({ projectId, latest }, 'sending postback to git-bridge')
      await postback({ code: 'upToDate', latestVerId: latest })
    } catch (err) {
      logger.error({ err, projectId }, 'error processing git push')
      await _postbackError(postback, err.message)
      throw err
    } finally {
      await fsPromises
        .rm(tmpDir, { recursive: true, force: true })
        .catch(() => {})
    }
  },
}

export default GitBridgeSnapshotManager
