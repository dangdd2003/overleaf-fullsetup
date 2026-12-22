import { describe, it, expect, vi, beforeEach } from 'vitest'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../../../../file-sync/app/src/GuardedHttpClient.mjs', () => ({ request }))
import { createNextcloudDav } from '../../../app/src/NextcloudDav.mjs'

const root = '/cloud/remote.php/dav/files/alice/Linked'
const prop = (href, kind = 'file', version = '&quot;v1&quot;') => `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>${kind === 'folder' ? '<d:collection/>' : ''}</d:resourcetype><d:getetag>${version}</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
const xml = (...responses) => Buffer.from(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${responses.join('')}</d:multistatus>`)
const response = body => ({ status: 207, headers: {}, body })
const adapter = () => createNextcloudDav({ serverUrl: 'https://cloud.example.org/cloud', loginName: 'alice', appPassword: 'secret' }, 'Linked')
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
    expect(await rejection(dav.writeRemote('a.bin', Buffer.alloc(16 * 1024 * 1024 + 1), { expectedVersion: null }))).toMatchObject({ code: 'too_large' })
    listing()
    await dav.listRemote()
    request.mockRejectedValueOnce(Object.assign(new Error(), { code: 'response_too_large' }))
    expect(await rejection(dav.readRemote('test.tex'))).toMatchObject({ code: 'too_large' })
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
})
