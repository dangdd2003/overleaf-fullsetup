import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createFakeDrive } from './FakeDrive.mjs'

const modulePath = '../../../app/src/GoogleDriveAdapter.mjs'

async function rejectionOf(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected a rejection')
}

describe('GoogleDriveAdapter', function () {
  let createGoogleDriveAdapter
  let chunkIds
  let drive
  let projectId

  const adapter = (checkpoint = null, extra = {}) =>
    createGoogleDriveAdapter(
      { folder: 'Overleaf/Project', folderId: projectId, checkpoint, ...extra },
      drive
    )
  const paths = listing =>
    Object.fromEntries(listing.entries.map(([rel, entry]) => [rel, entry]))
  const rels = listing => listing.entries.map(([rel]) => rel)

  beforeEach(async function () {
    ;({ createGoogleDriveAdapter, chunkIds } = await import(modulePath))
    drive = createFakeDrive()
    projectId = drive.userAdd('Project', 'overleaf', { folder: true })
    drive.userAdd('main.tex', projectId, { content: 'main' })
    const chapters = drive.userAdd('chapters', projectId, { folder: true })
    drive.userAdd('intro.tex', chapters, { content: 'intro' })
    drive.reset()
  })

  afterEach(function () {
    vi.restoreAllMocks()
  })

  describe('listing and the request budget', function () {
    it('lists the whole tree on the first sync, breadth first', async function () {
      const listing = await adapter().listRemote()
      expect(rels(listing).sort()).toEqual(
        ['chapters', 'chapters/intro.tex', 'main.tex'].sort()
      )
      expect(drive.counts.listChanges).toBeUndefined()
      expect(drive.counts.startPageToken).toBe(1)
      expect(drive.counts.listChildren).toBe(2)
    })

    it('costs one changes.list call when nothing changed', async function () {
      const first = adapter()
      await first.listRemote()
      drive.reset()
      await adapter(first.checkpoint()).listRemote()
      expect(drive.total()).toBe(1)
      expect(drive.counts.listChanges).toBe(1)
    })

    it('adds a new file in an existing folder with no parent lookups', async function () {
      const first = adapter()
      await first.listRemote()
      drive.userAdd('new.tex', projectId, { content: 'n' })
      drive.reset()
      const listing = await adapter(first.checkpoint()).listRemote()
      expect(drive.total()).toBe(1)
      expect(rels(listing)).toContain('new.tex')
    })

    it('reads one remote edit with one listing and one download', async function () {
      const first = adapter()
      await first.listRemote()
      const main = (await first.listRemote()).entries.find(([r]) => r === 'main.tex')[1]
      drive.userEdit(main.id, 'changed')
      drive.reset()
      const second = adapter(first.checkpoint())
      const listing = await second.listRemote()
      const edited = paths(listing)['main.tex']
      expect(edited.version).not.toBe(main.version)
      expect((await second.readRemote(main.id)).toString()).toBe('changed')
      expect(drive.total()).toBe(2)
    })

    it('drops many deleted files without any per-file lookup', async function () {
      const first = adapter()
      await first.listRemote()
      for (let i = 0; i < 5; i++) {
        drive.userTrash(drive.userAdd(`x${i}.tex`, projectId))
      }
      const second = adapter(first.checkpoint())
      drive.reset()
      await second.listRemote()
      expect(drive.counts.getFile).toBeUndefined()
      expect(drive.counts.listChildren).toBeUndefined()
      expect(drive.total()).toBe(1)
    })
  })

  describe('feed cases', function () {
    it('drops a trashed folder and its descendants', async function () {
      const first = adapter()
      await first.listRemote()
      drive.userTrash(drive.get(projectId) && [...(await drive.listChildren([projectId]))].find(f => f.name === 'chapters').id)
      const listing = await adapter(first.checkpoint()).listRemote()
      expect(rels(listing)).toEqual(['main.tex'])
    })

    it('drops a folder moved out of the project with its descendants', async function () {
      const first = adapter()
      await first.listRemote()
      const chapters = (await drive.listChildren([projectId])).find(f => f.name === 'chapters')
      drive.userMove(chapters.id, 'root')
      const listing = await adapter(first.checkpoint()).listRemote()
      expect(rels(listing)).toEqual(['main.tex'])
    })

    it('lists a folder moved into the project with its subtree', async function () {
      // The subtree existed before the move, so the feed does not name it
      const books = drive.userAdd('books', 'root', { folder: true })
      const deep = drive.userAdd('deep', books, { folder: true })
      drive.userAdd('ch.tex', deep, { content: 'c' })
      const first = adapter()
      await first.listRemote()
      drive.reset()
      drive.userMove(books, projectId)
      const listing = await adapter(first.checkpoint()).listRemote()
      expect(rels(listing)).toEqual(
        expect.arrayContaining(['books', 'books/deep', 'books/deep/ch.tex'])
      )
      expect(drive.counts.listChildren).toBeGreaterThan(0)
    })

    it('moves a file within the project and keeps its id', async function () {
      const first = adapter()
      const before = (await first.listRemote()).entries.find(([r]) => r === 'main.tex')[1]
      const chapters = (await drive.listChildren([projectId])).find(f => f.name === 'chapters')
      drive.userMove(before.id, chapters.id)
      const listing = await adapter(first.checkpoint()).listRemote()
      expect(paths(listing)['chapters/main.tex'].id).toBe(before.id)
      expect(paths(listing)['main.tex']).toBeUndefined()
    })

    it('skips Google-native files and shortcuts as not_syncable', async function () {
      drive.userAdd('Notes', projectId, { native: true })
      drive.userAdd('Link', projectId, { mimeType: 'application/vnd.google-apps.shortcut' })
      const listing = await adapter().listRemote()
      expect(listing.skipped).toEqual(
        expect.arrayContaining([
          { path: 'Notes', reason: 'not_syncable' },
          { path: 'Link', reason: 'not_syncable' },
        ])
      )
      expect(rels(listing)).not.toContain('Notes')
    })

    it('keeps the mapped file of two same-named files and reports the other', async function () {
      const older = drive.userAdd('dup.tex', projectId, { content: 'a' })
      const newer = drive.userAdd('dup.tex', projectId, { content: 'b' })
      const listing = await adapter({
        pageToken: null,
        entries: [{ id: newer, name: 'dup.tex', parent: projectId, folder: false, md5: null, created: '' }],
      }).listRemote()
      expect(paths(listing)['dup.tex'].id).toBe(newer)
      expect(listing.skipped).toContainEqual({ path: 'dup.tex', reason: 'name_collision' })
      expect(older).not.toBe(newer)
    })

    it('reports names with a slash as invalid and does not list them', async function () {
      drive.userAdd('a/b.tex', projectId, { content: 'x' })
      const listing = await adapter().listRemote()
      expect(rels(listing)).not.toContain('a/b.tex')
      expect(listing.skipped).toContainEqual({ path: 'a/b.tex', reason: 'invalid_name' })
    })

    it('reports folder_missing when the project folder is trashed', async function () {
      const first = adapter()
      await first.listRemote()
      drive.userTrash(projectId)
      expect((await rejectionOf(adapter(first.checkpoint()).listRemote())).code).toBe('folder_missing')
    })

    it('lists again in full when the feed token is rejected', async function () {
      const first = adapter()
      await first.listRemote()
      drive.userAdd('after.tex', projectId)
      drive.expireTokens()
      drive.reset()
      const listing = await adapter(first.checkpoint()).listRemote()
      expect(rels(listing)).toContain('after.tex')
      expect(drive.counts.startPageToken).toBe(1)
      expect(drive.counts.listChildren).toBeGreaterThan(0)
    })

    it('lists again in full when the feed is longer than three pages', async function () {
      const small = createFakeDrive({ pageSize: 2 })
      const pid = small.userAdd('P', 'overleaf', { folder: true })
      const f = small.userAdd('a.tex', pid)
      const first = createGoogleDriveAdapter({ folder: 'Overleaf/P', folderId: pid }, small)
      await first.listRemote()
      for (let i = 0; i < 8; i++) small.userEdit(f, `v${i}`)
      small.reset()
      await createGoogleDriveAdapter(
        { folder: 'Overleaf/P', folderId: pid, checkpoint: first.checkpoint() },
        small
      ).listRemote()
      expect(small.counts.listChanges).toBe(3)
      expect(small.counts.startPageToken).toBe(1)
    })

    it('does not lose a change made while the full listing runs', async function () {
      drive.onceOnListChildren(() => drive.userAdd('late.tex', projectId))
      const first = adapter()
      await first.listRemote()
      const next = await adapter(first.checkpoint()).listRemote()
      expect(rels(next)).toContain('late.tex')
    })
  })

  describe('writes', function () {
    it('creates missing parent folders once for parallel uploads', async function () {
      const a = adapter()
      await a.listRemote()
      drive.reset()
      await Promise.all([
        a.writeRemote('x/y/one.tex', Buffer.from('1'), { expectedVersion: null }),
        a.writeRemote('x/y/two.tex', Buffer.from('2'), { expectedVersion: null }),
      ])
      expect(drive.counts.createFolder).toBe(2)
      expect(drive.counts.createFile).toBe(2)
    })

    it('updates a file with one PATCH and no re-read while the listing is fresh', async function () {
      const a = adapter()
      const main = (await a.listRemote()).entries.find(([r]) => r === 'main.tex')[1]
      drive.reset()
      const written = await a.writeRemote('main.tex', Buffer.from('new'), { expectedVersion: main.version })
      expect(drive.counts.updateFile).toBe(1)
      expect(drive.counts.getFile).toBeUndefined()
      expect(written.version).not.toBe(main.version)
    })

    it('re-reads the checksum when the listing is older than 60 s and refuses a changed file', async function () {
      const a = adapter()
      const main = (await a.listRemote()).entries.find(([r]) => r === 'main.tex')[1]
      const now = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)
      drive.userEdit(main.id, 'someone else')
      drive.reset()
      expect((await rejectionOf(
        a.writeRemote('main.tex', Buffer.from('mine'), { expectedVersion: main.version })
      )).code).toBe('remote_changed')
      expect(drive.counts.getFile).toBe(1)
      expect(drive.counts.updateFile).toBeUndefined()
    })

    it('trashes a deleted file instead of erasing it', async function () {
      const a = adapter()
      const main = (await a.listRemote()).entries.find(([r]) => r === 'main.tex')[1]
      await a.deleteRemote(main.id, { expectedVersion: main.version })
      expect(drive.get(main.id).trashed).toBe(true)
      expect(drive.fileCount()).toBeGreaterThan(0)
    })

    it('trashes a folder only when one call shows it is empty', async function () {
      const a = adapter()
      const listing = await a.listRemote()
      const chapters = listing.entries.find(([r]) => r === 'chapters')[1]
      expect((await rejectionOf(a.deleteRemote(chapters.id, {}))).code).toBe('remote_changed')
      expect(drive.get(chapters.id).trashed).toBe(false)
    })

    it('moves a file to another folder with one PATCH', async function () {
      const a = adapter()
      const main = (await a.listRemote()).entries.find(([r]) => r === 'main.tex')[1]
      drive.reset()
      await a.moveRemote(main.id, 'chapters/main.tex')
      expect(drive.counts.patchFile).toBe(1)
      expect(drive.counts.createFolder).toBeUndefined()
    })

    it('reads back a changed file as remote_changed', async function () {
      const a = adapter()
      const main = (await a.listRemote()).entries.find(([r]) => r === 'main.tex')[1]
      drive.userEdit(main.id, 'other')
      expect((await rejectionOf(a.readRemote(main.id))).code).toBe('remote_changed')
    })

    it('probes a trashed or deleted file as gone', async function () {
      const a = adapter()
      const main = (await a.listRemote()).entries.find(([r]) => r === 'main.tex')[1]
      drive.userTrash(main.id)
      expect(await a.probeRemote(main.id)).toEqual({ state: 'gone', reason: 'trashed' })
      drive.userDelete(main.id)
      expect(await a.probeRemote(main.id)).toEqual({ state: 'gone', reason: 'not_found' })
    })
  })

  describe('folders', function () {
    it('adopts an existing folder with the project name under Overleaf', async function () {
      const result = await createGoogleDriveAdapter({ folder: 'Overleaf/Project' }, drive).ensureFolder()
      expect(result).toEqual({ id: projectId })
    })

    it('creates the project folder when none exists', async function () {
      const a = createGoogleDriveAdapter({ folder: 'Overleaf/Fresh' }, drive)
      const { id } = await a.ensureFolder()
      expect(drive.get(id).name).toBe('Fresh')
      expect(drive.counts.createFolder).toBe(1)
    })

    it('moves a folder already in place without a request', async function () {
      drive.reset()
      const result = await adapter().moveFolder('Overleaf/Project')
      expect(result).toEqual({ status: 'moved', versions: [] })
      expect(drive.counts.patchFile).toBeUndefined()
    })

    it('renames the folder when the name is free', async function () {
      const result = await adapter().moveFolder('Overleaf/Renamed')
      expect(result.status).toBe('moved')
      expect(drive.get(projectId).name).toBe('Renamed')
    })

    it('reports taken when another folder has the new name', async function () {
      drive.userAdd('Other', 'overleaf', { folder: true })
      const result = await adapter().moveFolder('Overleaf/Other')
      expect(result).toEqual({ status: 'taken' })
    })

    it('reports missing when the folder is gone', async function () {
      drive.userDelete(projectId)
      expect(await adapter().moveFolder('Overleaf/X')).toEqual({ status: 'missing' })
    })
  })

  describe('helpers', function () {
    it('splits id lists into queries under the length limit', function () {
      const ids = Array.from({ length: 300 }, (_, i) => `id-${String(i).padStart(12, '0')}`)
      const chunks = chunkIds(ids)
      expect(chunks.flat()).toEqual(ids)
      expect(chunks.length).toBeGreaterThan(1)
      for (const chunk of chunks) {
        expect(chunk.map(id => `'${id}' in parents`).join(' or ').length).toBeLessThanOrEqual(1500)
      }
    })
  })
})
