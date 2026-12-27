import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createFakeDrive } from './FakeDrive.mjs'

vi.mock('@overleaf/settings', () => ({
  default: { googleDrive: { folderName: 'Overleaf' } },
}))
vi.mock('@overleaf/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../../app/src/GoogleDriveWatchManager.mjs', () => ({
  default: { ensureChannel: vi.fn(async () => ({ skipped: 'no-webhook-url' })) },
}))

describe('GoogleDriveAccount', function () {
  let createGoogleDriveAccount
  let drive
  let account
  let projectA
  let projectB
  let chapters

  // known: projectId -> ids of that project's synced files and folders
  const links = (known = {}) =>
    [
      { projectId: 'pa', folder: 'Overleaf/A', folderId: projectA },
      { projectId: 'pb', folder: 'Overleaf/B', folderId: projectB },
    ].map(link => ({
      ...link,
      pathOf: id => (known[link.projectId]?.has(id) ? `known-${id}` : undefined),
    }))

  beforeEach(async function () {
    ;({ createGoogleDriveAccount } = await import('../../../app/src/GoogleDriveAccount.mjs'))
    drive = createFakeDrive()
    projectA = drive.userAdd('A', 'overleaf', { folder: true })
    projectB = drive.userAdd('B', 'overleaf', { folder: true })
    chapters = drive.userAdd('chapters', projectA, { folder: true })
    account = createGoogleDriveAccount('user1', {}, drive)
  })

  it('returns only a cursor on the first check', async function () {
    drive.reset()
    const result = await account.checkAccount({ cursor: null, links: links() })
    expect(result.cursor).toMatch(/^tok-/)
    expect(result.changes.size).toBe(0)
    expect(drive.total()).toBe(1)
  })

  it('costs one request for an idle account with any number of projects', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.reset()
    const result = await account.checkAccount({ cursor, links: links() })
    expect(drive.total()).toBe(1)
    expect(result.changes.size).toBe(0)
  })

  it('checks the whole project for files in a folder it does not know, with one parent lookup', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.userAdd('one.tex', chapters, { content: 'x' })
    drive.userAdd('two.tex', chapters, { content: 'y' })
    drive.reset()
    const result = await account.checkAccount({ cursor, links: links() })
    expect(result.changes.get('pa')).toBe(null)
    expect(drive.counts.getFile).toBe(1)
    expect(drive.counts.listChanges).toBe(1)
    expect(result.changes.has('pb')).toBe(false)
  })

  it('gives the path of a file in a known folder, with no parent lookup', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    const a = drive.userAdd('one.tex', chapters, { content: 'x' })
    drive.reset()
    const result = await account.checkAccount({ cursor, links: links({ pa: new Set([chapters]) }) })
    expect(result.changes.get('pa')).toEqual([
      { remoteId: a, path: `known-${chapters}/one.tex`, version: expect.any(String) },
    ])
    expect(drive.total()).toBe(1)
  })

  it('ignores a change in an unrelated Drive folder after one lookup', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.userAdd('doc.tex', 'root', { content: 'z' })
    drive.reset()
    const result = await account.checkAccount({ cursor, links: links() })
    expect(result.changes.size).toBe(0)
    expect(drive.counts.getFile).toBe(1)
  })

  it('ignores a permanent delete of an id no project knows', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.userDelete(drive.userAdd('gone.tex', 'root'))
    drive.reset()
    const result = await account.checkAccount({ cursor, links: links() })
    expect(result.changes.size).toBe(0)
    expect(drive.total()).toBe(1)
  })

  it('reports a permanent delete of a known file to the project that knows it only', async function () {
    const f = drive.userAdd('known.tex', chapters, { content: 'k' })
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.userDelete(f)
    drive.reset()
    const result = await account.checkAccount({
      cursor,
      links: links({ pa: new Set([f]) }),
    })
    expect(result.changes.get('pa')).toEqual([{ remoteId: f, version: null }])
    expect(result.changes.has('pb')).toBe(false)
    expect(drive.total()).toBe(1)
  })

  it('marks a project unknown when its own folder is permanently deleted', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.userDelete(projectA)
    drive.reset()
    const result = await account.checkAccount({ cursor, links: links() })
    expect(result.changes.get('pa')).toBeNull()
    expect(drive.total()).toBe(1)
  })

  it('moves a file from project A to B: B gets it, A hears it left', async function () {
    const f = drive.userAdd('move.tex', chapters, { content: 'm' })
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.userMove(f, projectB)
    drive.reset()
    const result = await account.checkAccount({
      cursor,
      links: links({ pa: new Set([f]) }),
    })
    expect(result.changes.get('pb')).toEqual([
      { remoteId: f, path: 'move.tex', version: expect.any(String) },
    ])
    expect(result.changes.get('pa')).toEqual([{ remoteId: f, version: null }])
    // The new parent is a link folder: no lookup needed
    expect(drive.counts.getFile).toBeUndefined()
    expect(drive.total()).toBe(1)
  })

  it('moves a file out of Overleaf: the old project hears it left', async function () {
    const f = drive.userAdd('out.tex', chapters, { content: 'o' })
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.userMove(f, 'root')
    drive.reset()
    const result = await account.checkAccount({
      cursor,
      links: links({ pa: new Set([f]) }),
    })
    expect(result.changes.get('pa')).toEqual([{ remoteId: f, version: null }])
    expect(result.changes.has('pb')).toBe(false)
    expect(drive.counts.getFile).toBe(1)
  })

  it('reports a moved folder itself, not its children, which the feed does not name', async function () {
    const child = drive.userAdd('child.tex', chapters, { content: 'c' })
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.userMove(chapters, projectB)
    drive.reset()
    const result = await account.checkAccount({
      cursor,
      links: links({ pa: new Set([chapters, child]) }),
    })
    expect(result.changes.get('pb')).toEqual([{ remoteId: chapters, path: 'chapters', version: 'folder' }])
    expect(result.changes.get('pa')).toEqual([{ remoteId: chapters, version: null }])
    // The new parent is a link folder: no lookup needed
    expect(drive.counts.getFile).toBeUndefined()
    expect(drive.total()).toBe(1)
  })

  it('does no parent lookups when no project is linked', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: [] })
    for (let i = 0; i < 10; i++) {
      const folder = drive.userAdd(`other${i}`, 'root', { folder: true })
      drive.userAdd(`doc${i}.tex`, folder, { content: 'u' })
    }
    drive.reset()
    const result = await account.checkAccount({ cursor, links: [] })
    expect(result.changes.size).toBe(0)
    expect(drive.counts.getFile).toBeUndefined()
    expect(drive.total()).toBe(1)
  })

  it('costs one lookup per distinct unrelated parent folder, none for unknown ids in known parents', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    for (let i = 0; i < 10; i++) {
      const folder = drive.userAdd(`other${i}`, 'root', { folder: true })
      drive.userAdd(`doc${i}.tex`, folder, { content: 'u' })
    }
    drive.reset()
    const result = await account.checkAccount({ cursor, links: links() })
    expect(result.changes.size).toBe(0)
    // 10 folders plus 'root' once, cached for the rest of the check
    expect(drive.counts.getFile).toBe(11)
    expect(drive.total()).toBe(12)
  })

  it('a feed longer than the page cap marks every project unknown, with a new cursor', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    let pages = 0
    const endless = { ...drive, listChanges: async () => ({ changes: [], nextPageToken: `p${++pages}` }) }
    const result = await createGoogleDriveAccount('user1', {}, endless).checkAccount({ cursor, links: links() })
    expect(pages).toBe(10)
    expect(result.changes.get('pa')).toBeNull()
    expect(result.changes.get('pb')).toBeNull()
    expect(result.cursor).toMatch(/^tok-/)
  })

  it('more parent lookups than the cap mark every project unknown', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    for (let i = 0; i < 101; i++) {
      const folder = drive.userAdd(`many${i}`, 'root', { folder: true })
      drive.userAdd(`many${i}.tex`, folder, { content: 'u' })
    }
    drive.reset()
    const result = await account.checkAccount({ cursor, links: links() })
    expect(drive.counts.getFile).toBeLessThanOrEqual(100)
    expect(result.changes.get('pa')).toBeNull()
    expect(result.changes.get('pb')).toBeNull()
  })

  it('reports a renamed project folder as moved', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.userRename(projectA, 'Renamed')
    const result = await account.checkAccount({ cursor, links: links() })
    expect(result.moved).toEqual([
      { projectId: 'pa', folder: 'Overleaf/Renamed', folderId: projectA },
    ])
  })

  it('reports a new top-level folder under Overleaf', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    const fresh = drive.userAdd('Fresh', 'overleaf', { folder: true })
    const result = await account.checkAccount({ cursor, links: links() })
    expect(result.newFolders).toEqual([{ id: fresh, name: 'Fresh' }])
  })

  it('marks every project unknown and takes a new cursor when the cursor is rejected', async function () {
    const { cursor } = await account.checkAccount({ cursor: null, links: links() })
    drive.expireTokens()
    const result = await account.checkAccount({ cursor, links: links() })
    expect(result.changes.get('pa')).toBeNull()
    expect(result.changes.get('pb')).toBeNull()
    expect(result.cursor).toMatch(/^tok-/)
  })

  it('lists the folders under Overleaf for import', async function () {
    const result = await account.listProjectFolders()
    expect(result.map(f => f.name).sort()).toEqual(['A', 'B'])
  })
})
