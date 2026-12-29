import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCloudJobs } from '../../../app/src/CloudJobs.mjs'

const mocks = vi.hoisted(() => ({ owned: [], limit: (req, res, next) => next() }))

vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: () => 'alice' },
}))
vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({
  default: { requireLogin: () => () => {} },
}))
vi.mock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({ RateLimiter: class {} }))
vi.mock('../../../../../app/src/Features/Security/RateLimiterMiddleware.mjs', () => ({
  default: { rateLimit: () => mocks.limit },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: { promises: { findAllUsersProjects: async () => ({ owned: mocks.owned }) } },
}))

// In-memory collection: dotted paths, the operators the job code uses, and the
// partial unique index on one active job per provider, kind and user
function fakeJobs() {
  const docs = []
  const get = (doc, key) => key.split('.').reduce((o, k) => o?.[k], doc)
  const put = (doc, key, value) => {
    const keys = key.split('.')
    let o = doc
    for (const k of keys.slice(0, -1)) o = o[k] ??= {}
    o[keys.at(-1)] = value
  }
  const del = (doc, key) => {
    const keys = key.split('.')
    let o = doc
    for (const k of keys.slice(0, -1)) o = o?.[k]
    if (o) delete o[keys.at(-1)]
  }
  const same = (a, b) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b)
  function match(doc, filter) {
    return Object.entries(filter).every(([key, cond]) => {
      if (key === '$or') return cond.some(f => match(doc, f))
      if (key === '$and') return cond.every(f => match(doc, f))
      const v = get(doc, key)
      if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
        return Object.entries(cond).every(([op, arg]) => {
          if (op === '$exists') return (v !== undefined) === arg
          if (op === '$lt') return v !== undefined && v < arg
          if (op === '$lte') return v !== undefined && v <= arg
          if (op === '$ne') return !same(v, arg)
          throw new Error(`unsupported ${op}`)
        })
      }
      if (cond === null) return v == null
      return same(v, cond)
    })
  }
  const apply = (doc, update) => {
    for (const [k, v] of Object.entries(update.$set || {})) put(doc, k, v)
    for (const k of Object.keys(update.$unset || {})) del(doc, k)
  }
  const dupe = doc =>
    doc.active && docs.some(d => d !== doc && d.active && d.provider === doc.provider && d.kind === doc.kind && d.userId === doc.userId)
  const first = (filter, sort) => {
    let rows = docs.filter(d => match(d, filter))
    if (sort?.createdAt) rows = rows.sort((a, b) => (a.createdAt - b.createdAt) * sort.createdAt)
    return rows[0]
  }
  const copy = d => structuredClone(d)
  return {
    docs,
    async createIndex() {},
    async insertOne(doc) {
      const row = { ...structuredClone(doc), _id: doc._id ?? String(docs.length + 1) }
      if (dupe(row)) throw Object.assign(new Error('dup'), { code: 11000 })
      docs.push(row)
      return { insertedId: row._id }
    },
    async findOne(filter, opts = {}) {
      const hit = first(filter, opts.sort)
      return hit ? copy(hit) : null
    },
    find(filter) {
      const rows = docs.filter(d => match(d, filter)).map(copy)
      return { sort: () => ({ toArray: async () => rows }), toArray: async () => rows }
    },
    async findOneAndUpdate(filter, update, opts = {}) {
      const hit = first(filter, opts.sort)
      if (!hit) return { value: null }
      apply(hit, update)
      return { value: copy(hit) }
    },
    async updateOne(filter, update) {
      const hit = docs.find(d => match(d, filter))
      if (!hit) return { matchedCount: 0 }
      apply(hit, update)
      if (dupe(hit)) throw Object.assign(new Error('dup'), { code: 11000 })
      return { matchedCount: 1 }
    },
    async updateMany(filter, update) {
      const hits = docs.filter(d => match(d, filter))
      hits.forEach(d => apply(d, update))
      return { matchedCount: hits.length }
    },
  }
}

const ALICE = 'alice'
const A = 'a'.repeat(24)
const B = 'b'.repeat(24)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const settle = async (jobs, pred = () => false) => {
  for (let i = 0; i < 200 && !pred(jobs.docs); i++) await sleep(5)
  await sleep(20)
}
const response = () => ({
  code: 200,
  body: undefined,
  status(code) { this.code = code; return this },
  json(body) { this.body = body; return this },
})

describe('cloud jobs', () => {
  let allowed, limited, jobs, links, routes, syncProject, importFolder, runner, linkedRows

  beforeEach(() => {
    jobs = fakeJobs()
    links = fakeJobs()
    allowed = true
    linkedRows = []
    mocks.owned = [{ _id: A, name: 'Thesis' }, { _id: B, name: 'Notes' }]
    routes = {}
    limited = {}
    syncProject = vi.fn(async () => {})
    importFolder = vi.fn(async () => 'p'.repeat(24))
    runner = createCloudJobs({
      provider: 'test',
      jobs: async () => jobs,
      links: async () => links,
      userAccess: async () => ({ allowed, identity: 'one' }),
      openAccount: async () => ({ listProjectFolders: async () => [{ id: 'F1', name: 'Lab' }] }),
      syncProject,
      importFolder,
    })
    runner.apply({
      get: (path, ...h) => { routes[`GET ${path}`] = h.at(-1); limited[`GET ${path}`] = h.includes(mocks.limit) },
      post: (path, ...h) => { routes[`POST ${path}`] = h.at(-1); limited[`POST ${path}`] = h.includes(mocks.limit) },
    })
    runner.start()
    runner.stop()
  })

  const call = async (key, body) => {
    const res = response()
    await routes[key]({ body, user: { _id: ALICE }, session: {} }, res)
    return res
  }
  const syncJob = () => jobs.docs.find(j => j.kind === 'sync')

  it('with no job, the status is { job: null }, not an error', async () => {
    expect((await call('GET /auth/test/bulk-sync')).body).toEqual({ job: null })
    expect((await call('GET /auth/test/import-job')).body).toEqual({ job: null })
  })

  it('a project that fails ends with a code the page can translate, and others with sync_failed', async () => {
    syncProject
      .mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'folder_missing' }))
      .mockRejectedValueOnce(new Error('something unexpected'))
    await call('POST /auth/test/bulk-sync', { projectIds: [A, B] })
    await settle(jobs, d => d.some(j => j.kind === 'sync' && !j.active))
    expect(syncJob().items.map(item => item.error)).toEqual(['folder_missing', 'sync_failed'])
    expect(syncJob().status).toBe('completed')
  })

  it('a sync turned off for the account stops the job, and the project that hit it is failed', async () => {
    syncProject.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'disabled_by_admin', status: 403 }))
    await call('POST /auth/test/bulk-sync', { projectIds: [A, B] })
    await settle(jobs, d => d.some(j => j.kind === 'sync' && !j.active))
    expect(syncJob()).toMatchObject({ status: 'failed', error: 'disabled_by_admin' })
    expect(syncJob().items.map(item => item.status)).toEqual(['failed', 'queued'])
    expect(syncProject).toHaveBeenCalledTimes(1)
  })

  it('a revoked account stops the job with reconnect_required', async () => {
    syncProject.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 401 }))
    await call('POST /auth/test/bulk-sync', { projectIds: [A] })
    await settle(jobs, d => d.some(j => j.kind === 'sync' && !j.active))
    expect(syncJob()).toMatchObject({ status: 'failed', error: 'reconnect_required' })
    expect(syncJob().items[0]).toMatchObject({ status: 'failed', error: 'reconnect_required' })
  })

  it('a provider rate limit pauses the job, keeps the item queued, and the job resumes later', async () => {
    const retryAt = new Date(Date.now() + 60 * 60_000).toISOString()
    syncProject.mockRejectedValueOnce(Object.assign(new Error('slow'), { status: 429, retryAt }))
    await call('POST /auth/test/bulk-sync', { projectIds: [A] })
    await settle(jobs, d => d.some(j => j.kind === 'sync' && j.status === 'paused'))
    expect(syncJob()).toMatchObject({ status: 'paused', active: true })
    expect(syncJob().pausedUntil.toISOString()).toBe(retryAt)
    expect(syncJob().items[0].status).toBe('queued')
    // Still paused: nothing is claimed
    runner.start()
    runner.stop()
    await sleep(20)
    expect(syncProject).toHaveBeenCalledTimes(1)
    // The pause ends: the job continues with the item
    await jobs.updateOne({ _id: syncJob()._id }, { $set: { pausedUntil: new Date(Date.now() - 1000) } })
    runner.start()
    runner.stop()
    await settle(jobs, d => d.some(j => j.kind === 'sync' && !j.active))
    expect(syncJob().status).toBe('completed')
    expect(syncJob().items[0].status).toBe('synced')
  })

  it('a job cancelled while it runs keeps its cancelled status', async () => {
    syncProject.mockImplementationOnce(async () => {
      await call('POST /auth/test/bulk-sync/cancel')
    })
    await call('POST /auth/test/bulk-sync', { projectIds: [A] })
    await settle(jobs, d => d.some(j => j.kind === 'sync' && !j.active))
    expect(syncJob().status).toBe('cancelled')
  })

  it('a second sync job for the same user is refused while one is active', async () => {
    syncProject.mockImplementation(() => new Promise(() => {}))
    await call('POST /auth/test/bulk-sync', { projectIds: [A] })
    const second = await call('POST /auth/test/bulk-sync', { projectIds: [B] })
    expect(second.code).toBe(409)
    expect(second.body.code).toBe('already_running')
  })

  it('a linked account starts one sync of its owned projects, leaving out unlinked, archived and trashed ones', async () => {
    linkedRows.push({ _id: B, unlinked: true })
    links.docs.push({ _id: B, unlinked: true, userId: ALICE })
    mocks.owned = [
      { _id: A, name: 'Thesis' },
      { _id: B, name: 'Notes' },
      { _id: 'c'.repeat(24), name: 'Old', archived: [ALICE] },
      { _id: 'd'.repeat(24), name: 'Bin', trashed: [ALICE] },
    ]
    await runner.startOwnedSync(ALICE)
    await settle(jobs, d => d.some(j => j.kind === 'sync' && !j.active))
    expect(syncJob().items.map(item => item.id)).toEqual([A])
  })

  it('only an explicit bulk sync may revive an unlinked project', async () => {
    await runner.startOwnedSync(ALICE)
    await settle(jobs, d => d.some(j => j.kind === 'sync' && !j.active))
    expect(syncProject).toHaveBeenCalledWith(A, ALICE, expect.objectContaining({ manual: true, revive: false }))
    syncProject.mockClear()
    const res = await call('POST /auth/test/bulk-sync', { projectIds: [B] })
    expect(res.code).toBe(202)
    await settle(jobs, d => d.filter(j => j.kind === 'sync' && !j.active).length === 2)
    expect(syncProject).toHaveBeenCalledWith(B, ALICE, expect.objectContaining({ revive: true }))
  })

  it('without access, no route lists cloud folders or starts a job', async () => {
    allowed = false
    for (const [route, body] of [
      ['GET /auth/test/import-folders'],
      ['POST /auth/test/import-job', { folderIds: ['F1'] }],
      ['POST /auth/test/bulk-sync', { projectIds: [A] }],
    ]) {
      const res = await call(route, body)
      expect(res.code).toBe(403)
      expect(res.body.code).toBe('disabled_by_admin')
    }
    expect(jobs.docs).toEqual([])
    allowed = true
    const res = await call('GET /auth/test/import-folders')
    expect(res.body.folders.map(folder => folder.folderId)).toEqual(['F1'])
  })

  it('the routes that call the provider are rate limited', () => {
    expect(limited['GET /auth/test/import-folders']).toBe(true)
    expect(limited['POST /auth/test/bulk-sync']).toBe(true)
    expect(limited['POST /auth/test/import-job']).toBe(true)
    expect(limited['GET /auth/test/bulk-sync']).toBe(false)
  })

  it('an import with a folder already in the cloud is a job of its own', async () => {
    const res = await call('POST /auth/test/import-job', { folderIds: ['F1'] })
    expect(res.code).toBe(202)
    await settle(jobs, d => d.some(j => j.kind === 'import' && !j.active))
    expect(importFolder).toHaveBeenCalledWith(ALICE, 'one', { id: 'F1', name: 'Lab' }, expect.anything())
  })
})
