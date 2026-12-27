import { beforeEach, describe, expect, it, vi } from 'vitest'

const client = vi.hoisted(() => ({}))
const models = vi.hoisted(() => ({ doc: null }))
vi.mock('../../../app/src/DropboxCredentialsManager.mjs', () => ({
  createClientForUser: () => client,
}))
vi.mock('../../../app/src/models/DropboxSyncModels.mjs', () => ({
  DropboxSyncUserCredentials: { findOne: () => ({ lean: async () => models.doc }) },
}))

const { openDropboxAccount } = await import('../../../app/src/DropboxAccount.mjs')
const { DropboxCursorResetError } = await import('../../../app/src/DropboxClient.mjs')

const folder = (path, id) => ({ '.tag': 'folder', id, name: path.split('/').pop(), path_lower: path.toLowerCase(), path_display: path })
const file = (path, id, rev) => ({ '.tag': 'file', id, rev, path_lower: path.toLowerCase(), path_display: path })
const gone = path => ({ '.tag': 'deleted', path_lower: path.toLowerCase(), path_display: path })
const page = (entries, cursor = 'c2', has_more = false) => ({ entries, cursor, has_more })
const links = [
  { projectId: 'p1', folder: 'Thesis', folderId: 'id:thesis' },
  { projectId: 'p2', folder: 'Slides', folderId: 'id:slides' },
]

describe('Dropbox account check', () => {
  let account
  beforeEach(async () => {
    models.doc = null
    Object.assign(client, {
      getLatestCursor: vi.fn(async () => ({ cursor: 'latest' })),
      listFolderContinue: vi.fn(async () => page([])),
      listFolder: vi.fn(async () => page([])),
    })
    account = await openDropboxAccount('user', { identity: 'acc' })
  })

  it('takes a cursor on the first check, without changes', async () => {
    const result = await account.checkAccount({ cursor: null, links })
    expect(result).toEqual({ cursor: 'latest', changes: new Map(), moved: [], newFolders: [] })
    expect(client.getLatestCursor).toHaveBeenCalledWith('')
    expect(client.listFolderContinue).not.toHaveBeenCalled()
  })

  it('costs one request when an idle account is checked', async () => {
    const result = await account.checkAccount({ cursor: 'c1', links })
    expect(result.cursor).toBe('c2')
    expect(result.changes.size).toBe(0)
    expect(client.listFolderContinue).toHaveBeenCalledTimes(1)
    expect(client.listFolderContinue).toHaveBeenCalledWith('c1')
  })

  it('maps files to projects by top-level folder, with ids, revisions and deletions by path', async () => {
    client.listFolderContinue.mockResolvedValueOnce(
      page([
        file('/Thesis/main.tex', 'id:main', 'r2'),
        gone('/Thesis/old.tex'),
        file('/Slides/a.tex', 'id:a', 'r9'),
        file('/Other/x.tex', 'id:x', 'r1'),
      ])
    )
    const { changes, moved, newFolders } = await account.checkAccount({ cursor: 'c1', links })
    expect(changes).toEqual(
      new Map([
        ['p1', [
          { remoteId: 'id:main', path: 'main.tex', version: 'r2' },
          { path: 'old.tex', version: null },
        ]],
        ['p2', [{ remoteId: 'id:a', path: 'a.tex', version: 'r9' }]],
      ])
    )
    expect(moved).toEqual([])
    expect(newFolders).toEqual([])
  })

  it('reports a folder that was renamed in the cloud as moved, and a new folder', async () => {
    client.listFolderContinue.mockResolvedValueOnce(
      page([
        folder('/Thesis Renamed', 'id:thesis'),
        file('/Thesis Renamed/main.tex', 'id:main', 'r2'),
        folder('/Notes', 'id:notes'),
      ])
    )
    const result = await account.checkAccount({ cursor: 'c1', links })
    expect(result.moved).toEqual([{ projectId: 'p1', folder: 'Thesis Renamed', folderId: 'id:thesis' }])
    expect(result.changes.get('p1')).toBeNull()
    expect(result.newFolders).toEqual([{ id: 'id:notes', name: 'Notes' }])
  })

  it('treats a deleted project folder as unknown changes', async () => {
    client.listFolderContinue.mockResolvedValueOnce(page([gone('/Slides')]))
    const { changes } = await account.checkAccount({ cursor: 'c1', links })
    expect(changes.get('p2')).toBeNull()
  })

  it('follows every page of a batch, with one request per page', async () => {
    client.listFolderContinue
      .mockResolvedValueOnce(page([file('/Thesis/a.tex', 'id:a', 'r1')], 'c2', true))
      .mockResolvedValueOnce(page([file('/Thesis/b.tex', 'id:b', 'r2')], 'c3'))
    const { cursor, changes } = await account.checkAccount({ cursor: 'c1', links })
    expect(cursor).toBe('c3')
    expect(changes.get('p1').map(c => c.path)).toEqual(['a.tex', 'b.tex'])
    expect(client.listFolderContinue).toHaveBeenCalledTimes(2)
  })

  it('checks every project at once after the cursor was reset', async () => {
    client.listFolderContinue.mockRejectedValueOnce(new DropboxCursorResetError())
    const result = await account.checkAccount({ cursor: 'stale', links })
    expect(result.cursor).toBe('latest')
    expect(result.changes).toEqual(new Map([['p1', null], ['p2', null]]))
  })

  it('asks for a check in 30 minutes after a webhook in the last 24 hours only', async () => {
    models.doc = { lastWebhookAt: new Date() }
    expect((await account.checkAccount({ cursor: 'c1', links })).nextCheckMs).toBe(30 * 60_000)
    models.doc = { lastWebhookAt: new Date(Date.now() - 25 * 3600_000) }
    expect((await account.checkAccount({ cursor: 'c1', links })).nextCheckMs).toBeUndefined()
  })

  it('lists the top-level folders in one request', async () => {
    client.listFolder.mockResolvedValueOnce(page([folder('/Thesis', 'id:t'), file('/readme.txt', 'id:r', 'r1')]))
    expect(await account.listProjectFolders()).toEqual([{ id: 'id:t', name: 'Thesis' }])
    expect(client.listFolder).toHaveBeenCalledWith('', { recursive: false })
    expect(client.listFolderContinue).not.toHaveBeenCalled()
  })
})
