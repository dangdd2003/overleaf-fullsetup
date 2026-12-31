// A project in memory that behaves like core: the same calls, the same errors,
// the same checks for names, versions and hashes.
import crypto from 'node:crypto'
import Path from 'node:path'
import { Readable } from 'node:stream'
import { vi } from 'vitest'
import Errors from '../../../../../app/src/Features/Errors/Errors.js'

export const PROJECT = 'a'.repeat(24)
export const USER = 'b'.repeat(24)

/** What the tests change: the tree, the role, and which features are on. */
export const core = {}

let lastId = 0
const newId = () => (++lastId).toString(16).padStart(24, '0')
const sha1 = text => crypto.createHash('sha1').update(text).digest('hex')
const bare = path => path.replace(/^\/+/, '')
const nameOf = path => Path.posix.basename(path)
const folderOf = path => (path.includes('/') ? Path.posix.dirname(path) : '')
const joined = (folder, name) => (folder ? `${folder}/${name}` : name)

export const at = path => core.entities.find(item => item.path === path)
export const byId = id => core.entities.find(item => item.id === String(id))
export const textAt = path => at(path)?.lines?.join('\n')
/** Every doc and file by path, with its text or hash. */
export const tree = () =>
  Object.fromEntries(
    core.entities
      .filter(({ kind }) => kind !== 'folder')
      .map(item => [item.path, item.lines?.join('\n') ?? item.hash])
      .sort(([a], [b]) => a.localeCompare(b))
  )

function add(kind, path, extra) {
  const folder = folderOf(path)
  if (folder && !at(folder)) add('folder', folder)
  const entity = { id: newId(), kind, path, ...extra }
  core.entities.push(entity)
  return entity
}
export const addDoc = (path, text, extra) =>
  add('doc', path, { lines: text.split('\n'), version: 1, ...extra })
export const addFile = (path, content, linkedFileData = null) => {
  const hash = sha1(content)
  core.blobs.set(hash, content)
  return add('file', path, { hash, linkedFileData })
}
export function type(path, text) {
  Object.assign(at(path), {
    lines: text.split('\n'),
    version: at(path).version + 1,
  })
}

export function reset() {
  Object.assign(core, {
    entities: [{ id: newId(), kind: 'folder', path: '' }],
    blobs: new Map(),
    rootDocId: null,
    canRead: true,
    canWrite: true,
    canRename: true,
    library: { [USER]: [] },
    hasLibrary: true,
    failing: {},
    trackChanges: false,
  })
}

function found(id) {
  const entity = byId(id)
  if (!entity) throw new Errors.NotFoundError('no entity')
  return entity
}
function assertFree(path) {
  if (at(path)) throw new Errors.DuplicateNameError('file already exists')
}
function assertName(name) {
  if (/^\.{0,2}$/.test(name) || /[/\\*]/.test(name) || name !== name.trim()) {
    throw new Errors.InvalidNameError('invalid element name')
  }
}
function remove(entity) {
  core.entities.splice(core.entities.indexOf(entity), 1)
}

/** The path as core uses it: in the folder that is there, or a new one. */
async function inFolder(projectId, path) {
  // For a path with no slash this is ".", which is no name of a folder
  const { lastFolder } = await editor.mkdirp(projectId, Path.dirname(path))
  const folder = found(lastFolder._id)
  if (folder.kind !== 'folder') throw new Error('folder_not_found')
  return joined(folder.path, nameOf(path))
}

export const editor = {
  mkdirp: vi.fn(async (projectId, path) => {
    let folder = at('')
    for (const name of path.split('/').filter(Boolean)) {
      assertName(name)
      const wanted = joined(folder.path, name)
      // Core also gives a doc or a file with that name, in any case
      folder =
        core.entities.findLast(
          item => item.path.toLowerCase() === wanted.toLowerCase()
        ) ?? add('folder', wanted)
    }
    return { newFolders: [], lastFolder: { _id: folder.id } }
  }),
  moveEntity: vi.fn(async (projectId, id, folderId, kind) => {
    if (core.failing.moveEntity) throw new Error('move failed')
    const entity = found(id)
    if (found(folderId).kind !== 'folder') found(null)
    const path = joined(found(folderId).path, nameOf(entity.path))
    assertFree(path)
    entity.path = path
  }),
  renameEntity: vi.fn(async (projectId, id, kind, name) => {
    if (core.failing.renameEntity) throw new Error('rename failed')
    assertName(name)
    const entity = found(id)
    const path = joined(folderOf(entity.path), name)
    assertFree(path)
    entity.path = path
  }),
  deleteEntity: vi.fn(async (projectId, id) => remove(found(id))),
  deleteEntityWithPath: vi.fn(
    async (projectId, path, source, userId, expected) => {
      const entity = at(bare(path))
      if (!entity) throw new Errors.NotFoundError('no entity')
      core.failing.beforeDelete?.()
      // Core only deletes a folder that is empty
      if (entity.kind === 'folder') {
        const full = core.entities.some(item =>
          item.path.startsWith(`${entity.path}/`)
        )
        if (full || expected?.hash !== 'folder') {
          throw new Errors.UploadConflictError()
        }
        return remove(entity)
      }
      const hash = entity.lines
        ? `doc:${sha1(entity.lines.join('\n'))}`
        : `file:${entity.hash}`
      if (expected && (expected.id !== entity.id || expected.hash !== hash)) {
        throw new Errors.UploadConflictError()
      }
      remove(entity)
    }
  ),
  upsertDocWithPath: vi.fn(
    async (projectId, path, lines, source, userId, expected) => {
      path = await inFolder(projectId, path)
      const existing = at(path)
      if (existing && source === 'ai-assist-create') {
        throw Object.assign(new Error('exists'), { code: 'AI_CREATE_EXISTS' })
      }
      if (existing && expected === 'new') throw new Errors.UploadConflictError()
      if (existing?.kind === 'folder') assertFree(path)
      if (existing?.kind === 'doc') {
        type(path, lines.join('\n'))
        return { doc: { _id: existing.id } }
      }
      // A file is replaced by a doc with an id of its own
      if (existing) remove(existing)
      return { doc: { _id: addDoc(path, lines.join('\n')).id } }
    }
  ),
  upsertFileWithPath: vi.fn(
    async (
      projectId,
      path,
      fsPath,
      linkedFileData,
      source,
      userId,
      expected
    ) => {
      path = await inFolder(projectId, path)
      if (at(path) && expected === 'new') {
        throw new Errors.UploadConflictError()
      }
      assertFree(path)
      const file = addFile(path, core.written.get(fsPath), linkedFileData)
      return { file: { _id: file.id } }
    }
  ),
}

export const docUpdater = {
  flushProjectToMongo: vi.fn(async () => {}),
  getDocument: vi.fn(async (projectId, id) => {
    const { lines, version, ranges = {} } = found(id)
    return { lines: [...lines], version, ranges, ops: [] }
  }),
  setDocument: vi.fn(
    async (
      projectId,
      id,
      userId,
      lines,
      source,
      trackChanges,
      expected,
      undoing
    ) => {
      const doc = found(id)
      core.failing.beforeSet?.(doc)
      if (expected !== undefined && expected !== doc.version) {
        return { versionConflict: true }
      }
      if (doc.lines.join('\n') !== lines.join('\n')) doc.version++
      doc.lines = lines
      if (trackChanges && !undoing) {
        doc.ranges = { changes: [{ metadata: { user_id: userId } }] }
      }
      return {}
    }
  ),
}

const ofKind = kind => core.entities.filter(item => item.kind === kind)
const entityHandler = {
  getAllDocs: async () =>
    Object.fromEntries(
      ofKind('doc').map(({ id, path, lines }) => [
        `/${path}`,
        { _id: id, name: nameOf(path), lines: [...lines] },
      ])
    ),
  getAllFiles: async () =>
    Object.fromEntries(
      ofKind('file').map(({ id, path }) => [`/${path}`, { _id: id }])
    ),
  getAllEntities: async () => ({
    docs: ofKind('doc').map(({ id, path }) => ({
      path: `/${path}`,
      doc: { _id: id, name: nameOf(path) },
    })),
    files: ofKind('file').map(({ id, path, hash, linkedFileData }) => ({
      path: `/${path}`,
      file: { _id: id, name: nameOf(path), hash, linkedFileData },
    })),
    folders: ofKind('folder').map(({ id, path }) => ({
      path: `/${path}`,
      folder: { _id: id },
    })),
  }),
  getDocPathByProjectIdAndDocId: async (projectId, id) => `/${found(id).path}`,
}

const features = '../../../../../app/src/Features'

export function mockCore() {
  const mock = (path, promises) =>
    vi.doMock(`${features}/${path}.mjs`, () => ({ default: { promises } }))
  mock('Authorization/AuthorizationManager', {
    canUserReadProject: async () => core.canRead,
    canUserWriteProjectContent: async () => core.canWrite,
    canUserReviewProjectContent: async () => true,
    isRestrictedUserForProject: async () => false,
  })
  mock('DocumentUpdater/DocumentUpdaterHandler', docUpdater)
  mock('Project/ProjectEntityHandler', entityHandler)
  mock('Project/ProjectGetter', {
    getProject: async () => ({
      rootDoc_id: core.rootDocId,
      track_changes: core.trackChanges,
      compiler: 'pdflatex',
    }),
  })
  mock('Docstore/DocstoreManager', {
    getDoc: async (projectId, id) => ({ lines: found(id).lines }),
    getAllDocVersions: async () =>
      ofKind('doc').map(({ id, version }) => ({
        _id: id,
        rev: version,
        version,
      })),
  })
  mock('History/HistoryManager', {
    requestBlobWithProjectId: async (projectId, hash) => ({
      stream: Readable.from([Buffer.from(core.blobs.get(hash))]),
      contentLength: 1,
    }),
  })
  mock('Metadata/MetaHandler', { getAllMetaForProject: async () => ({}) })
  vi.doMock(`${features}/Editor/EditorController.mjs`, () => ({
    default: { promises: editor },
  }))
  vi.doMock(`${features}/Editor/EditorRealTimeController.mjs`, () => ({
    default: { emitToRoom: () => {} },
  }))
  vi.doMock('../../../../../app/src/infrastructure/FileWriter.mjs', () => ({
    default: {
      promises: {
        writeStreamToDisk: async (identifier, stream) => {
          const chunks = []
          for await (const chunk of stream) chunks.push(chunk)
          const fsPath = `/nonexistent/${crypto.randomUUID()}`
          core.written ??= new Map()
          core.written.set(fsPath, Buffer.concat(chunks).toString())
          return fsPath
        },
      },
    },
  }))
  vi.doMock(
    '../../../../cross-references/app/src/CrossReferencesAccess.mjs',
    () => ({ hasAccess: async userId => userId === USER && core.canRename })
  )
  vi.doMock('../../../../references/app/src/ReferencesAccess.mjs', () => ({
    getAccess: async () => ({ library: core.hasLibrary }),
  }))
  vi.doMock('../../../../references/app/src/LibraryManager.mjs', () => ({
    searchLibrary: async (userId, query, { limit }) =>
      core.library[userId]
        .filter(({ fields }) =>
          fields.some(({ value }) => value.includes(query))
        )
        .slice(0, limit)
        .map(({ id }) => ({ id })),
    getEntry: async (userId, id) =>
      core.library[userId].find(entry => entry.id === id),
    fieldsToRecord: fields =>
      Object.fromEntries(fields.map(({ name, value }) => [name, value])),
  }))
}
