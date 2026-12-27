import { describe, it, expect, vi, beforeEach } from 'vitest'
import Settings from '@overleaf/settings'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../../../../file-sync/app/src/GuardedHttpClient.mjs', () => ({ request }))
import { createNextcloudDav } from '../../../app/src/NextcloudDav.mjs'

const root = '/cloud/remote.php/dav/files/alice/Linked'
const prop = (href, kind = 'file', version = '&quot;v1&quot;') => `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>${kind === 'folder' ? '<d:collection/>' : ''}</d:resourcetype><d:getetag>${version}</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
const xml = (...responses) => Buffer.from(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${responses.join('')}</d:multistatus>`)
const response = body => ({ status: 207, headers: {}, body })
const adapter = (user = {}) => createNextcloudDav({ serverUrl: 'https://cloud.example.org/cloud', loginName: 'alice', appPassword: 'secret', userId: 'alice', ...user }, { folder: 'Linked' })
// Sabre's encodePath: lower-case escapes, and ( ) : @ are left as they are
const sabre = path => [...Buffer.from(path)].map(b => /[A-Za-z0-9_\-.~()/:@]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).padStart(2, '0')}`).join('')
const listing = () => request.mockResolvedValueOnce(response(xml(prop(root, 'folder'), prop(`${root}/test.tex`))))

async function rejection(promise) {
  try { await promise } catch (err) { return err }
  throw new Error('Expected request to fail')
}

beforeEach(() => { request.mockReset() })

describe('Nextcloud DAV', () => {
  it('walks depth one under the configured subpath and pins requests to the guarded client', async () => {
    request.mockResolvedValueOnce(response(xml(prop(root, 'folder'), prop(`${root}/sub`, 'folder'), prop(`${root}/a.tex`))))
    request.mockResolvedValueOnce(response(xml(prop(`${root}/sub`, 'folder'), prop(`${root}/sub/b.tex`))))
    const result = await adapter().listRemote()
    expect([...result.entries.keys()]).toEqual(['sub', 'a.tex', 'sub/b.tex'])
    expect(result.complete).toBe(true)
    expect(request.mock.calls[0][0]).toBe(`https://cloud.example.org${root}`)
    expect(request.mock.calls[0][1].headers.Depth).toBe('1')
    expect(request.mock.calls[0][1].maxBytes).toBe(2 * 1024 * 1024)
  })
  it('lists a name with a percent sign', async () => {
    request.mockResolvedValueOnce(response(xml(prop(root, 'folder'), prop(`${root}/100%25.tex`))))
    const dav = adapter()
    expect([...(await dav.listRemote()).entries.keys()]).toEqual(['100%.tex'])
    request.mockResolvedValueOnce({ status: 200, headers: {}, body: Buffer.from('x') })
    await dav.readRemote('100%.tex')
    expect(request.mock.lastCall[0]).toBe(`https://cloud.example.org${root}/100%25.tex`)
  })
  it('reports a file over the size limit as too large', async () => {
    const dav = adapter()
    expect(await rejection(dav.writeRemote('a.bin', Buffer.alloc(Settings.maxUploadSize + 1), { expectedVersion: null }))).toMatchObject({ code: 'too_large' })
    listing()
    await dav.listRemote()
    request.mockRejectedValueOnce(Object.assign(new Error(), { code: 'response_too_large' }))
    expect(await rejection(dav.readRemote('test.tex'))).toMatchObject({ code: 'too_large' })
  })
  it.each(['chương 1', "Bob's", 'a, b', 'x@y', 'fig (1)'])('walks, creates and writes to the folder "%s"', async name => {
    const folder = prop(sabre(`${root}/${name}/`), 'folder')
    request.mockResolvedValueOnce(response(xml(prop(`${root}/`, 'folder'), folder)))
    request.mockResolvedValueOnce(response(xml(folder, prop(sabre(`${root}/${name}/é.tex`)))))
    expect([...(await adapter().listRemote()).entries.keys()]).toEqual([name, `${name}/é.tex`])
    request.mockResolvedValueOnce({ status: 201, headers: {}, body: Buffer.alloc(0) })
    request.mockResolvedValueOnce(response(xml(folder)))
    request.mockResolvedValueOnce({ status: 201, headers: { etag: '"v1"' }, body: Buffer.alloc(0) })
    expect(await adapter().writeRemote(`${name}/a.tex`, Buffer.from('x'), { expectedVersion: null })).toEqual({ id: `${name}/a.tex`, version: '"v1"' })
  })
  it('uses the user ID in paths and the login name to sign in', async () => {
    const home = '/cloud/remote.php/dav/files/u@id/Linked'
    request.mockResolvedValueOnce(response(xml(prop(home, 'folder'))))
    expect((await adapter({ loginName: 'alice@example.org', userId: 'u@id' }).listRemote()).entries.size).toBe(0)
    const [url, { headers }] = request.mock.calls[0]
    expect(decodeURIComponent(new URL(url).pathname)).toBe(home)
    expect(headers.Authorization).toBe(`Basic ${Buffer.from('alice@example.org:secret').toString('base64')}`)
  })
  it('tells a missing linked folder from a folder that vanished during the walk', async () => {
    const missing = Object.assign(new Error(), { code: 'http_error', status: 404 })
    request.mockRejectedValueOnce(missing)
    expect(await rejection(adapter().listRemote())).toMatchObject({ code: 'folder_missing' })
    request.mockResolvedValueOnce(response(xml(prop(root, 'folder'), prop(`${root}/sub`, 'folder'))))
    request.mockRejectedValueOnce(missing)
    expect(await rejection(adapter().listRemote())).toMatchObject({ code: 'http_error' })
    request.mockRejectedValueOnce(missing)
    expect(await adapter().folderMissing()).toBe(true)
    request.mockResolvedValueOnce(response(xml(prop(root, 'folder'))))
    expect(await adapter().folderMissing()).toBe(false)
    request.mockRejectedValueOnce(Object.assign(new Error(), { status: 503 }))
    expect(await rejection(adapter().folderMissing())).toMatchObject({ status: 503 })
  })
  it('fails a partial walk rather than declaring deletions', async () => {
    request.mockResolvedValueOnce(response(xml(prop(root, 'folder'), prop(`${root}/sub`, 'folder'))))
    request.mockRejectedValueOnce(Object.assign(new Error('offline'), { status: 503 }))
    expect(await rejection(adapter().listRemote())).toMatchObject({ status: 503 })
  })
  it.each([
    xml(prop(root, 'folder'), prop(`${root}/../outside`)),
    xml(prop(root, 'folder'), prop(`${root}/a%2fb`)),
    xml(prop(root, 'folder'), prop('https://evil.example.org/file')),
    Buffer.from(`<!DOCTYPE x [<!ENTITY y "bad">]><d:multistatus xmlns:d="DAV:">${prop(root, 'folder')}</d:multistatus>`),
    xml(prop(root, 'folder'), prop(`${root}/a`, 'file', 'W/&quot;weak&quot;')),
    Buffer.from('<broken>'),
  ])('rejects unsafe or incomplete multistatus', async body => {
    request.mockResolvedValueOnce(response(body))
    expect(await rejection(adapter().listRemote())).toBeInstanceOf(Error)
  })
  it('uses create-only PUT and conditional PUT, GET and DELETE', async () => {
    const dav = adapter()
    listing()
    await dav.listRemote()
    request.mockResolvedValueOnce({ status: 200, headers: {}, body: Buffer.from('old') })
    await dav.readRemote('test.tex')
    expect(request.mock.lastCall[1].headers['If-Match']).toBe('"v1"')
    request.mockResolvedValueOnce({ status: 204, headers: { etag: '"v2"' }, body: Buffer.alloc(0) })
    await dav.writeRemote('test.tex', Buffer.from('new'), { remoteId: 'test.tex', expectedVersion: '"v1"' })
    expect(request.mock.lastCall[1].headers['If-Match']).toBe('"v1"')
    request.mockResolvedValueOnce({ status: 201, headers: { etag: '"new"' }, body: Buffer.alloc(0) })
    await dav.writeRemote('new.tex', Buffer.from('new'), { expectedVersion: null })
    expect(request.mock.lastCall[1].headers['If-None-Match']).toBe('*')
    expect(await rejection(dav.deleteRemote('test.tex'))).toMatchObject({ code: 'remote_changed' })
    request.mockResolvedValueOnce({ status: 204, headers: {}, body: Buffer.alloc(0) })
    await dav.deleteRemote('test.tex', { expectedVersion: '"v2"' })
    expect(request.mock.lastCall[1].headers['If-Match']).toBe('"v2"')
  })
  it('refuses traversal and conditional failures', async () => {
    const dav = adapter()
    expect(await rejection(dav.writeRemote('../x', Buffer.from('x'), { expectedVersion: null }))).toMatchObject({ code: 'invalid_path' })
    request.mockRejectedValueOnce(Object.assign(new Error(), { status: 412 }))
    expect(await rejection(dav.writeRemote('x', Buffer.from('x'), { expectedVersion: null }))).toMatchObject({ code: 'remote_changed' })
  })
  it('creates the linked folder only when explicitly requested', async () => {
    const dav = adapter()
    request.mockResolvedValueOnce({ status: 201, headers: {}, body: Buffer.alloc(0) })
    request.mockResolvedValueOnce(response(xml(prop(root, 'folder'))))
    await dav.ensureFolder()
    expect(request.mock.calls[0][1].method).toBe('MKCOL')
    expect(request.mock.calls[1][1].headers.Depth).toBe('0')
  })
  it('creates missing parent folders without replacing existing resources', async () => {
    const dav = adapter()
    request.mockResolvedValueOnce({ status: 201, headers: {}, body: Buffer.alloc(0) })
    request.mockResolvedValueOnce(response(xml(prop(`${root}/sub`, 'folder'))))
    request.mockResolvedValueOnce({ status: 201, headers: { etag: '"v1"' }, body: Buffer.alloc(0) })
    await dav.writeRemote('sub/a.tex', Buffer.from('x'), { expectedVersion: null })
    expect(request.mock.calls.map(([, opts]) => opts.method)).toEqual(['MKCOL', 'PROPFIND', 'PUT'])
    expect(request.mock.calls[2][1].headers['If-None-Match']).toBe('*')
  })
  it('never recursively deletes a folder', async () => {
    const dav = adapter()
    request.mockResolvedValueOnce(response(xml(prop(root, 'folder'), prop(`${root}/sub`, 'folder'))))
    request.mockResolvedValueOnce(response(xml(prop(`${root}/sub`, 'folder'))))
    await dav.listRemote()
    expect(await rejection(dav.deleteRemote('sub', { expectedVersion: '"v1"' }))).toMatchObject({ code: 'remote_changed' })
  })
  it('maps authentication failures to reconnect_required', async () => {
    request.mockRejectedValueOnce(Object.assign(new Error(), { status: 401 }))
    expect(await rejection(adapter().listRemote())).toMatchObject({ code: 'reconnect_required' })
  })
  it('moves without overwrite and with the listed ETag', async () => {
    const dav = adapter()
    listing()
    await dav.listRemote()
    request.mockResolvedValueOnce({ status: 201, headers: {}, body: Buffer.alloc(0) })
    request.mockResolvedValueOnce(response(xml(prop(`${root}/new.tex`, 'file', '&quot;v1&quot;'))))
    expect(await dav.moveRemote('test.tex', 'new.tex')).toEqual({ id: 'new.tex', version: '"v1"' })
    expect(request.mock.calls[1][1].headers).toMatchObject({ Overwrite: 'F', 'If-Match': '"v1"', Destination: `https://cloud.example.org${root}/new.tex` })
  })
  it('creates the parent folder before moving into it', async () => {
    const dav = adapter()
    listing()
    await dav.listRemote()
    request.mockResolvedValueOnce({ status: 201, headers: {}, body: Buffer.alloc(0) })
    request.mockResolvedValueOnce(response(xml(prop(`${root}/sub`, 'folder'))))
    request.mockResolvedValueOnce({ status: 201, headers: {}, body: Buffer.alloc(0) })
    request.mockResolvedValueOnce(response(xml(prop(`${root}/sub/test.tex`))))
    expect(await dav.moveRemote('test.tex', 'sub/test.tex')).toEqual({ id: 'sub/test.tex', version: '"v1"' })
    expect(request.mock.calls.slice(1).map(([, opts]) => opts.method)).toEqual(['MKCOL', 'PROPFIND', 'MOVE', 'PROPFIND'])
  })
  describe('folders below the root folder', () => {
    const home = 'https://cloud.example.org/cloud/remote.php/dav/files/alice'
    const path = name => `/cloud/remote.php/dav/files/alice/Overleaf/${name}`
    const open = folder => createNextcloudDav({ serverUrl: 'https://cloud.example.org/cloud', loginName: 'alice', appPassword: 'secret', userId: 'alice' }, { folder })
    const nested = () => open('Overleaf/Luận án')
    const status = code => Object.assign(new Error(), { code: 'http_error', status: code })
    const done = () => request.mockResolvedValueOnce({ status: 201, headers: {}, body: Buffer.alloc(0) })
    const fails = code => request.mockRejectedValueOnce(status(code))
    const finds = (name, kind = 'folder') => request.mockResolvedValueOnce(response(xml(prop(sabre(path(name)), kind))))
    const calls = () => request.mock.calls.map(([url, { method }]) => `${method} ${decodeURIComponent(url.slice(home.length))}`)

    it('creates each level, keeping those that exist', async () => {
      fails(405)
      done()
      finds('Luận án')
      await nested().ensureFolder()
      expect(calls()).toEqual(['MKCOL /Overleaf', 'MKCOL /Overleaf/Luận án', 'PROPFIND /Overleaf/Luận án'])
    })
    it.each(['../x', 'Overleaf/../x', 'Overleaf//x', '/x'])('refuses the folder name "%s"', folder => {
      expect(() => open(folder)).toThrow('invalid_path')
    })
    it('moves the folder without overwriting and then works in the new one', async () => {
      const dav = nested()
      fails(405)
      done()
      expect(await dav.moveFolder('Overleaf/Bản cuối')).toEqual({ status: 'moved' })
      expect(calls()).toEqual(['MKCOL /Overleaf', 'MOVE /Overleaf/Luận án'])
      expect(request.mock.lastCall[1].headers).toMatchObject({ Overwrite: 'F', Destination: `${home}/Overleaf/${encodeURIComponent('Bản cuối')}` })
      request.mockResolvedValueOnce(response(xml(prop(sabre(path('Bản cuối/')), 'folder'), prop(sabre(path('Bản cuối/é.tex'))))))
      expect([...(await dav.listRemote()).entries.keys()]).toEqual(['é.tex'])
    })
    it('reports a taken name while the folder is still there', async () => {
      const dav = nested()
      done()
      fails(412)
      finds('Luận án')
      expect(await dav.moveFolder('Overleaf/x', { resume: true })).toEqual({ status: 'taken' })
      finds('Luận án')
      expect(await dav.folderMissing()).toBe(false)
      expect(calls().at(-1)).toBe('PROPFIND /Overleaf/Luận án')
    })
    // A server may check the target before the source
    it.each([404, 412])('adopts the target of an earlier move only when resuming (%i)', async code => {
      const dav = nested()
      done()
      fails(code)
      fails(404)
      expect(await dav.moveFolder('Overleaf/x')).toEqual({ status: 'missing' })
      done()
      fails(code)
      fails(404)
      finds('x')
      expect(await dav.moveFolder('Overleaf/x', { resume: true })).toEqual({ status: 'adopted' })
      finds('x')
      expect(await dav.containerAccessible()).toBe(true)
      expect(calls().at(-1)).toBe('PROPFIND /Overleaf/x')
    })
    it('reports a missing folder when a resumed move left no folder behind', async () => {
      for (const target of [() => fails(404), () => finds('x', 'file')]) {
        done()
        fails(404)
        fails(404)
        target()
        expect(await nested().moveFolder('Overleaf/x', { resume: true })).toEqual({ status: 'missing' })
      }
    })
    it.each([403, 409, 423, 502])('fails on status %i, leaving the result open', async code => {
      done()
      fails(code)
      expect(await rejection(nested().moveFolder('Overleaf/x'))).toMatchObject({ status: code })
    })
    it('fails when the folder cannot be checked, or is there after a 404', async () => {
      done()
      fails(404)
      fails(503)
      expect(await rejection(nested().moveFolder('Overleaf/x'))).toMatchObject({ status: 503 })
      done()
      fails(404)
      finds('Luận án')
      expect(await rejection(nested().moveFolder('Overleaf/x'))).toMatchObject({ status: 404 })
    })
  })
})
