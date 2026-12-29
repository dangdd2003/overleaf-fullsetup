import { Readable } from 'node:stream'
import { vi } from 'vitest'

export const PROJECT_ID = 'a'.repeat(24)

export const project = {}

export const addDoc = (path, text, extra = {}) => {
  const docId = String(project.docs.length + 1).padStart(24, '0')
  const doc = {
    docId,
    path,
    lines: text.split('\n'),
    rev: 1,
    version: 1,
    ...extra,
  }
  project.docs.push(doc)
  return doc
}

export const addFile = (path, text) => {
  project.files.push({ path, hash: `hash-${path}`, text })
}

const find = docId => project.docs.find(doc => doc.docId === String(docId))

export const spies = {
  flush: vi.fn(async () => {}),
  getDocument: vi.fn(async (projectId, docId) => {
    const { lines, version } = find(docId)
    return { lines, version }
  }),
  setDocument: vi.fn(async (projectId, docId, userId, lines) => {
    find(docId).lines = lines
    find(docId).version++
    return { rev: 2 }
  }),
  getDoc: vi.fn(async (projectId, docId) => ({ ...find(docId) })),
  getAllDocVersions: vi.fn(async () =>
    project.docs.map(({ docId, rev, version }) => ({
      _id: docId,
      rev,
      version,
    }))
  ),
  getAllDocs: vi.fn(async () =>
    Object.fromEntries(
      project.docs.map(doc => [
        doc.path,
        { _id: doc.docId, lines: doc.lines, rev: doc.rev },
      ])
    )
  ),
  getAllEntities: vi.fn(async () => ({
    docs: project.docs.map(({ docId, path }) => ({
      path,
      doc: { _id: docId },
    })),
    files: project.files.map(({ path, hash }) => ({ path, file: { hash } })),
  })),
  emitToRoom: vi.fn(),
  getMeta: vi.fn(async () =>
    Object.fromEntries(
      project.docs.map(({ docId, path }) => [docId, { labels: [path] }])
    )
  ),
  blob: vi.fn(async (projectId, hash) => {
    const file = project.files.find(item => item.hash === hash)
    if (file.text === 'broken') throw new Error('no blob')
    return {
      stream: Readable.from([Buffer.from(file.text)]),
      contentLength: Buffer.byteLength(file.text),
    }
  }),
}

export function reset() {
  Object.assign(project, {
    docs: [],
    files: [],
    trackChanges: false,
    privilege: 'owner',
  })
  for (const spy of Object.values(spies)) spy.mockClear()
}

const features = '../../../../../app/src/Features'

export function mockProject() {
  vi.doMock('@overleaf/logger', () => ({
    default: { warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
  }))
  vi.doMock(`${features}/DocumentUpdater/DocumentUpdaterHandler.mjs`, () => ({
    default: {
      promises: {
        flushProjectToMongo: spies.flush,
        getDocument: spies.getDocument,
        setDocument: spies.setDocument,
      },
    },
  }))
  vi.doMock(`${features}/Docstore/DocstoreManager.mjs`, () => ({
    default: {
      promises: {
        getDoc: spies.getDoc,
        getAllDocVersions: spies.getAllDocVersions,
      },
    },
  }))
  vi.doMock(`${features}/Project/ProjectEntityHandler.mjs`, () => ({
    default: {
      promises: {
        getAllDocs: spies.getAllDocs,
        getAllEntities: spies.getAllEntities,
      },
    },
  }))
  vi.doMock(`${features}/Editor/EditorRealTimeController.mjs`, () => ({
    default: { emitToRoom: spies.emitToRoom },
  }))
  vi.doMock(`${features}/Metadata/MetaHandler.mjs`, () => ({
    default: { promises: { getAllMetaForProject: spies.getMeta } },
  }))
  vi.doMock(`${features}/History/HistoryManager.mjs`, () => ({
    default: { promises: { requestBlobWithProjectId: spies.blob } },
  }))
}
