import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCloudProjects } from '../../../app/src/CloudProjects.mjs'

const mocks = vi.hoisted(() => ({ db: {}, owner: 'alice', entries: [], suspended: false, turnedOff: false }))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({ getCollectionInternal: async () => mocks.db }))
vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({ default: { requireLogin: () => () => {} } }))
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({ default: { promises: { getProject: async () => ({ owner_ref: mocks.owner }) } } }))
vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({ default: { promises: { getUser: async () => ({ suspended: mocks.suspended }) } } }))
vi.mock('../../../../admin-user-management/app/src/AdminUserFeatures.mjs', () => ({ isTurnedOff: async (userId, key) => key === 'testSync' && mocks.turnedOff }))
vi.mock('../../../app/src/ProjectAdapter.mjs', () => ({ createProjectAdapter: () => ({ listLocal: () => mocks.entries, readLocal: async () => Buffer.from('text') }) }))

describe('Cloud project routes', () => {
  const projectId = 'a'.repeat(24)
  const routes = {}
  let row, account, cloud, reconnect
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
      async findOne() { return row },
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
    createCloudProjects({ id: 'test', label: 'Test', account, remote: async () => cloud, reconnect }).apply({ get: register, post: register })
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
})
