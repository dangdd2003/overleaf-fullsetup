import { beforeEach, describe, expect, it, vi } from 'vitest'
import Errors from '../../../../../app/src/Features/Errors/Errors.js'
import { createCloudProjects } from '../../../app/src/CloudProjects.mjs'

const mocks = vi.hoisted(() => ({ db: {}, owner: 'alice', entries: [], suspended: false, turnedOff: false, getDoc: null }))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({ getCollectionInternal: async () => mocks.db }))
vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({ default: { requireLogin: () => () => {} } }))
vi.mock('../../../../../app/src/Features/Docstore/DocstoreManager.mjs', () => ({ default: { promises: { getDoc: (...args) => mocks.getDoc(...args) } } }))
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({ default: { promises: { getProject: async () => ({ owner_ref: mocks.owner }) } } }))
vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({ default: { promises: { getUser: async () => ({ suspended: mocks.suspended, featuresOverrides: 'overrides' }) } } }))
vi.mock('../../../../admin-user-management/app/src/AdminUserFeatures.mjs', () => ({ isTurnedOff: async (userId, key) => key === 'testSync' && mocks.turnedOff }))
vi.mock('../../../app/src/ProjectAdapter.mjs', () => ({ createProjectAdapter: () => ({ listLocal: () => mocks.entries, readLocal: async () => Buffer.from('text') }) }))

describe('Cloud project routes', () => {
  const projectId = 'a'.repeat(24)
  const routes = {}
  let row, account, cloud, reconnect, projects
  function register(path, login, handler) { routes[path.split('/').pop()] = handler }
  async function call(action) {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this }, json(value) { this.body = value } }
    await routes[action]({ params: { projectId }, user: { _id: 'alice' } }, res)
    return res
  }
  beforeEach(() => {
    row = null
    mocks.owner = 'alice'
    mocks.suspended = false
    mocks.turnedOff = false
    mocks.entries = [['main.tex', { id: 'doc', kind: 'doc', version: '1' }]]
    mocks.db = {
      findOne: vi.fn(async () => row),
      async findOneAndUpdate(filter, update) {
        if (!row || (row.token && row.expires > new Date())) return null
        Object.assign(row, update.$set)
        return structuredClone(row)
      },
      async updateOne(filter, update) {
        if (update.$setOnInsert && !row) row = { ...filter, ...update.$setOnInsert }
        if (!row || (filter.token && filter.token !== row.token)) return { matchedCount: 0 }
        Object.assign(row, update.$set)
        for (const key of Object.keys(update.$unset || {})) delete row[key]
        return { matchedCount: 1 }
      },
      async deleteOne() { row = null; return { deletedCount: 1 } },
    }
    account = { identity: async () => 'one', hasAccess: async () => true }
    cloud = {
      ensureFolder: vi.fn(),
      listRemote: async () => ({ entries: [], complete: true }),
      writeRemote: vi.fn(async () => ({ id: 'file', version: 'rev' })),
      checkpoint: () => ({ cursor: 'next' }),
    }
    reconnect = vi.fn()
    mocks.getDoc = vi.fn(async () => ({ rev: 1 }))
    projects = createCloudProjects({ id: 'test', label: 'Test', account, remote: async () => cloud, reconnect })
    projects.apply({ get: register, post: register })
  })
  it('starts only on request and persists the sync base and cursor', async () => {
    expect((await call('status')).body.canSync).toBe(true)
    expect(row).toBeNull()
    expect((await call('sync')).statusCode).toBe(200)
    expect(row.files).toEqual([['main.tex', { localId: 'doc', localVersion: '1', remoteId: 'file', remoteVersion: 'rev' }]])
    expect(row.checkpoint.cursor).toBe('next')
    expect(row.token).toBeUndefined()
    await call('unlink')
    expect(row).toBeNull()
  })
  it('reports when an admin turned the integration off for the account', async () => {
    expect((await call('status')).body).not.toHaveProperty('turnedOff')
    mocks.turnedOff = true
    expect((await call('status')).body.turnedOff).toBe(true)
  })
  it('passes the user already read to the access check and leaves file lists out of the status read', async () => {
    account.hasAccess = vi.fn(async () => true)
    await call('status')
    expect(account.hasAccess).toHaveBeenCalledWith('alice', { suspended: false, featuresOverrides: 'overrides' })
    expect(mocks.db.findOne).toHaveBeenCalledWith({ _id: projectId }, { projection: { files: 0, folders: 0, checkpoint: 0 } })
  })
  it('keeps the results of an incomplete sync but not its cursor', async () => {
    await call('sync')
    const { lastSyncedAt } = row
    cloud.listRemote = async () => ({ entries: [], complete: false })
    cloud.checkpoint = () => ({ cursor: 'later' })
    expect((await call('sync')).statusCode).toBe(502)
    expect(row.warnings.map(w => w.code)).toContain('listing_incomplete')
    expect(row.conflicts).toEqual([])
    expect(row.folders).toBeDefined()
    expect(row.checkpoint.cursor).toBe('next')
    expect(row.lastSyncedAt).toEqual(lastSyncedAt)
    expect(row.lastError.code).toBe('sync_failed')
    expect(row.token).toBeUndefined()
  })
  it('refuses a second sync while one holds the lease', async () => {
    row = { _id: projectId, userId: 'alice', identity: 'one', token: 'other', expires: new Date(Date.now() - 1) }
    expect((await call('sync')).statusCode).toBe(200)
    row.token = 'other'
    row.expires = new Date(Date.now() + 60_000)
    expect((await call('sync')).statusCode).toBe(409)
    expect(row.token).toBe('other')
  })
  it('stops syncing for a suspended account', async () => {
    mocks.suspended = true
    expect((await call('sync')).statusCode).toBe(403)
    expect(cloud.ensureFolder).not.toHaveBeenCalled()
  })
  it('refuses a transferred project or a denied account before creating a folder', async () => {
    mocks.owner = 'bob'
    expect((await call('sync')).statusCode).toBe(403)
    mocks.owner = 'alice'
    account.hasAccess = async () => false
    expect((await call('sync')).statusCode).toBe(403)
    expect(cloud.ensureFolder).not.toHaveBeenCalled()
  })
  it('drops a link left by a previous owner, so the new owner can link their own', async () => {
    row = { _id: projectId, userId: 'bob', identity: 'two', folder: 'bobs-folder', conflicts: [{ path: 'a' }] }
    const { body } = await call('status')
    expect(row).toBeNull()
    expect(body).toMatchObject({ canSync: true, reconnectRequired: false })
    expect(body.folder).toBeUndefined()
    expect(body.conflicts).toBeUndefined()
    expect((await call('sync')).statusCode).toBe(200)
    expect(row.userId).toBe('alice')
  })
  it('does not reuse a link with different credentials', async () => {
    await call('sync')
    account.identity = async () => 'two'
    expect((await call('status')).body.canSync).toBe(false)
    expect((await call('sync')).statusCode).toBe(409)
    expect(cloud.writeRemote).toHaveBeenCalledTimes(1)
  })
  it('pauses on a revoked grant during upload and releases the lock without advancing', async () => {
    cloud.writeRemote.mockRejectedValueOnce(Object.assign(new Error(), { status: 401 }))
    expect((await call('sync')).statusCode).toBe(401)
    expect(reconnect).toHaveBeenCalledWith('alice')
    expect(row.checkpoint).toBeUndefined()
    expect(row.token).toBeUndefined()
  })

  describe('checkChanges', () => {
    const edited = (docIds, changedAt = null) => projects.checkChanges(projectId, { docIds, changedAt })
    const queued = () => row.due <= new Date()
    beforeEach(async () => {
      await call('sync')
      expect(queued()).toBe(false)
    })
    it('queues a sync for a document edited since the last sync', async () => {
      mocks.getDoc.mockResolvedValue({ rev: 2 })
      expect(await edited(['doc'])).toBeUndefined()
      expect(mocks.getDoc).toHaveBeenCalledWith(projectId, 'doc')
      expect(queued()).toBe(true)
    })
    it('ignores a document at the synced revision, such as one the sync wrote', async () => {
      await edited(['doc'])
      expect(queued()).toBe(false)
    })
    it('queues a sync for a new or a removed document', async () => {
      await edited(['other'])
      expect(queued()).toBe(true)
      row.due = new Date(Date.now() + 60_000)
      mocks.getDoc.mockRejectedValue(new Errors.NotFoundError('gone'))
      await edited(['doc'])
      expect(queued()).toBe(true)
    })
    it('queues a sync for a file change made after the last sync began only', async () => {
      await edited([], new Date(row.syncedFrom.getTime() - 1))
      expect(queued()).toBe(false)
      await edited([], new Date(row.syncedFrom.getTime() + 1))
      expect(queued()).toBe(true)
    })
    it('asks to wait while a sync holds the lease', async () => {
      row.expires = new Date(Date.now() + 60_000)
      expect(await edited(['other'])).toBe('busy')
      expect(queued()).toBe(false)
    })
    it('writes nothing when a sync is queued already', async () => {
      const due = (row.due = new Date(Date.now() - 1000))
      await edited(['other'])
      expect(row.due).toBe(due)
    })
    it('leaves a rate-limited or disconnected provider to the regular poll', async () => {
      row.lastError = { code: 'rate_limited', retryAt: new Date(Date.now() + 60_000).toISOString() }
      await edited(['other'])
      row.lastError = { code: 'reconnect_required' }
      await edited(['other'])
      expect(queued()).toBe(false)
    })
    it('costs one read for a project that is not linked', async () => {
      row = null
      mocks.db.findOne.mockClear()
      expect(await edited(['doc'])).toBe('unlinked')
      expect(mocks.db.findOne).toHaveBeenCalledTimes(1)
      expect(mocks.getDoc).not.toHaveBeenCalled()
    })
  })
})
