import { beforeEach, describe, expect, it, vi } from 'vitest'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../../../../file-sync/app/src/GuardedHttpClient.mjs', () => ({ request }))
const { createNextcloudDav } = await import('../../../app/src/NextcloudDav.mjs')

const root = '/cloud/remote.php/dav/files/alice/Overleaf/Thesis'
const overleaf = '/cloud/remote.php/dav/files/alice/Overleaf'
const prop = (href, { kind = 'file', etag = '"v1"', fileId = null } = {}) =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>${kind === 'folder' ? '<d:collection/>' : ''}</d:resourcetype><d:getetag>${etag}</d:getetag>${fileId ? `<oc:fileid>${fileId}</oc:fileid>` : ''}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
const xml = (...responses) => Buffer.from(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${responses.join('')}</d:multistatus>`)
const ok = body => ({ status: 207, headers: {}, body })
const session = { serverUrl: 'https://cloud.example.org/cloud', loginName: 'alice', appPassword: 'secret', userId: 'alice' }
const tree = () => [
  ['', { kind: 'folder', version: '"r0"' }],
  ['a', { kind: 'folder', version: '"a0"' }],
  ['a/b.tex', { kind: 'file', version: '"b0"' }],
  ['c', { kind: 'folder', version: '"c0"' }],
  ['c/x.tex', { kind: 'file', version: '"x0"' }],
  ['top.tex', { kind: 'file', version: '"t0"' }],
]
const names = entries => [...entries.keys()].sort()

describe('Nextcloud requests per case', () => {
  beforeEach(() => request.mockReset())

  it('costs one PROPFIND for an unchanged project', async () => {
    request.mockResolvedValueOnce(ok(xml(prop(root, { kind: 'folder', etag: '"r0"' }))))
    const cloud = createNextcloudDav(session, { folder: 'Overleaf/Thesis', checkpoint: { tree: tree() } })
    const { entries, complete, listingProvesDeletion } = await cloud.listRemote()
    expect(request).toHaveBeenCalledTimes(1)
    expect(names(entries)).toEqual(['a', 'a/b.tex', 'c', 'c/x.tex', 'top.tex'])
    expect(complete).toBe(true)
    expect(listingProvesDeletion).toBe(true)
  })

  it('descends only into folders whose ETag changed', async () => {
    request.mockResolvedValueOnce(ok(xml(
      prop(root, { kind: 'folder', etag: '"r1"' }),
      prop(`${root}/a`, { kind: 'folder', etag: '"a1"' }),
      prop(`${root}/c`, { kind: 'folder', etag: '"c0"' }),
      prop(`${root}/top.tex`, { etag: '"t0"' }),
    )))
    request.mockResolvedValueOnce(ok(xml(
      prop(`${root}/a`, { kind: 'folder', etag: '"a1"' }),
      prop(`${root}/a/b.tex`, { etag: '"b1"' }),
    )))
    const cloud = createNextcloudDav(session, { folder: 'Overleaf/Thesis', checkpoint: { tree: tree() } })
    const { entries } = await cloud.listRemote()
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[1][0]).toBe(`https://cloud.example.org${root}/a`)
    expect(entries.get('a/b.tex').version).toBe('"b1"')
    expect(entries.get('c/x.tex').version).toBe('"x0"')
  })

  it('does not put its own uploads into the stored tree', async () => {
    request.mockResolvedValueOnce(ok(xml(prop(root, { kind: 'folder', etag: '"r0"' }))))
    const cloud = createNextcloudDav(session, { folder: 'Overleaf/Thesis', checkpoint: { tree: tree() } })
    await cloud.listRemote()
    request.mockResolvedValueOnce({ status: 201, headers: { etag: '"new"' }, body: Buffer.alloc(0) })
    await cloud.writeRemote('own.tex', Buffer.from('x'), { expectedVersion: null })
    const stored = new Map(cloud.checkpoint().tree)
    expect(stored.has('own.tex')).toBe(false)
    expect(stored.get('')).toEqual({ kind: 'folder', version: '"r0"' })
  })

  it('answers probes from the listing, with no request', async () => {
    request.mockResolvedValueOnce(ok(xml(prop(root, { kind: 'folder', etag: '"r0"' }))))
    const cloud = createNextcloudDav(session, { folder: 'Overleaf/Thesis', checkpoint: { tree: tree() } })
    await cloud.listRemote()
    expect(await cloud.probeRemote('top.tex')).toEqual({ state: 'present' })
    expect(await cloud.probeRemote('gone.tex')).toEqual({ state: 'gone', reason: 'not_found' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('returns the file id of the folder from ensureFolder', async () => {
    // MKCOL for Overleaf and for Thesis, then the PROPFIND of the folder
    request.mockResolvedValueOnce({ status: 201, headers: {}, body: Buffer.alloc(0) })
    request.mockResolvedValueOnce({ status: 201, headers: {}, body: Buffer.alloc(0) })
    request.mockResolvedValueOnce(ok(xml(prop(root, { kind: 'folder', etag: '"r0"', fileId: '42' }))))
    const cloud = createNextcloudDav(session, { folder: 'Overleaf/Thesis' })
    expect(await cloud.ensureFolder()).toEqual({ id: '42' })
  })

  it('recognises a folder moved by the user through its file id', async () => {
    request.mockResolvedValueOnce({ status: 201, headers: {}, body: Buffer.alloc(0) })
    request.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 412 }))
    request.mockResolvedValueOnce({ status: 404, headers: {}, body: Buffer.alloc(0) })
    request.mockResolvedValueOnce(ok(xml(prop(root.replace('Thesis', 'Renamed'), { kind: 'folder', fileId: '42' }))))
    const cloud = createNextcloudDav(session, { folder: 'Overleaf/Thesis', folderId: '42' })
    expect(await cloud.moveFolder('Overleaf/Renamed', { resume: true })).toEqual({ status: 'moved' })
  })

  it('moves a file, reading the ETag only when the reply does not carry it', async () => {
    request.mockResolvedValueOnce(ok(xml(prop(root, { kind: 'folder', etag: '"r0"' }))))
    const cloud = createNextcloudDav(session, { folder: 'Overleaf/Thesis', checkpoint: { tree: tree() } })
    await cloud.listRemote()
    request.mockResolvedValueOnce({ status: 201, headers: { etag: '"t0"' }, body: Buffer.alloc(0) })
    expect(await cloud.moveRemote('top.tex', 'moved.tex')).toEqual({ id: 'moved.tex', version: '"t0"' })
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('Nextcloud Overleaf account check', () => {
  const links = [
    { projectId: 'p1', folder: 'Overleaf/Thesis', folderId: '42' },
    { projectId: 'p2', folder: 'Overleaf/Slides', folderId: '43' },
  ]
  const listing = (...folders) => ok(xml(prop(overleaf, { kind: 'folder' }), ...folders))
  const folderAt = (name, etag, fileId) => prop(`${overleaf}/${name}`, { kind: 'folder', etag, fileId })
  let account
  beforeEach(async () => {
    request.mockReset()
    vi.resetModules()
    const { default: NextcloudAccount } = await import('../../../app/src/NextcloudAccount.mjs')
    vi.spyOn(NextcloudAccount, 'session').mockResolvedValue(session)
    const { openNextcloudAccount } = await import('../../../app/src/NextcloudProjects.mjs')
    account = await openNextcloudAccount('user', { identity: JSON.stringify([session.serverUrl, session.loginName]) })
  })

  it('takes the folder ETags on the first check, without changes', async () => {
    request.mockResolvedValueOnce(listing(folderAt('Thesis', '"e1"', '42')))
    const result = await account.checkAccount({ cursor: null, links })
    expect(result.cursor).toEqual({ 42: { name: 'Thesis', etag: '"e1"' } })
    expect(result.changes.size).toBe(0)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('reports changed, renamed, new and missing folders', async () => {
    request.mockResolvedValueOnce(listing(
      folderAt('Thesis', '"e2"', '42'),
      folderAt('Deck', '"e9"', '43'),
      folderAt('Notes', '"n1"', '44'),
    ))
    const result = await account.checkAccount({
      cursor: { 42: { name: 'Thesis', etag: '"e1"' }, 43: { name: 'Slides', etag: '"s1"' } },
      links,
    })
    expect(result.changes).toEqual(new Map([['p1', null], ['p2', null]]))
    expect(result.moved).toEqual([{ projectId: 'p2', folder: 'Overleaf/Deck', folderId: '43' }])
    expect(result.newFolders).toEqual([{ id: '44', name: 'Notes' }])
  })

  it('costs one request when nothing changed', async () => {
    request.mockResolvedValueOnce(listing(folderAt('Thesis', '"e1"', '42'), folderAt('Slides', '"s1"', '43')))
    const result = await account.checkAccount({
      cursor: { 42: { name: 'Thesis', etag: '"e1"' }, 43: { name: 'Slides', etag: '"s1"' } },
      links,
    })
    expect(result.changes.size).toBe(0)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('treats a missing Overleaf folder as an empty listing, not an error', async () => {
    request.mockRejectedValueOnce(Object.assign(new Error('nf'), { status: 404 }))
    const result = await account.checkAccount({ cursor: { 42: { name: 'Thesis', etag: '"e1"' } }, links })
    expect(result.cursor).toEqual({})
    expect(result.changes).toEqual(new Map([['p1', null], ['p2', null]]))
  })
})

describe('Nextcloud full walk', () => {
  beforeEach(() => request.mockReset())

  it('walks every folder for a manual sync, even when the ETags are unchanged', async () => {
    request.mockResolvedValueOnce(ok(xml(prop(root, { kind: 'folder', etag: '"r0"' }), prop(`${root}/a`, { kind: 'folder', etag: '"a0"' }), prop(`${root}/c`, { kind: 'folder', etag: '"c0"' }), prop(`${root}/top.tex`, { etag: '"t0"' }))))
    request.mockResolvedValueOnce(ok(xml(prop(`${root}/a`, { kind: 'folder', etag: '"a0"' }), prop(`${root}/a/b.tex`, { etag: '"b0"' }))))
    request.mockResolvedValueOnce(ok(xml(prop(`${root}/c`, { kind: 'folder', etag: '"c0"' }), prop(`${root}/c/x.tex`, { etag: '"x0"' }))))
    const cloud = createNextcloudDav(session, { folder: 'Overleaf/Thesis', checkpoint: { tree: tree() }, full: true })
    const { entries } = await cloud.listRemote()
    expect(request).toHaveBeenCalledTimes(3)
    expect(names(entries)).toEqual(['a', 'a/b.tex', 'c', 'c/x.tex', 'top.tex'])
    expect(new Map(cloud.checkpoint().tree).get('a/b.tex')).toEqual({ kind: 'file', version: '"b0"' })
  })

  it('takes the ETag shortcut without the flag', async () => {
    request.mockResolvedValueOnce(ok(xml(prop(root, { kind: 'folder', etag: '"r0"' }))))
    const cloud = createNextcloudDav(session, { folder: 'Overleaf/Thesis', checkpoint: { tree: tree() }, full: false })
    await cloud.listRemote()
    expect(request).toHaveBeenCalledTimes(1)
  })
})
