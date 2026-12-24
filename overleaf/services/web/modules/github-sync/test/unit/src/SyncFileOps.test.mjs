import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const calls = { upsertDoc: [], upsertFile: [], delete: [] }
let symlinkPaths = new Set()
let folders = []

const editorControllerMock = () => ({
  default: {
    promises: {
      upsertDocWithPath: async (...args) => {
        calls.upsertDoc.push(args)
      },
      upsertFileWithPath: async (...args) => {
        calls.upsertFile.push(args)
      },
      deleteEntityWithPath: async (...args) => {
        calls.delete.push(args)
      },
    },
  },
})

const syncEngineMock = () => ({
  default: {
    promises: {
      getSymlinkPaths: async () => symlinkPaths,
      writeFileFromRepo: async (repoDir, relPath) => ({
        tmpPath: `/tmp/fake/${relPath}`,
        tmpDir: '/tmp/fake',
      }),
    },
  },
})

const projectContentIOMock = () => ({
  default: {
    promises: {
      readProjectTree: async () => [
        { relPath: 'new.tex', sizeBytes: 10, symlinkTarget: null },
        { relPath: 'img.png', sizeBytes: 10, symlinkTarget: null },
        { relPath: 'big.bin', sizeBytes: 60 * 1024 * 1024, symlinkTarget: null },
      ],
    },
  },
})

vi.doMock('../../../../../app/src/Features/Project/ProjectEntityHandler.mjs', () => ({
  default: { promises: { getAllEntities: async () => ({ docs: [], files: [], folders }) } },
}))
vi.doMock('../../../../../app/src/Features/Editor/EditorController.mjs', editorControllerMock)
vi.doMock('../../../../git-sync/app/src/SyncEngine.mjs', syncEngineMock)
vi.doMock('../../../../git-sync/app/src/ProjectContentIO.mjs', projectContentIOMock)

const CTX = { source: 'github', codePrefix: 'github' }

describe('SyncFileOps', function () {
  let SyncFileOps
  let repoDir

  beforeEach(async function () {
    symlinkPaths = new Set()
    calls.upsertDoc.length = 0
    calls.upsertFile.length = 0
    calls.delete.length = 0
    repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghsync-ops-'))
    await fs.writeFile(path.join(repoDir, 'new.tex'), 'line one\nline two\n')
    vi.resetModules()
    vi.doMock('../../../../../app/src/Features/Editor/EditorController.mjs', editorControllerMock)
    vi.doMock('../../../../git-sync/app/src/SyncEngine.mjs', syncEngineMock)
    vi.doMock('../../../../git-sync/app/src/ProjectContentIO.mjs', projectContentIOMock)
    SyncFileOps = (await import('../../../../git-sync/app/src/SyncFileOps.mjs')).default
  })

  it('applies adds as doc or file upserts with source github', async function () {
    const changes = [
      { type: 'A', path: 'new.tex' },
      { type: 'A', path: 'img.png' },
    ]
    const warnings = await SyncFileOps.promises.applyChangeSet('proj1', 'user1', repoDir, changes, CTX)
    expect(warnings).to.deep.equal([])
    expect(calls.upsertDoc).to.have.length(1)
    const [, elPath, lines, source] = calls.upsertDoc[0]
    expect(elPath).to.equal('/new.tex')
    expect(lines).to.deep.equal(['line one', 'line two', ''])
    expect(source).to.equal('github')
    expect(calls.upsertFile).to.have.length(1)
    expect(calls.upsertFile[0][3]).to.equal(null) // linkedFileData
  })

  it('updates any text that Overleaf stores as a doc as a doc', async function () {
    const expected = new Map([
      ['init.lua', { id: 'd1', hash: 'doc:1' }],
      ['notes.xyz', { id: 'd2', hash: 'doc:2' }],
    ])
    const changes = []
    for (const name of ['init.lua', 'notes.xyz', 'new.py', 'data.xyz']) {
      await fs.writeFile(path.join(repoDir, name), 'text\n')
      changes.push({ type: 'M', path: name })
    }
    await SyncFileOps.promises.applyChangeSet('proj1', 'user1', repoDir, changes, { ...CTX, expected })
    expect(calls.upsertDoc.map(c => c[1])).to.deep.equal(['/init.lua', '/notes.xyz', '/new.py'])
    expect(calls.upsertFile.map(c => c[1])).to.deep.equal(['/data.xyz'])
  })

  it('skips a submodule, which is checked out as an empty directory', async function () {
    await fs.mkdir(path.join(repoDir, 'vendor'))
    const changes = [{ type: 'A', path: 'vendor' }, { type: 'A', path: 'new.tex' }]
    const warnings = await SyncFileOps.promises.applyChangeSet('proj1', 'user1', repoDir, changes, CTX)
    expect(warnings).to.deep.equal([{ path: 'vendor', code: 'github_submodule_error' }])
    expect(calls.upsertDoc.map(c => c[1])).to.deep.equal(['/new.tex'])
  })

  it('deletes deepest paths first', async function () {
    const changes = [
      { type: 'D', path: 'a.tex' },
      { type: 'D', path: 'sub/dir/deep/b.tex' },
      { type: 'D', path: 'sub/c.tex' },
    ]
    await SyncFileOps.promises.applyChangeSet('proj1', 'user1', repoDir, changes, CTX)
    expect(calls.delete.map(c => c[1])).to.deep.equal([
      'sub/dir/deep/b.tex',
      'sub/c.tex',
      'a.tex',
    ])
  })

  it('removes the emptied folder that a new file replaces, deepest first', async function () {
    folders = [
      { path: '/', folder: { _id: 'root' } },
      { path: '/new.tex', folder: { _id: 'f1' } },
      { path: '/new.tex/deep', folder: { _id: 'f2' } },
      { path: '/new', folder: { _id: 'f3' } },
    ]
    const changes = [
      { type: 'D', path: 'new.tex/deep/old.tex' },
      { type: 'A', path: 'new.tex' },
    ]
    await SyncFileOps.promises.applyChangeSet('proj1', 'user1', repoDir, changes, CTX)
    folders = []
    expect(calls.delete.slice(1).map(c => [c[1], c[4]])).to.deep.equal([
      ['new.tex/deep', { id: 'f2', hash: 'folder' }],
      ['new.tex', { id: 'f1', hash: 'folder' }],
    ])
    expect(calls.upsertDoc.map(c => c[1])).to.deep.equal(['/new.tex'])
  })

  it('treats renames as delete old path + add new path', async function () {
    await fs.rename(path.join(repoDir, 'new.tex'), path.join(repoDir, 'renamed.tex'))
    const changes = [{ type: 'R', oldPath: 'new.tex', path: 'renamed.tex' }]
    await SyncFileOps.promises.applyChangeSet('proj1', 'user1', repoDir, changes, CTX)
    expect(calls.delete.map(c => c[1])).to.deep.equal(['new.tex'])
    expect(calls.upsertDoc.map(c => c[1])).to.deep.equal(['/renamed.tex'])
  })

  it('collects warnings for excluded entries during import', async function () {
    const warnings = await SyncFileOps.promises.applyImportTree('proj1', 'user1', repoDir, CTX)
    expect(warnings.map(w => w.code)).to.deep.equal(['github_large_files_error'])
  })

  it.each(['applyChangeSet', 'applyImportTree'])(
    '%s skips Git symlinks checked out as regular files',
    async function (method) {
      symlinkPaths.add('new.tex')
      symlinkPaths.add('img.png')
      const changes = [{ type: 'A', path: 'new.tex' }, { type: 'M', path: 'img.png' }]
      const warnings =
        method === 'applyChangeSet'
          ? await SyncFileOps.promises.applyChangeSet('proj1', 'user1', repoDir, changes, CTX)
          : await SyncFileOps.promises.applyImportTree('proj1', 'user1', repoDir, CTX)
      expect(warnings).toContainEqual({ path: 'new.tex', code: 'github_symlink_error' })
      expect(warnings).toContainEqual({ path: 'img.png', code: 'github_symlink_error' })
      expect(calls.upsertDoc).to.have.length(0)
      expect(calls.upsertFile).to.have.length(0)
    }
  )

  it('refuses paths containing an intermediate symlink directory', async function () {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghsync-outside-'))
    try {
      await fs.writeFile(path.join(outsideDir, 'secret.tex'), 'secret data\n')
      await fs.symlink(outsideDir, path.join(repoDir, 'linked-dir'))

      const warnings = await SyncFileOps.promises.applyChangeSet(
        'proj1',
        'user1',
        repoDir,
        [{ type: 'A', path: 'linked-dir/secret.tex' }], CTX
      )

      expect(warnings).to.deep.equal([
        { path: 'linked-dir/secret.tex', code: 'github_symlink_error' },
      ])
      expect(calls.upsertDoc).to.have.length(0)
      expect(calls.upsertFile).to.have.length(0)
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true })
    }
  })
})
