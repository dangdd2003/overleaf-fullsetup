import { beforeEach, describe, expect, it, vi } from 'vitest'
import { walkErrorTags } from '../../../app/src/DropboxClient.mjs'

const client = vi.hoisted(() => ({}))
vi.mock('../../../app/src/DropboxCredentialsManager.mjs', () => ({
  createClientForUser: () => client,
}))

const { createDropboxAdapter } = await import('../../../app/src/DropboxAdapter.mjs')

function apiError(error) {
  return Object.assign(new Error('dropbox'), walkErrorTags(error))
}
const errorOf = promise => promise.then(() => null, err => err)
const lookup = (kind, reason) =>
  apiError({ '.tag': kind, [kind]: { '.tag': reason } })
const conflict = () =>
  apiError({
    '.tag': 'to',
    to: { '.tag': 'conflict', conflict: { '.tag': 'folder' } },
  })

const folder = (path, id) => ({
  '.tag': 'folder',
  id,
  path_lower: path.toLowerCase(),
  path_display: path,
})
const file = (path, id, rev, hash) => ({
  ...folder(path, id),
  '.tag': 'file',
  rev,
  content_hash: hash,
})
const page = (entries, cursor = 'c2') => ({ entries, cursor, has_more: false })

describe('DropboxAdapter project folder', () => {
  // Folders by path; a listing returns what `files` holds for the path
  let folders
  let files
  const checkpoint = () => ({
    cursor: 'c1',
    entries: [
      ['/luận án', folder('/Luận án', 'id:root')],
      ['/luận án/main.tex', file('/Luận án/main.tex', 'id:main', 'r1', 'h1')],
    ],
  })
  const adapter = (state = checkpoint()) =>
    createDropboxAdapter('user', { folder: 'Luận án', checkpoint: state, identity: 'account' })

  beforeEach(() => {
    folders = new Map([['/Luận án', folder('/Luận án', 'id:root')]])
    files = new Map()
    Object.assign(client, {
      getMetadata: vi.fn(async path => {
        if (!folders.has(path)) throw lookup('path', 'not_found')
        return folders.get(path)
      }),
      listFolder: vi.fn(async path => {
        if (!folders.has(path)) throw lookup('path', 'not_found')
        return page([folders.get(path), ...(files.get(path) ?? [])], 'fresh')
      }),
      listFolderContinue: vi.fn(async () => page([])),
      createFolder: vi.fn(async path => {
        folders.set(path, folder(path, 'id:new'))
        return { metadata: folder(path, 'id:new') }
      }),
      moveFile: vi.fn(async (from, to) => {
        if (!folders.has(from)) throw lookup('from_lookup', 'not_found')
        if (folders.has(to)) throw conflict()
        folders.set(to, folder(to, folders.get(from).id))
        folders.delete(from)
      }),
    })
  })

  describe('when the folder is gone', () => {
    it('is missing only when Dropbox says so', async () => {
      const cloud = await adapter()
      expect(await cloud.folderMissing()).toBe(false)
      folders.set('/Luận án', file('/Luận án', 'id:f', 'r', 'h'))
      expect(await cloud.folderMissing()).toBe(true)
      folders.clear()
      expect(await cloud.folderMissing()).toBe(true)
      client.getMetadata.mockRejectedValue(new Error('network'))
      expect(await errorOf(cloud.folderMissing())).toMatchObject({ message: 'network' })
    })

    it.each(['not_found', 'not_folder'])('reports a first listing with %s', async reason => {
      client.listFolder.mockRejectedValue(lookup('path', reason))
      const cloud = await adapter({})
      expect(await errorOf(cloud.listRemote())).toMatchObject({ code: 'folder_missing' })
    })

    it('reports a cursor whose folder is gone', async () => {
      client.listFolderContinue.mockRejectedValue(lookup('path', 'not_found'))
      const cloud = await adapter()
      expect(await errorOf(cloud.listRemote())).toMatchObject({ code: 'folder_missing' })
    })

    it('reports a deletion of the folder itself, and keeps the last state', async () => {
      folders.clear()
      client.listFolderContinue.mockResolvedValue(
        page([{ '.tag': 'deleted', path_lower: '/luận án' }])
      )
      const cloud = await adapter()
      expect(await errorOf(cloud.listRemote())).toMatchObject({ code: 'folder_missing' })
      expect(cloud.checkpoint()).toEqual(checkpoint())
    })

    it('still lists a folder in which a file was deleted', async () => {
      client.listFolderContinue.mockResolvedValue(
        page([{ '.tag': 'deleted', path_lower: '/luận án/main.tex' }])
      )
      const cloud = await adapter()
      expect(await cloud.listRemote()).toEqual({ complete: true, entries: [] })
    })

    it('starts over in a folder that it creates again', async () => {
      folders.clear()
      const cloud = await adapter()
      expect(await cloud.ensureFolder()).toEqual({ id: 'id:new' })
      expect(client.createFolder).toHaveBeenCalledWith('/Luận án')
      expect(await cloud.listRemote()).toEqual({ complete: true, entries: [] })
      expect(client.listFolderContinue).not.toHaveBeenCalled()
    })
  })

  describe('moveFolder', () => {
    it('moves the folder and gives the new revisions of unchanged files', async () => {
      // Uploaded by the last sync, so not in its checkpoint
      client.listFolderContinue.mockResolvedValueOnce(
        page([
          file('/Luận án/new.tex', 'id:new', 'r2', 'h2'),
          file('/Luận án/edited.tex', 'id:edited', 'r3', 'h3'),
        ])
      )
      files.set('/Thesis', [
        file('/Thesis/main.tex', 'id:main', 'r11', 'h1'),
        file('/Thesis/new.tex', 'id:new', 'r12', 'h2'),
        file('/Thesis/edited.tex', 'id:edited', 'r13', 'other'),
        file('/Thesis/added.tex', 'id:added', 'r14', 'h4'),
      ])
      const cloud = await adapter()
      expect(await cloud.moveFolder('Thesis', { resume: false })).toEqual({
        status: 'moved',
        versions: [
          ['id:main', 'r1', 'r11'],
          ['id:new', 'r2', 'r12'],
        ],
      })
      expect(client.moveFile).toHaveBeenCalledWith('/Luận án', '/Thesis')

      const { entries } = await cloud.listRemote()
      expect(client.listFolderContinue).toHaveBeenLastCalledWith('fresh')
      expect(entries.map(([path]) => path)).toEqual([
        'main.tex',
        'new.tex',
        'edited.tex',
        'added.tex',
      ])
      expect(await cloud.containerAccessible()).toBe(true)
    })

    it('leaves a folder that has the new name alone', async () => {
      folders.set('/Thesis', folder('/Thesis', 'id:other'))
      const cloud = await adapter()
      expect(await cloud.moveFolder('Thesis', { resume: true })).toEqual({ status: 'taken' })
      expect(await cloud.folderMissing()).toBe(false)
      expect((await cloud.listRemote()).entries.map(([path]) => path)).toEqual(['main.tex'])
    })

    it.each([conflict, () => lookup('from_lookup', 'not_found')])(
      'recognises a move whose reply was lost',
      async error => {
        const move = client.moveFile.getMockImplementation()
        client.moveFile.mockImplementation(async (from, to) => {
          await move(from, to)
          throw error()
        })
        const cloud = await adapter()
        expect((await cloud.moveFolder('Thesis')).status).toBe('moved')
      }
    )

    it('adopts the folder that an interrupted run moved', async () => {
      files.set('/Thesis', [file('/Thesis/main.tex', 'id:main', 'r11', 'h1')])
      client.listFolder.mockRejectedValueOnce(new Error('network'))
      const first = await adapter()
      expect(await errorOf(first.moveFolder('Thesis'))).toMatchObject({ message: 'network' })

      const cloud = await adapter()
      expect(await cloud.moveFolder('Thesis', { resume: true })).toEqual({
        status: 'adopted',
        versions: [['id:main', 'r1', 'r11']],
      })
      expect(client.moveFile).toHaveBeenCalledTimes(1)
      expect((await cloud.listRemote()).entries.map(([path]) => path)).toEqual(['main.tex'])
    })

    it('does not adopt without an interrupted run, nor another folder', async () => {
      folders.clear()
      const cloud = await adapter()
      expect(await cloud.moveFolder('Thesis', { resume: true })).toEqual({ status: 'missing' })
      folders.set('/Thesis', folder('/Thesis', 'id:other'))
      expect(await cloud.moveFolder('Thesis', { resume: true })).toEqual({ status: 'missing' })
      folders.set('/Thesis', folder('/Thesis', 'id:root'))
      expect(await cloud.moveFolder('Thesis', { resume: false })).toEqual({ status: 'missing' })
      expect(client.moveFile).not.toHaveBeenCalled()
    })

    it('throws any other failure', async () => {
      client.moveFile.mockRejectedValue(apiError({ '.tag': 'too_many_files' }))
      const cloud = await adapter()
      expect(await errorOf(cloud.moveFolder('Thesis'))).toMatchObject({ tags: ['too_many_files'] })
    })
  })
})

describe('DropboxAdapter size and checkpoint', () => {
  beforeEach(() => {
    Object.assign(client, {
      getMetadata: vi.fn(async () => folder('/Thesis', 'id:root')),
      listFolder: vi.fn(async () =>
        page([
          folder('/Thesis', 'id:root'),
          { ...file('/Thesis/big.pdf', 'id:big', 'r9', 'h9'), size: 51 * 1024 * 1024, client_modified: '2026-01-01' },
        ])
      ),
      listFolderContinue: vi.fn(async () => page([])),
      downloadToFile: vi.fn(async () => {}),
    })
  })

  it('a file over the size limit is refused before it is downloaded', async () => {
    const adapter = await createDropboxAdapter('user', { folder: 'Thesis', identity: 'account' })
    await adapter.listRemote()
    const err = await errorOf(adapter.readRemote('id:big'))
    expect(err.code).toBe('too_large')
    expect(client.downloadToFile).not.toHaveBeenCalled()
  })

  it('the checkpoint keeps only the fields the adapter reads', async () => {
    const adapter = await createDropboxAdapter('user', { folder: 'Thesis', identity: 'account' })
    await adapter.listRemote()
    const [, stored] = adapter.checkpoint().entries.find(([key]) => key === '/thesis/big.pdf')
    expect(stored).not.toHaveProperty('client_modified')
    expect(stored.size).toBe(51 * 1024 * 1024)
    expect(stored.rev).toBe('r9')
  })
})
