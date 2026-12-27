import { createHash } from 'node:crypto'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import ProjectEntityHandler from '../../../../app/src/Features/Project/ProjectEntityHandler.mjs'
import DocstoreManager from '../../../../app/src/Features/Docstore/DocstoreManager.mjs'
import DocumentUpdaterHandler from '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs'
import FileTypeManager from '../../../../app/src/Features/Uploads/FileTypeManager.mjs'
import HistoryManager from '../../../../app/src/Features/History/HistoryManager.mjs'
import SafePath from '../../../../app/src/Features/Project/SafePath.mjs'

function fail(code) {
  const error = new Error(code)
  error.code = code
  throw error
}

function precondition(entry) {
  if (!entry) return 'new'
  const hash =
    entry.kind === 'doc'
      ? 'doc:' +
        createHash('sha1').update(entry.doc.lines.join('\n')).digest('hex')
      : entry.kind === 'file'
        ? `file:${entry.version}`
        : 'folder'
  return { id: entry.id, hash }
}

function handleConflict(err) {
  if (
    err instanceof Errors.UploadConflictError ||
    err instanceof Errors.NotFoundError
  ) {
    fail('local_changed')
  }
  throw err
}

function validPath(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.startsWith('/') ||
    !SafePath.isCleanPath(value)
  )
    fail('invalid_name')
  return value
}

export function createProjectAdapter(projectId, userId, source, signal) {
  const checkAbort = () => signal?.throwIfAborted()

  // With isTarget only the matching doc is loaded; other docs have no version.
  async function snapshot(isTarget) {
    checkAbort()
    await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)
    checkAbort()
    const entities =
      await ProjectEntityHandler.promises.getAllEntities(projectId)
    const docs = isTarget
      ? []
      : await DocstoreManager.promises.getAllDocs(projectId)
    if (
      !entities ||
      !Array.isArray(entities.docs) ||
      !Array.isArray(entities.files) ||
      !Array.isArray(entities.folders) ||
      !Array.isArray(docs)
    )
      fail('local_changed')
    const contents = new Map(docs.map(doc => [String(doc._id), doc]))
    const entries = new Map()
    for (const [kind, rows] of [
      ['doc', entities.docs],
      ['file', entities.files],
      ['folder', entities.folders],
    ]) {
      for (const row of rows) {
        if (kind === 'folder' && row.path === '/') continue
        if (typeof row.path !== 'string' || !row.path.startsWith('/'))
          fail('local_changed')
        const key = row.path.slice(1)
        const entity = row[kind]
        if (!entity?._id || entries.has(key)) fail('local_changed')
        const id = String(entity._id)
        // A name the sync cannot use is listed without content. The sync reports it as skipped
        // and touches nothing at that path, so it does not block the other entries.
        if (!SafePath.isCleanPath(key)) {
          entries.set(key, { id, version: 'invalid_name', kind, entity, doc: null })
          continue
        }
        if (isTarget && kind === 'doc' && !isTarget(key, id)) {
          entries.set(key, { id, kind, entity })
          continue
        }
        const doc =
          kind !== 'doc'
            ? null
            : isTarget
              ? await DocstoreManager.promises
                  .getDoc(projectId, id)
                  .catch(handleConflict)
              : contents.get(id)
        const version =
          kind === 'doc' ? doc?.rev : kind === 'file' ? entity.hash : 'folder'
        if (
          version == null ||
          version === '' ||
          (kind === 'doc' && !Array.isArray(doc?.lines))
        )
          fail('local_changed')
        entries.set(key, {
          id,
          version: String(version),
          kind,
          entity,
          doc,
        })
      }
    }
    return entries
  }

  const publicEntry = ({ id, version, kind }) => ({ id, version, kind })
  const byId = (entries, id) =>
    [...entries].find(([, entry]) => entry.id === String(id))
  const verify = (entry, id, expectedVersion) => {
    if (
      !entry ||
      id == null ||
      expectedVersion == null ||
      entry.id !== String(id) ||
      entry.version !== String(expectedVersion)
    )
      fail('local_changed')
  }

  // The entries of the last listLocal, by entity id. readLocal serves from them.
  let listed = new Map()
  async function listLocal() {
    const entries = await snapshot()
    listed = new Map([...entries.values()].map(entry => [entry.id, entry]))
    return new Map(
      [...entries].map(([key, entry]) => [key, publicEntry(entry)])
    )
  }
  async function statLocal(relPath) {
    const entry = (await snapshot()).get(validPath(relPath))
    return entry ? publicEntry(entry) : null
  }
  // Serves the content of the last listing, which is the version the sync
  // records. Binary files are read from history at that version.
  async function readLocal(id) {
    const entry = listed.get(String(id))
    if (!entry || entry.kind === 'folder') fail('local_changed')
    if (entry.kind === 'doc') return Buffer.from(entry.doc.lines.join('\n'))
    const { stream } = await HistoryManager.promises.requestBlobWithProjectId(
      projectId,
      entry.version,
      'GET'
    )
    const chunks = []
    for await (const chunk of stream) {
      checkAbort()
      chunks.push(Buffer.from(chunk))
    }
    return Buffer.concat(chunks)
  }
  async function writeLocal(
    relPath,
    content,
    { localId, expectedVersion } = {}
  ) {
    validPath(relPath)
    const entries = await snapshot(key => key === relPath)
    const current = entries.get(relPath)
    if (current) verify(current, localId, expectedVersion)
    else if (localId != null || expectedVersion != null) fail('local_changed')
    if (current?.kind === 'folder') fail('local_changed')
    checkAbort()
    let written
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'file-sync-'))
    try {
      const temp = path.join(dir, 'content')
      await fs.writeFile(temp, content)
      // An existing entity keeps its type. A new one gets the type that an
      // upload of the same file would have.
      const { binary, encoding = 'utf-8' } = current
        ? { binary: current.kind === 'file' }
        : await FileTypeManager.promises.getType(relPath, temp, null)
      checkAbort()
      if (binary) {
        const { file } = await EditorController.promises
          .upsertFileWithPath(
            projectId,
            `/${relPath}`,
            temp,
            null,
            source,
            userId,
            precondition(current)
          )
          .catch(handleConflict)
        written = { id: file._id, version: file.hash }
      } else {
        const lines = Buffer.from(content)
          .toString(encoding)
          .replace(/\r\n/g, '\n')
          .replace(/\r/g, '\n')
          .split('\n')
        const { doc } = await EditorController.promises
          .upsertDocWithPath(
            projectId,
            `/${relPath}`,
            lines,
            source,
            userId,
            precondition(current)
          )
          .catch(handleConflict)
        written = { id: doc._id, version: doc.rev }
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
    // A fresh read could include an edit made immediately after the write.
    // Only acknowledge the revision returned by the locked operation.
    if (!written.id || written.version == null) fail('local_changed')
    return { id: String(written.id), version: String(written.version) }
  }
  async function deleteLocal(id, relPath, { expectedVersion } = {}) {
    validPath(relPath)
    const entries = await snapshot(key => key === relPath)
    const entry = entries.get(relPath)
    verify(entry, id, expectedVersion)
    if (
      entry.kind === 'folder' &&
      [...entries.keys()].some(key => key.startsWith(`${relPath}/`))
    )
      fail('local_changed')
    checkAbort()
    try {
      await EditorController.promises.deleteEntityWithPath(
        projectId,
        `/${relPath}`,
        source,
        userId,
        precondition(entry)
      )
    } catch (err) {
      handleConflict(err)
    }
  }
  async function moveLocal(id, newPath) {
    validPath(newPath)
    const entries = await snapshot()
    const found = byId(entries, id)
    if (!found || entries.has(newPath)) fail('local_changed')
    const [oldPath, entry] = found
    const oldDir = path.posix.dirname(oldPath)
    const newDir = path.posix.dirname(newPath)
    if (entry.kind === 'folder' && newPath.startsWith(`${oldPath}/`))
      fail('local_changed')
    if (oldDir !== newDir) {
      let folderId
      if (newDir === '.') {
        const entities =
          await ProjectEntityHandler.promises.getAllEntities(projectId)
        folderId = entities.folders.find(folder => folder.path === '/')?.folder
          ?._id
      } else {
        const result = await EditorController.promises.mkdirp(
          projectId,
          `/${newDir}`,
          userId
        )
        folderId = (result?.lastFolder || result?.folder || result)?._id
      }
      if (!folderId) fail('local_changed')
      checkAbort()
      await EditorController.promises.moveEntity(
        projectId,
        id,
        folderId,
        entry.kind,
        userId,
        source
      )
    }
    if (path.posix.basename(oldPath) !== path.posix.basename(newPath)) {
      checkAbort()
      await EditorController.promises.renameEntity(
        projectId,
        id,
        entry.kind,
        path.posix.basename(newPath),
        userId,
        source
      )
    }
    return { id: entry.id, version: entry.version }
  }
  return { listLocal, statLocal, readLocal, writeLocal, deleteLocal, moveLocal }
}
