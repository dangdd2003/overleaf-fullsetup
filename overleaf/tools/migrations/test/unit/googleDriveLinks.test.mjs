import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  accountFor,
  convertDriveProjectState,
  convertFileMap,
  documentBase,
  folderKey,
} from '../../lib/googleDriveLinks.mjs'

const now = new Date('2026-12-26T10:00:00Z')
const OWNER = '65f0000000000000000000a1'
const PROJECT = '65f0000000000000000000b1'

function docEntry(overrides = {}) {
  return {
    driveFileId: 'drive-main',
    md5Checksum: 'md5-main',
    modifiedTime: new Date('2026-12-01T00:00:00Z'),
    rev: 7,
    entityId: '65f0000000000000000000c1',
    entityType: 'doc',
    ...overrides,
  }
}

function state(overrides = {}) {
  return {
    projectId: PROJECT,
    userId: OWNER,
    driveFolderId: 'drive-folder',
    folderName: 'Thesis',
    fileMap: { 'main.tex': docEntry() },
    folderMap: {},
    syncStatus: 'idle',
    lastSyncedAt: new Date('2026-12-20T00:00:00Z'),
    ...overrides,
  }
}

const project = { _id: PROJECT, owner_ref: OWNER, name: 'Thesis' }
const credentials = {
  user_id: OWNER,
  googleUserId: 'google-1',
  googleEmail: 'a@example.com',
}

describe('convertDriveProjectState', () => {
  it('keeps the owner, account, folder and name of a linked project', () => {
    const { link } = convertDriveProjectState({
      state: state(),
      project,
      credentials,
      now,
    })
    assert.equal(link._id, PROJECT)
    assert.equal(link.userId, OWNER)
    assert.equal(link.identity, 'google-1')
    assert.equal(link.folderId, 'drive-folder')
    assert.equal(link.projectName, 'Thesis')
    assert.equal(link.folder, 'Overleaf/Thesis')
    assert.deepEqual(link.folderKeys, ['overleaf/thesis'])
    assert.equal(link.initialized, true)
    assert.equal(link.rootPending, false)
    assert.equal(link.due, now)
  })

  it('does not carry a checkpoint, folder state or a sync time, so the first sync reads everything', () => {
    const { link } = convertDriveProjectState({
      state: state(),
      project,
      credentials,
      now,
    })
    assert.equal(link.checkpoint, null)
    assert.deepEqual(link.folders, [])
    assert.equal('syncedFrom' in link, false)
  })

  it('uses the project name when the old state has no folder name', () => {
    const { link } = convertDriveProjectState({
      state: state({ folderName: undefined }),
      project: { ...project, name: 'Renamed' },
      credentials,
      now,
    })
    assert.equal(link.projectName, 'Renamed')
  })

  it('skips a link that cannot be matched safely, and says why', () => {
    const cases = [
      [{ project: null }, 'project_missing'],
      [
        { project: { ...project, owner_ref: '65f0000000000000000000ff' } },
        'not_owner',
      ],
      [{ state: state({ unlinked: true }) }, 'unlinked'],
      [{ state: state({ driveFolderId: null }) }, 'no_folder'],
      [{ credentials: { user_id: OWNER } }, 'no_identity'],
      [{ credentials: null }, 'no_identity'],
    ]
    for (const [override, reason] of cases) {
      const input = { state: state(), project, credentials, now, ...override }
      assert.deepEqual(convertDriveProjectState(input), { skip: reason })
    }
  })

  it('counts the paths that keep no base', () => {
    const { link, withoutBase } = convertDriveProjectState({
      state: state({
        fileMap: {
          'main.tex': docEntry(),
          'figures/plot.png': docEntry({
            entityType: 'file',
            overleafHash: 'x',
          }),
        },
      }),
      project,
      credentials,
      now,
    })
    assert.equal(withoutBase, 1)
    assert.deepEqual(
      link.files.map(([path]) => path),
      ['main.tex']
    )
  })
})

describe('documentBase', () => {
  it('turns a synced document into the base the new engine compares', () => {
    assert.deepEqual(documentBase(docEntry()), {
      localId: '65f0000000000000000000c1',
      localVersion: '7',
      remoteId: 'drive-main',
      remoteVersion: 'md5-main',
    })
  })

  it('keeps revision zero, which the old engine stored for a document with no known revision', () => {
    assert.equal(documentBase(docEntry({ rev: 0 }))?.localVersion, '0')
  })

  it('gives no base when a value the comparison needs is missing', () => {
    assert.equal(documentBase(docEntry({ rev: null })), null)
    assert.equal(documentBase(docEntry({ rev: '7' })), null)
    assert.equal(documentBase(docEntry({ md5Checksum: undefined })), null)
    assert.equal(documentBase(docEntry({ driveFileId: '' })), null)
    assert.equal(documentBase(docEntry({ entityId: undefined })), null)
    assert.equal(documentBase(null), null)
  })

  it('gives no base to a binary file', () => {
    assert.equal(documentBase(docEntry({ entityType: 'file' })), null)
  })
})

describe('convertFileMap', () => {
  it('normalizes the path the old engine stored', () => {
    const { files, withoutBase } = convertFileMap({
      '/sections\\intro.tex': docEntry(),
    })
    assert.equal(withoutBase, 0)
    assert.deepEqual(
      files.map(([path]) => path),
      ['sections/intro.tex']
    )
  })

  it('returns no files for a project without a file map', () => {
    assert.deepEqual(convertFileMap(undefined), { files: [], withoutBase: 0 })
    assert.deepEqual(convertFileMap({}), { files: [], withoutBase: 0 })
  })
})

describe('folderKey and accountFor', () => {
  it('compares folder names without case', () => {
    assert.equal(folderKey('Overleaf/Thesis'), folderKey('overleaf/THESIS'))
  })

  it('builds the account record of the account check, with no cursor', () => {
    assert.deepEqual(
      accountFor({
        provider: 'google-drive',
        userId: OWNER,
        identity: 'google-1',
        now,
      }),
      {
        _id: `google-drive:${OWNER}`,
        provider: 'google-drive',
        userId: OWNER,
        identity: 'google-1',
        due: now,
      }
    )
  })
})
