import { beforeEach, describe, expect, it, vi } from 'vitest'
import Errors from '../../../../../app/src/Features/Errors/Errors.js'
import { Readable } from 'node:stream'

const mocks = vi.hoisted(() => ({
  flush: vi.fn(), entities: vi.fn(), docs: vi.fn(), doc: vi.fn(), blob: vi.fn(),
  upsertDoc: vi.fn(), upsertFile: vi.fn(), deleteEntity: vi.fn(),
  mkdirp: vi.fn(), move: vi.fn(), rename: vi.fn(),
}))
vi.mock('../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs', () => ({ default: { promises: { flushProjectToMongo: mocks.flush } } }))
vi.mock('../../../../../app/src/Features/Project/ProjectEntityHandler.mjs', () => ({ default: { promises: { getAllEntities: mocks.entities } } }))
vi.mock('../../../../../app/src/Features/Docstore/DocstoreManager.mjs', () => ({ default: { promises: { getAllDocs: mocks.docs, getDoc: mocks.doc } } }))
vi.mock('../../../../../app/src/Features/History/HistoryManager.mjs', () => ({ default: { promises: { requestBlobWithProjectId: mocks.blob } } }))
vi.mock('../../../../../app/src/Features/Editor/EditorController.mjs', () => ({ default: { promises: {
  upsertDocWithPath: mocks.upsertDoc, upsertFileWithPath: mocks.upsertFile,
  deleteEntityWithPath: mocks.deleteEntity, mkdirp: mocks.mkdirp,
  moveEntity: mocks.move, renameEntity: mocks.rename,
} } }))
import { createProjectAdapter } from '../../../app/src/ProjectAdapter.mjs'

describe('project adapter', () => {
  let tree, docs, adapter
  beforeEach(() => {
    vi.resetAllMocks()
    tree = { docs: [{ path: '/main.tex', doc: { _id: 'd1' } }], files: [{ path: '/image.png', file: { _id: 'f1', hash: 'abc' } }], folders: [{ path: '/', folder: { _id: 'root' } }, { path: '/empty', folder: { _id: 'dir' } }] }
    docs = [{ _id: 'd1', rev: 0, lines: ['hello', 'world'] }]
    mocks.entities.mockImplementation(async () => tree)
    mocks.docs.mockImplementation(async () => docs)
    mocks.doc.mockImplementation(async (_, id) => {
      const doc = docs.find(doc => doc._id === id)
      if (!doc) throw new Errors.NotFoundError()
      return doc
    })
    adapter = createProjectAdapter('project', 'user', 'sync')
  })
  it('lists relative paths and reads docs from the listing and binary blobs from history', async () => {
    expect(await adapter.listLocal()).toEqual(new Map([
      ['main.tex', { id: 'd1', version: '0', kind: 'doc' }],
      ['image.png', { id: 'f1', version: 'abc', kind: 'file' }],
      ['empty', { id: 'dir', version: 'folder', kind: 'folder' }],
    ]))
    expect(await adapter.readLocal('d1')).toEqual(Buffer.from('hello\nworld'))
    expect(mocks.doc).not.toHaveBeenCalled()
    mocks.blob.mockResolvedValue({ stream: Readable.from([Buffer.from('binary')]) })
    expect(await adapter.readLocal('f1')).toEqual(Buffer.from('binary'))
    expect(mocks.blob).toHaveBeenCalledWith('project', 'abc', 'GET')
  })
  it('an invalid name is listed as skipped and does not block the other entries', async () => {
    tree.files.push({ path: '/a/../bad.png', file: { _id: 'f2', hash: 'x' } })
    const listed = await adapter.listLocal()
    expect(listed.get('a/../bad.png')).toEqual({ id: 'f2', version: 'invalid_name', kind: 'file' })
    expect(listed.get('main.tex')).toEqual({ id: 'd1', version: '0', kind: 'doc' })
    expect(listed.get('image.png')).toEqual({ id: 'f1', version: 'abc', kind: 'file' })
  })

  it('fails closed for unavailable revisions or hashes', async () => {
    docs[0].rev = undefined
    expect(await adapter.listLocal().then(() => null, err => err.code)).to.equal('local_changed')
    docs[0].rev = 0
    delete tree.files[0].file.hash
    expect(await adapter.statLocal('image.png').then(() => null, err => err.code)).to.equal('local_changed')
  })
  it('rechecks flushed revisions before writes and deletes', async () => {
    docs[0].rev = 2
    expect(await adapter.writeLocal('main.tex', Buffer.from('new'), { localId: 'd1', expectedVersion: '1' }).then(() => null, err => err.code)).to.equal('local_changed')
    expect(await adapter.deleteLocal('d1', 'main.tex', { expectedVersion: '1' }).then(() => null, err => err.code)).to.equal('local_changed')
    expect(await adapter.deleteLocal('d1', 'main.tex').then(() => null, err => err.code)).to.equal('local_changed')
    expect(mocks.upsertDoc).not.toHaveBeenCalled()
    expect(mocks.deleteEntity).not.toHaveBeenCalled()
    expect(mocks.flush).toHaveBeenCalledTimes(3)
  })
  it('creates only at an unoccupied path and uses absolute editor paths', async () => {
    mocks.upsertDoc.mockImplementation(async () => {
      tree.docs.push({ path: '/new.tex', doc: { _id: 'd2' } })
      docs.push({ _id: 'd2', rev: 5, lines: ['later edit'] })
      return { doc: { _id: 'd2', rev: 4 } }
    })
    expect(await adapter.writeLocal('new.tex', Buffer.from('new'), { expectedVersion: null })).toEqual({ id: 'd2', version: '4' })
    expect(mocks.upsertDoc).toHaveBeenCalledWith('project', '/new.tex', ['new'], 'sync', 'user', 'new')
    expect(await adapter.writeLocal('main.tex', Buffer.from('bad'), { expectedVersion: null }).then(() => null, err => err.code)).to.equal('local_changed')
  })
  it('loads only the doc that is read, replaced or deleted', async () => {
    tree.docs.push({ path: '/other.tex', doc: { _id: 'd2' } })
    docs.push({ _id: 'd2', rev: 1, lines: ['other'] })
    mocks.upsertDoc.mockResolvedValue({ doc: { _id: 'd1', rev: 1 } })
    await adapter.listLocal()
    await adapter.readLocal('d1')
    await adapter.writeLocal('main.tex', Buffer.from('new'), { localId: 'd1', expectedVersion: '0' })
    await adapter.deleteLocal('d1', 'main.tex', { expectedVersion: '0' })
    expect(mocks.doc.mock.calls).toEqual(Array(2).fill(['project', 'd1']))
    mocks.blob.mockResolvedValue({ stream: Readable.from([]) })
    await adapter.readLocal('f1')
    await adapter.deleteLocal('dir', 'empty', { expectedVersion: 'folder' })
    expect(mocks.doc).toHaveBeenCalledTimes(2)
    expect(mocks.docs).toHaveBeenCalledTimes(1)
  })
  it('reports a target doc missing from the docstore as a local change', async () => {
    docs.length = 0
    const code = promise => promise.then(() => null, err => err.code)
    expect(await code(adapter.readLocal('d1'))).toBe('local_changed')
    expect(await code(adapter.writeLocal('main.tex', Buffer.from('new'), { localId: 'd1', expectedVersion: '0' }))).toBe('local_changed')
    expect(await code(adapter.deleteLocal('d1', 'main.tex', { expectedVersion: '0' }))).toBe('local_changed')
    expect(mocks.upsertDoc).not.toHaveBeenCalled()
    expect(mocks.deleteEntity).not.toHaveBeenCalled()
  })
  it('does not delete a nonempty folder', async () => {
    tree.docs.push({ path: '/empty/nested.tex', doc: { _id: 'd2' } })
    docs.push({ _id: 'd2', rev: 1, lines: [] })
    expect(await adapter.deleteLocal('dir', 'empty', { expectedVersion: 'folder' }).then(() => null, err => err.code)).to.equal('local_changed')
    expect(mocks.deleteEntity).not.toHaveBeenCalled()
    await adapter.deleteLocal('d1', 'main.tex', { expectedVersion: '0' })
    expect(mocks.deleteEntity).toHaveBeenCalledWith('project', '/main.tex', 'sync', 'user', { id: 'd1', hash: 'doc:7db827c10afc1719863502cf95397731b23b8bae' })
  })
  it('reports a lost conditional update as a retryable local change', async () => {
    mocks.upsertDoc.mockRejectedValueOnce(new Errors.UploadConflictError())
    const error = await adapter.writeLocal('main.tex', Buffer.from('remote'), { localId: 'd1', expectedVersion: '0' }).catch(err => err)
    expect(error.code).toBe('local_changed')
    expect(mocks.upsertDoc.mock.calls[0].at(-1)).toEqual({ id: 'd1', hash: 'doc:7db827c10afc1719863502cf95397731b23b8bae' })
  })
  it('passes the binary identity and hash through the editor write', async () => {
    mocks.upsertFile.mockResolvedValue({ file: { _id: 'f2', hash: 'new' } })
    expect(await adapter.writeLocal('image.png', Buffer.from('new'), { localId: 'f1', expectedVersion: 'abc' })).toEqual({ id: 'f2', version: 'new' })
    expect(mocks.upsertFile.mock.calls[0].at(-1)).toEqual({ id: 'f1', hash: 'file:abc' })
  })
  it('stores a new file as an upload would, whatever its extension', async () => {
    mocks.upsertFile.mockResolvedValue({ file: { _id: 'f2', hash: 'h' } })
    mocks.upsertDoc.mockResolvedValue({ doc: { _id: 'd2', rev: 1 } })
    await adapter.writeLocal('data.xlsx', Buffer.from([0x50, 0x4b, 0xff, 0]), { expectedVersion: null })
    await adapter.writeLocal('broken.tex', Buffer.from([0x41, 0, 0xff]), { expectedVersion: null })
    expect(mocks.upsertFile.mock.calls.map(call => call[1])).toEqual(['/data.xlsx', '/broken.tex'])
    expect(mocks.upsertDoc).not.toHaveBeenCalled()
    await adapter.writeLocal('latin1.tex', Buffer.from([0x63, 0xe9]), { expectedVersion: null })
    expect(mocks.upsertDoc.mock.calls[0].slice(1, 3)).toEqual(['/latin1.tex', ['c\u00e9']])
  })
  it('moves and renames through the editor', async () => {
    mocks.mkdirp.mockResolvedValue({ lastFolder: { _id: 'destination' } })
    expect(await adapter.moveLocal('d1', 'dest/new.tex')).toEqual({ id: 'd1', version: '0' })
    expect(mocks.mkdirp).toHaveBeenCalledWith('project', '/dest', 'user')
    expect(mocks.move).toHaveBeenCalledWith('project', 'd1', 'destination', 'doc', 'user', 'sync')
    expect(mocks.rename).toHaveBeenCalledWith('project', 'd1', 'doc', 'new.tex', 'user', 'sync')
  })
})
