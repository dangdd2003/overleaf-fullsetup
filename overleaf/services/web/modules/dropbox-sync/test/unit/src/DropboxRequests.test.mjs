import { beforeEach, describe, expect, it, vi } from 'vitest'

const client = vi.hoisted(() => ({}))
vi.mock('../../../app/src/DropboxCredentialsManager.mjs', () => ({
  createClientForUser: () => client,
}))

const { createDropboxAdapter } = await import('../../../app/src/DropboxAdapter.mjs')

const folder = (path, id) => ({ '.tag': 'folder', id, path_lower: path.toLowerCase(), path_display: path })
const file = (path, id, rev, hash) => ({ ...folder(path, id), '.tag': 'file', rev, content_hash: hash })
const page = (entries, cursor = 'c2') => ({ entries, cursor, has_more: false })
const checkpoint = () => ({
  cursor: 'c1',
  entries: [
    ['/thesis', folder('/Thesis', 'id:root')],
    ['/thesis/main.tex', file('/Thesis/main.tex', 'id:main', 'r1', 'h1')],
  ],
})

describe('Dropbox requests per case', () => {
  let counts
  beforeEach(() => {
    for (const name of Object.keys(client)) delete client[name]
    Object.assign(client, {
      getMetadata: vi.fn(async () => folder('/Thesis', 'id:root')),
      listFolder: vi.fn(async () => page([folder('/Thesis', 'id:root')])),
      listFolderContinue: vi.fn(async () => page([])),
      createFolder: vi.fn(),
      moveFile: vi.fn(),
      uploadFile: vi.fn(async () => ({ id: 'id:new', rev: 'r9' })),
      deleteFile: vi.fn(),
    })
    counts = () => Object.values(client).reduce((sum, fn) => sum + fn.mock.calls.length, 0)
  })

  it('costs one request for an idle folder', async () => {
    const cloud = await createDropboxAdapter('user', { folder: 'Thesis', checkpoint: checkpoint(), identity: 'acc' })
    await cloud.listRemote()
    expect(counts()).toBe(1)
    expect(client.listFolderContinue).toHaveBeenCalledWith('c1')
  })

  it('costs one request to find the folder, and none to create a missing parent', async () => {
    const cloud = await createDropboxAdapter('user', { folder: 'Thesis', identity: 'acc' })
    expect(await cloud.ensureFolder()).toEqual({ id: 'id:root' })
    expect(counts()).toBe(1)

    client.getMetadata.mockClear()
    await cloud.writeRemote('deep/new/a.tex', Buffer.from('x'), { expectedVersion: null })
    expect(client.getMetadata).not.toHaveBeenCalled()
    expect(client.createFolder).not.toHaveBeenCalled()
    expect(client.uploadFile).toHaveBeenCalledTimes(1)
  })

  it('refuses an upload under a known file, without a request', async () => {
    const cloud = await createDropboxAdapter('user', { folder: 'Thesis', checkpoint: checkpoint(), identity: 'acc' })
    await cloud.listRemote()
    const err = await cloud.writeRemote('main.tex/a.tex', Buffer.from('x'), { expectedVersion: null }).catch(e => e)
    expect(err.code).toBe('remote_changed')
    expect(client.uploadFile).not.toHaveBeenCalled()
  })

  it('answers probes from the listing, with no request', async () => {
    const cloud = await createDropboxAdapter('user', { folder: 'Thesis', checkpoint: checkpoint(), identity: 'acc' })
    await cloud.listRemote()
    const before = counts()
    expect(await cloud.probeRemote('id:main')).toEqual({ state: 'present' })
    expect(await cloud.probeRemote('id:gone')).toEqual({ state: 'gone', reason: 'not_found' })
    expect(counts()).toBe(before)
    expect(cloud.listingProvesDeletion).toBe(true)
  })

  it('recognises a folder moved in the cloud by its id, and does not download it again', async () => {
    client.getMetadata.mockImplementation(async path => {
      if (path === '/Renamed') return folder('/Renamed', 'id:root')
      throw Object.assign(new Error('nf'), { tags: ['path', 'not_found'] })
    })
    client.listFolder.mockResolvedValue(page([folder('/Renamed', 'id:root'), file('/Renamed/main.tex', 'id:main', 'r2', 'h1')]))
    const cloud = await createDropboxAdapter('user', { folder: 'Thesis', folderId: 'id:root', checkpoint: checkpoint(), identity: 'acc' })
    const result = await cloud.moveFolder('Renamed', { resume: true })
    expect(result).toEqual({ status: 'moved', versions: [['id:main', 'r1', 'r2']] })
    expect(client.moveFile).not.toHaveBeenCalled()
    expect(client.uploadFile).not.toHaveBeenCalled()
  })

  it('declares parallel uploads', async () => {
    const cloud = await createDropboxAdapter('user', { folder: 'Thesis', identity: 'acc' })
    expect(cloud.concurrency).toBe(4)
  })
})
