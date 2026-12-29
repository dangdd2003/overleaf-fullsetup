import { beforeEach, describe, expect, it, vi } from 'vitest'
import Errors from '../../../../../app/src/Features/Errors/Errors.js'
import { createCloudProjects } from '../../../app/src/CloudProjects.mjs'
import { backoffMs, localPending, saveThreshold } from '../../../app/src/CloudRun.mjs'

// In-memory collections with the operators the engine uses
const mocks = vi.hoisted(() => ({
  collections: {},
  owner: 'alice',
  name: 'Thesis',
  suspended: false,
  turnedOff: false,
  allowed: true,
  enabled: true,
  identity: 'one',
  owned: [],
  missing: [],
  limits: [],
  cloud: null,
  account: null,
  createBlank: null,
  deleteProject: null,
}))

function value(doc, key) {
  return key.split('.').reduce((o, k) => o?.[k], doc)
}
const plain = x => (x && typeof x === 'object' && 's' in x ? x.s : x)
const same = (a, b) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : plain(a) === plain(b))
function matches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some(f => matches(doc, f))
    const v = value(doc, key)
    if (cond === null) return v == null
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      return Object.entries(cond).every(([op, arg]) => {
        switch (op) {
          case '$lte': return v !== undefined && v <= arg
          case '$lt': return v !== undefined && v < arg
          case '$gt': return v !== undefined && v > arg
          case '$ne': return arg === null ? v != null : !same(v, arg)
          case '$in': return arg.some(x => same(v, x))
          case '$nin': return !arg.some(x => same(v, x))
          case '$exists': return (v !== undefined) === arg
          case '$type': return typeof v === arg
          default: throw new Error(`unsupported ${op}`)
        }
      })
    }
    // An array field matches one of its values, as in MongoDB
    if (Array.isArray(v) && !Array.isArray(cond)) return v.some(x => same(x, cond))
    return same(v, cond)
  })
}
function apply(doc, update) {
  for (const [k, v] of Object.entries(update.$set || {})) doc[k] = v
  for (const k of Object.keys(update.$unset || {})) delete doc[k]
  for (const [k, v] of Object.entries(update.$min || {})) if (doc[k] === undefined || v < doc[k]) doc[k] = v
  for (const [k, { $each, $slice }] of Object.entries(update.$push || {})) doc[k] = [...(doc[k] || []), ...$each].slice($slice)
}
function fakeCollection(unique = []) {
  const docs = []
  // An array field (folderKeys) clashes when any of its values is in the other row
  const eq = (a, b) => (Array.isArray(a) && Array.isArray(b) ? a.some(x => b.includes(x)) : same(a, b))
  const dupe = doc => unique.some(keys => keys.every(k => doc[k] !== undefined) && docs.some(d => d !== doc && keys.every(x => eq(d[x], doc[x]))))
  const find = (filter = {}) => docs.filter(d => matches(d, filter))
  const clone = d => structuredClone(d)
  return {
    docs,
    async findOne(filter, opts) { return find(filter)[0] ? clone(find(filter)[0]) : null },
    find(filter) {
      const rows = find(filter)
      return {
        sort: () => ({ limit: () => ({ toArray: async () => rows.map(clone) }) }),
        limit: () => ({ toArray: async () => rows.map(clone) }),
        toArray: async () => rows.map(clone),
      }
    },
    async insertOne(doc) {
      if (dupe(doc)) throw Object.assign(new Error('dup'), { code: 11000 })
      docs.push(clone(doc))
      return { insertedId: doc._id }
    },
    async updateOne(filter, update = {}, opts = {}) {
      const hit = find(filter)[0]
      if (!hit) {
        if (!opts.upsert) return { matchedCount: 0 }
        const doc = { ...Object.fromEntries(Object.entries(filter).filter(([, v]) => typeof v !== 'object' || v instanceof Date)) }
        apply(doc, { ...update, $set: { ...update.$set } })
        Object.assign(doc, update.$setOnInsert || {})
        if (dupe(doc)) throw Object.assign(new Error('dup'), { code: 11000 })
        docs.push(doc)
        return { matchedCount: 0, upsertedCount: 1 }
      }
      apply(hit, update)
      if (dupe(hit)) throw Object.assign(new Error('dup'), { code: 11000 })
      return { matchedCount: 1 }
    },
    async updateMany(filter, update) {
      const hits = find(filter)
      hits.forEach(d => apply(d, update))
      return { matchedCount: hits.length }
    },
    async findOneAndUpdate(filter, update) {
      const hit = find(filter)[0]
      if (!hit) return { value: null }
      apply(hit, update)
      return { value: clone(hit) }
    },
    async deleteOne(filter) {
      const i = docs.findIndex(d => matches(d, filter))
      if (i >= 0) docs.splice(i, 1)
      return { deletedCount: i >= 0 ? 1 : 0 }
    },
    async deleteMany(filter) {
      for (let i = docs.length - 1; i >= 0; i--) if (matches(docs[i], filter)) docs.splice(i, 1)
      return { deletedCount: 0 }
    },
    async createIndex() {},
  }
}

vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  getCollectionInternal: async name => mocks.collections[name],
  ObjectId: class {
    constructor(s) { this.s = s }
    static isValid(s) { return /^[a-f0-9]{24}$/.test(String(s)) }
  },
}))
vi.mock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({
  RateLimiter: class {
    constructor(name, opts) { this.name = name; this.opts = opts }
  },
}))
vi.mock('../../../../../app/src/Features/Security/RateLimiterMiddleware.mjs', () => ({
  default: {
    rateLimit: limiter => {
      mocks.limits.push(limiter)
      return (req, res, next) => next()
    },
  },
}))
vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({ default: { requireLogin: () => () => {} } }))
vi.mock('../../../../../app/src/Features/Authorization/AuthorizationManager.mjs', () => ({
  default: {
    promises: {
      canUserReadProject: async (userId, projectId) => {
        if (projectId === 'f'.repeat(24)) {
          throw new Errors.NotFoundError('no project')
        }
        return userId !== 'mallory'
      },
    },
  },
}))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({ default: { getLoggedInUserId: () => 'alice' } }))
vi.mock('../../../../../app/src/Features/Docstore/DocstoreManager.mjs', () => ({ default: { promises: { getDoc: async () => ({ rev: 1 }) } } }))
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: {
    promises: {
      getProject: async id => (mocks.missing.includes(String(id)) ? null : { owner_ref: mocks.owner, name: mocks.name }),
      findAllUsersProjects: async () => ({ owned: mocks.owned }),
    },
  },
}))
vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({ default: { promises: { getUser: async () => ({ suspended: mocks.suspended }) } } }))
vi.mock('../../../../admin-user-management/app/src/AdminUserFeatures.mjs', () => ({ isTurnedOff: async () => mocks.turnedOff }))
vi.mock('../../../../../app/src/Features/Project/ProjectRootDocManager.mjs', () => ({ default: { promises: { setRootDocAutomatically: async () => {} } } }))
vi.mock('../../../../../app/src/Features/Project/ProjectDetailsHandler.mjs', () => ({ default: { promises: { generateUniqueName: async (_, name) => name }, fixProjectName: name => name } }))
vi.mock('../../../../../app/src/Features/Project/ProjectCreationHandler.mjs', () => ({ default: { promises: { createBlankProject: (...args) => mocks.createBlank(...args) } } }))
vi.mock('../../../../../app/src/Features/Project/ProjectDeleter.mjs', () => ({ default: { promises: { deleteProject: (...args) => mocks.deleteProject(...args) } } }))
vi.mock('../../../app/src/ProjectAdapter.mjs', () => ({
  createProjectAdapter: () => ({
    listLocal: async () => new Map([['main.tex', { id: 'd1', version: '0', kind: 'doc' }]]),
    readLocal: async () => Buffer.from('text'),
    writeLocal: async (path) => ({ id: 'd1', version: '1' }),
    deleteLocal: async () => {},
    moveLocal: async () => ({ id: 'd1', version: '0' }),
  }),
}))

const PAST = new Date(Date.now() - 60_000)
const ACCOUNT_ID = 'test:alice'

describe('cloud projects', () => {
  let links, accounts, projects, cloud, adapter, linkRow

  beforeEach(() => {
    links = fakeCollection([['identity', 'folderId'], ['identity', 'folderKeys']])
    accounts = fakeCollection()
    mocks.collections = { testLinks: links, cloudSyncAccounts: accounts, cloudSyncJobs: fakeCollection(), projects: fakeCollection() }
    mocks.owner = 'alice'
    mocks.name = 'Thesis'
    mocks.suspended = false
    mocks.turnedOff = false
    mocks.allowed = true
    mocks.enabled = true
    mocks.identity = 'one'
    mocks.owned = []
    mocks.missing = []
    mocks.limits = []
    linkRow = {
      _id: 'a'.repeat(24),
      userId: 'alice',
      identity: 'one',
      folder: 'Overleaf/Thesis',
      folderId: 'F1',
      folderKeys: ['overleaf/thesis'],
      projectName: 'Thesis',
      initialized: true,
      syncedFrom: new Date(Date.now() - 120_000),
      files: [['main.tex', { localId: 'd1', localVersion: '0', remoteId: 'R1', remoteVersion: 'v1' }]],
      folders: [],
      checkpoint: {},
    }
    links.docs.push(structuredClone(linkRow))
    accounts.docs.push({ _id: ACCOUNT_ID, provider: 'test', userId: 'alice', identity: 'one', cursor: 'c0', due: PAST })
    cloud = {
      listRemote: vi.fn(async () => ({ complete: true, entries: new Map([['main.tex', { id: 'R1', version: 'v1', kind: 'file' }]]) })),
      readRemote: vi.fn(async () => Buffer.from('remote')),
      writeRemote: vi.fn(async () => ({ id: 'R1', version: 'v2' })),
      deleteRemote: vi.fn(),
      probeRemote: vi.fn(async () => ({ state: 'present' })),
      containerAccessible: vi.fn(async () => true),
      ensureFolder: vi.fn(async () => ({ id: 'F1' })),
      checkpoint: () => ({ cursor: 'next' }),
    }
    adapter = {
      checkAccount: vi.fn(async () => ({ cursor: 'c1', changes: new Map(), moved: [], newFolders: [] })),
      listProjectFolders: vi.fn(async () => []),
    }
    mocks.createBlank = vi.fn(async () => ({ _id: 'b'.repeat(24) }))
    mocks.deleteProject = vi.fn(async () => {})
    mocks.linked = true
    projects = createCloudProjects({
      id: 'test',
      label: 'Test',
      links: 'testLinks',
      feature: 'testSync',
      root: 'Overleaf',
      folderUrl: (identity, folder) => `https://${identity}.example/${folder}`,
      account: {
        hasAccess: async () => mocks.allowed,
        identity: async () => mocks.identity,
        isLinked: async () => mocks.linked,
      },
      remote: vi.fn(async () => cloud),
      openAccount: vi.fn(async () => adapter),
      reconnect: vi.fn(),
      isEnabled: () => mocks.enabled,
    })
  })

  const row = () => links.docs.find(d => d._id === linkRow._id)
  const account = () => accounts.docs.find(d => d._id === ACCOUNT_ID)

  describe('the list for the sync management page', () => {
    const list = () => projects.hooks.listSyncedProjects('alice')

    it('shows each project with its folder, link and state, without asking the provider', async () => {
      Object.assign(row(), { lastSyncedAt: PAST, conflicts: [{}], warnings: [{}, {}] })
      expect(await list()).toEqual([
        {
          provider: 'test',
          projectId: linkRow._id,
          folder: 'Overleaf/Thesis',
          canSync: true,
          state: 'up_to_date',
          error: undefined,
          lastSyncedAt: PAST,
          conflicts: 1,
          skipped: 2,
          url: 'https://one.example/Overleaf/Thesis',
        },
      ])
      row().due = PAST
      expect((await list())[0].state).toBe('syncing')
      expect(adapter.checkAccount).not.toHaveBeenCalled()
      expect(cloud.listRemote).not.toHaveBeenCalled()
    })

    it('says why a project does not sync', async () => {
      row().lastError = { code: 'folder_missing' }
      const [missing] = await list()
      expect(missing).toMatchObject({ state: 'failed', error: { code: 'folder_missing' }, canSync: true })
      expect(missing.url).toBeUndefined()
      mocks.identity = null
      expect((await list())[0]).toMatchObject({ state: 'failed', error: { code: 'reconnect_required' }, canSync: false })
      mocks.allowed = false
      expect((await list())[0]).toMatchObject({ error: { code: 'disabled_by_admin' }, canSync: false })
    })

    it('is empty after the account was unlinked on purpose, and keeps the links', async () => {
      mocks.identity = null
      mocks.linked = false
      expect(await list()).toEqual([])
      expect(row()).toBeDefined()
    })

    it('keeps a stopped project in the list, and is empty for others or when the service is off', async () => {
      row().unlinked = true
      expect(await list()).toEqual([
        { provider: 'test', projectId: linkRow._id, folder: 'Overleaf/Thesis', canSync: true, state: 'stopped' },
      ])
      expect(await projects.hooks.listSyncedProjects('bob')).toEqual([])
      mocks.turnedOff = true
      expect(await list()).toEqual([])
      mocks.turnedOff = false
      mocks.enabled = false
      expect(await list()).toEqual([])
    })
  })

  describe('account checks', () => {
    it('an idle account costs one check request, whatever the number of projects', async () => {
      await projects.pollNow()
      expect(adapter.checkAccount).toHaveBeenCalledTimes(1)
      expect(cloud.listRemote).not.toHaveBeenCalled()
      expect(account().cursor).toBe('c1')
      expect(account().due.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000)
    })

    it('a remote edit costs one check, one listing and one download, and then the project is not due', async () => {
      adapter.checkAccount.mockResolvedValue({ cursor: 'c1', changes: new Map([[linkRow._id, [{ remoteId: 'R1', version: 'v9' }]]]), moved: [], newFolders: [] })
      cloud.listRemote.mockResolvedValue({ complete: true, entries: new Map([['main.tex', { id: 'R1', version: 'v9', kind: 'file' }]]) })
      await projects.pollNow()
      expect(adapter.checkAccount).toHaveBeenCalledTimes(1)
      expect(cloud.listRemote).toHaveBeenCalledTimes(1)
      expect(cloud.readRemote).toHaveBeenCalledTimes(1)
      expect(row().due).toBeUndefined()
    })

    it('drops an own upload seen again by the check: no sync, no request', async () => {
      adapter.checkAccount.mockResolvedValue({ cursor: 'c1', changes: new Map([[linkRow._id, [{ remoteId: 'R1', version: 'v1' }]]]), moved: [], newFolders: [] })
      await projects.pollNow()
      expect(cloud.listRemote).not.toHaveBeenCalled()
      expect(row().due).toBeUndefined()
    })

    it('an unknown change makes the project due, and an empty list makes nothing due', async () => {
      adapter.checkAccount.mockResolvedValue({ cursor: 'c1', changes: new Map([[linkRow._id, null]]), moved: [], newFolders: [] })
      await projects.pollNow()
      expect(cloud.listRemote).toHaveBeenCalledTimes(1)
      expect(row().due).toBeUndefined()
    })

    it('follows a folder moved in the cloud through nextFolder, claiming both folders until the run moves the state', async () => {
      adapter.checkAccount.mockResolvedValue({ cursor: 'c1', changes: new Map(), moved: [{ projectId: linkRow._id, folder: 'Overleaf/Moved', folderId: 'F1' }], newFolders: [] })
      cloud.moveFolder = vi.fn(async () => ({ status: 'moved', versions: [] }))
      await projects.pollNow()
      expect(cloud.moveFolder).toHaveBeenCalledWith('Overleaf/Moved', { resume: true })
      expect(row().folder).toBe('Overleaf/Moved')
      expect(row().nextFolder).toBeNull()
      expect(row().folderKeys).toEqual(['overleaf/moved'])
      // The cloud name the user chose is not changed back to the project name
      expect(cloud.moveFolder).toHaveBeenCalledTimes(1)
    })

    it('a new top-level folder becomes one project, created once', async () => {
      mocks.name = 'Lab'
      cloud.ensureFolder.mockResolvedValue({ id: 'F9' })
      adapter.checkAccount.mockResolvedValue({ cursor: 'c1', changes: new Map(), moved: [], newFolders: [{ id: 'F9', name: 'Lab' }] })
      await projects.pollNow()
      await projects.pollNow()
      expect(mocks.createBlank).toHaveBeenCalledTimes(1)
      const made = links.docs.find(d => d._id === 'b'.repeat(24))
      expect(made.projectName).toBe('Lab')
      expect(made.folder).toBe('Overleaf/Lab')
      // The first sync made the root document automatically
      expect(made.rootPending).toBe(false)
    })

    it('a blank project whose link lost the race is deleted, and the winner is used', async () => {
      adapter.checkAccount.mockResolvedValue({ cursor: 'c1', changes: new Map(), moved: [], newFolders: [{ id: 'F9', name: 'Lab' }] })
      mocks.createBlank.mockImplementation(async () => {
        links.docs.push({ _id: 'w'.repeat(24), identity: 'one', folderId: 'F9', userId: 'alice' })
        return { _id: 'b'.repeat(24) }
      })
      await projects.pollNow()
      expect(mocks.deleteProject).toHaveBeenCalledWith('b'.repeat(24))
      expect(links.docs.filter(d => d.folderId === 'F9')).toHaveLength(1)
    })
  })

  describe('scheduling', () => {
    it('a successful sync clears due, unless an edit made it due again during the run', async () => {
      const entries = new Map([['main.tex', { id: 'R1', version: 'v1', kind: 'file' }]])
      cloud.listRemote.mockImplementationOnce(async () => {
        await new Promise(resolve => setTimeout(resolve, 5))
        await projects.modified(linkRow._id)
        return { complete: true, entries }
      })
      await projects.modified(linkRow._id)
      await projects.pollNow()
      // The edit made during the run was kept due, and the next pass synced it
      expect(cloud.listRemote).toHaveBeenCalledTimes(2)
      expect(row().due).toBeUndefined()
    })

    it('a failed sync backs off, doubling up to an hour', async () => {
      cloud.listRemote.mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }))
      await projects.modified(linkRow._id)
      await projects.pollNow()
      expect(row().failures).toBe(1)
      expect(row().due.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000)
      expect(backoffMs(1)).toBe(5 * 60_000)
      expect(backoffMs(2)).toBe(10 * 60_000)
      expect(backoffMs(9)).toBe(60 * 60_000)
    })

    it('a folder that needs the user is not retried by the timer', async () => {
      cloud.listRemote.mockRejectedValue(Object.assign(new Error('gone'), { code: 'folder_missing', status: 409 }))
      await projects.modified(linkRow._id)
      await projects.pollNow()
      expect(row().lastError.code).toBe('folder_missing')
      expect(row().due).toBeUndefined()
    })

    it('unlinking the account leaves no project due', async () => {
      links.docs[0].due = new Date()
      await projects.accountUnlinked('alice')
      expect(row().due).toBeUndefined()
    })

    it('relinking the account makes its rows due again', async () => {
      links.docs[0].due = undefined
      links.docs[0].lastError = { code: 'reconnect_required' }
      await projects.accountLinked('alice')
      expect(row().due).toBeInstanceOf(Date)
    })

    it('an edit does not bypass a provider retry time or a wait for the user', async () => {
      const retryAt = new Date(Date.now() + 30 * 60_000)
      links.docs[0].lastError = { code: 'rate_limited', retryAt: retryAt.toISOString() }
      links.docs[0].due = retryAt
      await projects.modified(linkRow._id)
      expect(row().due.getTime()).toBe(retryAt.getTime())
      expect(row().localEditAt).toBeInstanceOf(Date)
      links.docs[0].lastError = { code: 'reconnect_required' }
      links.docs[0].due = undefined
      await projects.modified(linkRow._id)
      expect(row().due).toBeUndefined()
      expect(row().localEditAt).toBeInstanceOf(Date)
    })

    it('the per-path state is saved less often as the project grows, and a crash loses a bounded part', () => {
      expect(saveThreshold(10)).toBe(25)
      expect(saveThreshold(5000)).toBe(500)
    })

    it('a local edit is never skipped: it is recorded as pending', async () => {
      await projects.modified(linkRow._id)
      expect(row().localEditAt).toBeInstanceOf(Date)
      expect(localPending(row())).toBe(true)
    })

    it('with only remote changes, the project is read only when it has local edits', async () => {
      adapter.checkAccount.mockResolvedValue({ cursor: 'c1', changes: new Map([[linkRow._id, null]]), moved: [], newFolders: [] })
      cloud.listRemote.mockResolvedValue({ complete: true, entries: new Map([['main.tex', { id: 'R1', version: 'v1', kind: 'file' }]]) })
      await projects.pollNow()
      expect(cloud.listRemote).toHaveBeenCalledTimes(1)
      expect(cloud.readRemote).not.toHaveBeenCalled()
    })
  })

  describe('tombstones and hooks', () => {
    it('an unlinked project is held, not checked, and never made due by an edit', async () => {
      links.docs[0].unlinked = true
      expect(await projects.checkChanges(linkRow._id, { docIds: ['d1'], changedAt: null })).toBe('unlinked')
      await projects.modified(linkRow._id)
      expect(row().due).toBeUndefined()
    })

    it('an owner change or an expiry removes the link', async () => {
      await projects.hooks.projectExpired(linkRow._id)
      expect(links.docs.find(d => d._id === linkRow._id)).toBeUndefined()
    })

    it('removing a user removes the links and the account', async () => {
      await projects.removeUser('alice')
      expect(links.docs).toHaveLength(0)
      expect(accounts.docs).toHaveLength(0)
    })

    it('the hooks are a flat map of promise hooks', () => {
      expect(typeof projects.hooks.fileModified).toBe('function')
      expect(typeof projects.hooks.projectOwnershipTransferred).toBe('function')
      expect(typeof projects.hooks.projectModified).toBe('function')
    })
  })

  describe('account check rules', () => {
    const changesFor = changes => {
      adapter.checkAccount.mockResolvedValue({ cursor: 'c1', changes: new Map([[linkRow._id, changes]]), moved: [], newFolders: [] })
    }

    it('gives each link pathOf(remoteId) for the files and folders the project has', async () => {
      await projects.pollNow()
      const [link] = adapter.checkAccount.mock.calls[0][0].links
      expect(link.pathOf('R1')).toBe('main.tex')
      expect(link.pathOf('R9')).toBeUndefined()
    })

    it('a removal of a file the project knows is a change, so the project is checked', async () => {
      changesFor([{ remoteId: 'R1', version: null }])
      await projects.pollNow()
      expect(cloud.listRemote).toHaveBeenCalledTimes(1)
    })

    it('a removal of a file the project does not know is dropped', async () => {
      changesFor([{ remoteId: 'R9', version: null }])
      await projects.pollNow()
      expect(cloud.listRemote).not.toHaveBeenCalled()
    })

    it('the same version under another path is a user move, not an own upload', async () => {
      changesFor([{ remoteId: 'R1', path: 'other.tex', version: 'v1' }])
      await projects.pollNow()
      expect(cloud.listRemote).toHaveBeenCalledTimes(1)
    })

    it('a rename that changes only the case is a change', async () => {
      changesFor([{ remoteId: 'R1', path: 'Main.TEX', version: 'v1' }])
      await projects.pollNow()
      expect(cloud.listRemote).toHaveBeenCalledTimes(1)
    })

    it('a change with no id and no path is never dropped', async () => {
      changesFor([{ version: 'v1' }])
      await projects.pollNow()
      expect(cloud.listRemote).toHaveBeenCalledTimes(1)
    })
  })

  describe('access and the provider switch', () => {
    it.each([
      ['sync turned off', () => { mocks.allowed = false }],
      ['another cloud account', () => { mocks.identity = 'two' }],
    ])('moves a due project back after %s, so it does not block the queue', async (_, change) => {
      links.docs[0].due = PAST
      change()
      await projects.pollNow()
      expect(links.docs[0].due.getTime()).toBeGreaterThan(Date.now() + 60_000)
    })

    it('a user whose sync is turned off costs no provider request and is checked again later', async () => {
      mocks.allowed = false
      await projects.pollNow()
      expect(adapter.checkAccount).not.toHaveBeenCalled()
      expect(account().due.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000)
    })

    it('a suspended user costs no provider request', async () => {
      mocks.suspended = true
      await projects.pollNow()
      expect(adapter.checkAccount).not.toHaveBeenCalled()
    })

    it('with the provider off, nothing is checked or synced', async () => {
      mocks.enabled = false
      await projects.modified(linkRow._id)
      await projects.pollNow()
      expect(adapter.checkAccount).not.toHaveBeenCalled()
      expect(cloud.listRemote).not.toHaveBeenCalled()
    })

    it('removing a user removes only this provider account', async () => {
      accounts.docs.push({ _id: 'other:alice', provider: 'other', userId: 'alice', identity: 'x' })
      await projects.removeUser('alice')
      expect(accounts.docs.map(d => d._id)).toEqual(['other:alice'])
    })
  })

  describe('new projects', () => {
    it('a project a linked owner creates is linked to a folder of its name, due, with no provider request', async () => {
      await projects.hooks.projectCreated('c'.repeat(24), 'alice')
      const made = links.docs.find(d => d._id === 'c'.repeat(24))
      // The plain name is taken by the linked project, so a number is added
      expect(made.folder).toBe('Overleaf/Thesis 1')
      expect(made.due).toBeInstanceOf(Date)
      expect(cloud.listRemote).not.toHaveBeenCalled()
    })

    it('nothing is linked while sync is turned off, for a suspended user, or with the provider off', async () => {
      mocks.allowed = false
      await projects.hooks.projectCreated('c'.repeat(24), 'alice')
      mocks.allowed = true
      mocks.suspended = true
      await projects.hooks.projectCreated('c'.repeat(24), 'alice')
      mocks.suspended = false
      mocks.enabled = false
      await projects.hooks.projectCreated('c'.repeat(24), 'alice')
      expect(links.docs.find(d => d._id === 'c'.repeat(24))).toBeUndefined()
    })

    it('a project the engine creates from a cloud folder is not linked a second time', async () => {
      mocks.name = 'Lab'
      cloud.ensureFolder.mockResolvedValue({ id: 9 })
      adapter.checkAccount.mockResolvedValue({ cursor: 'c1', changes: new Map(), moved: [], newFolders: [{ id: 9, name: 'Lab' }] })
      await projects.pollNow()
      expect(mocks.createBlank.mock.calls[0][3]).toEqual({ skipCloudLink: true })
      expect(links.docs.find(d => d.folderId === '9')).toBeDefined()
    })

    it('a link whose project was deleted does not block importing its folder again', async () => {
      links.docs.push({ _id: 'w'.repeat(24), identity: 'one', folderId: '9', folder: 'Overleaf/Lab', folderKeys: ['overleaf/lab'], userId: 'alice' })
      mocks.missing.push('w'.repeat(24))
      mocks.name = 'Lab'
      cloud.ensureFolder.mockResolvedValue({ id: 9 })
      adapter.checkAccount.mockResolvedValue({ cursor: 'c1', changes: new Map(), moved: [], newFolders: [{ id: 9, name: 'Lab' }] })
      await projects.pollNow()
      expect(mocks.createBlank).toHaveBeenCalledTimes(1)
      expect(links.docs.filter(d => d.folderId === '9')).toHaveLength(1)
    })

    it('a reconnected account starts one sync of the owned projects, leaving out unlinked ones', async () => {
      mocks.owned = [{ _id: linkRow._id, name: 'Thesis' }, { _id: 'd'.repeat(24), name: 'Other' }]
      links.docs[0].unlinked = true
      await projects.accountLinked('alice')
      const job = mocks.collections.cloudSyncJobs.docs.find(j => j.kind === 'sync')
      expect(job.items.map(item => item.id)).toEqual(['d'.repeat(24)])
    })
  })

  describe('a newly linked account', () => {
    const OTHER = 'd'.repeat(24)
    const jobs = () => mocks.collections.cloudSyncJobs.docs

    beforeEach(async () => {
      mocks.owned = [{ _id: linkRow._id, name: 'Thesis' }, { _id: OTHER, name: 'Other' }]
      await projects.accountUnlinked('alice')
      await projects.accountLinked('alice')
      await projects.pollNow()
    })

    it('syncs nothing until the user starts it, not even projects from an earlier link', async () => {
      await projects.modified(linkRow._id)
      await projects.hooks.projectCreated('c'.repeat(24), 'alice')
      await projects.pollNow()
      expect(jobs()).toEqual([])
      expect(links.docs.map(d => d._id)).toEqual([linkRow._id])
      expect(cloud.listRemote).not.toHaveBeenCalled()
      expect(cloud.ensureFolder).not.toHaveBeenCalled()
      expect(await projects.hooks.listSyncedProjects('alice')).toEqual([expect.objectContaining({ state: 'stopped' })])
    })

    it('makes no project from a new cloud folder until the user starts it', async () => {
      adapter.checkAccount.mockResolvedValue({ cursor: 'c2', changes: new Map(), moved: [], newFolders: [{ id: 9, name: 'Lab' }] })
      account().due = PAST
      await projects.pollNow()
      expect(account().cursor).toBe('c2')
      expect(mocks.createBlank).not.toHaveBeenCalled()
    })

    it('still waits after a reconnect, and asks again for another cloud account', async () => {
      await projects.accountLinked('alice')
      expect(jobs()).toEqual([])
      await projects.startSync('alice')
      expect(account().awaitingStart).toBeUndefined()
      mocks.identity = 'two'
      await projects.accountLinked('alice')
      expect(account().awaitingStart).toBe(true)
      expect(row().held).toBe(true)
    })

    it('starts one sync of the owned projects once, and new projects join from then on', async () => {
      await projects.startSync('alice')
      await projects.startSync('alice')
      expect(jobs()).toHaveLength(1)
      expect(jobs()[0].items.map(item => item.id)).toEqual([linkRow._id, OTHER])
      expect(row().held).toBeUndefined()
      await projects.hooks.projectCreated('c'.repeat(24), 'alice')
      expect(links.docs.find(d => d._id === 'c'.repeat(24))).toBeDefined()
    })

    it('cannot be started without access or without an account', async () => {
      mocks.allowed = false
      expect(await projects.startSync('alice').catch(err => err)).toMatchObject({ status: 403, code: 'disabled_by_admin' })
      mocks.allowed = true
      mocks.identity = null
      expect(await projects.startSync('alice').catch(err => err)).toMatchObject({ status: 401, code: 'reconnect_required' })
      expect(jobs()).toEqual([])
      expect(row().held).toBe(true)
    })
  })

  describe('startup and the routes', () => {
    let routes
    const response = () => ({
      code: 200,
      body: undefined,
      status(code) { this.code = code; return this },
      json(body) { this.body = body; return this },
      sendStatus(code) { this.code = code; return this },
    })
    const call = async (key, { projectId = linkRow._id, user = 'alice' } = {}) => {
      const res = response()
      await routes[key]({ user: { _id: user }, params: { projectId } }, res)
      return res
    }

    beforeEach(() => {
      routes = {}
      projects.apply({
        get: (path, ...handlers) => { routes[`GET ${path}`] = handlers.at(-1) },
        post: (path, ...handlers) => { routes[`POST ${path}`] = handlers.at(-1) },
      })
    })

    it('the sync route is rate limited to 20 requests a minute', () => {
      expect(mocks.limits).toContainEqual(expect.objectContaining({ name: 'test-project-sync', opts: { points: 20, duration: 60 } }))
    })

    it('the engine does not register the provider status route itself', () => {
      expect(Object.keys(routes)).not.toContain('GET /auth/test/status')
    })

    it('the sync state of the account is read from the database: syncing, error or idle', async () => {
      const state = async () => {
        const res = { body: undefined, status() { return this }, json(body) { this.body = body; return this } }
        await routes['GET /auth/test/sync-state']({ user: { _id: 'alice' } }, res)
        return res.body
      }
      const when = new Date(Date.now() - 60_000)
      links.docs[0].lastSyncedAt = when
      delete links.docs[0].due
      expect(await state()).toEqual({ state: 'idle', failed: 0, lastSyncedAt: when, awaitingStart: false })
      links.docs[0].lastError = { code: 'sync_failed' }
      expect(await state()).toEqual({ state: 'error', failed: 1, lastSyncedAt: when, awaitingStart: false })
      // A project due now is syncing, and an unlinked row is not counted
      links.docs[0].due = new Date()
      links.docs.push({ _id: 'b'.repeat(24), userId: 'alice', unlinked: true, lastError: { code: 'sync_failed' }, lastSyncedAt: new Date() })
      expect(await state()).toEqual({ state: 'syncing', failed: 1, lastSyncedAt: when, awaitingStart: false })
    })

    it('a newly linked account reports that it waits, and the start route starts it', async () => {
      const request = async (key, user = 'alice') => {
        const res = response()
        await routes[key]({ user: { _id: user } }, res)
        return res
      }
      await projects.accountUnlinked('alice')
      await projects.accountLinked('alice')
      expect((await request('GET /auth/test/sync-state')).body).toEqual({ state: 'idle', failed: 0, lastSyncedAt: null, awaitingStart: true })
      mocks.allowed = false
      expect(await request('POST /auth/test/start-sync')).toMatchObject({ code: 403, body: { code: 'disabled_by_admin' } })
      mocks.allowed = true
      expect(await request('POST /auth/test/start-sync')).toMatchObject({ code: 200, body: { ok: true } })
      expect((await request('GET /auth/test/sync-state')).body.awaitingStart).toBe(false)
    })

    it('one project can be synced while the account waits, and only that one goes on', async () => {
      await projects.accountUnlinked('alice')
      await projects.accountLinked('alice')
      const status = async () => (await call('GET /project/:projectId/test/status')).body
      expect(await status()).toMatchObject({ linked: false, canSync: true })
      expect((await call('POST /project/:projectId/test/sync')).code).toBe(200)
      expect(await status()).toMatchObject({ linked: true })
      expect(row().held).toBeUndefined()
      expect(account().awaitingStart).toBe(true)
      cloud.listRemote.mockClear()
      await projects.modified(linkRow._id)
      await projects.pollNow()
      expect(cloud.listRemote).toHaveBeenCalled()
    })

    it('unlinking keeps a tombstone that the timer ignores, and a sync now revives it', async () => {
      const res = await call('POST /project/:projectId/test/unlink')
      expect(res.body).toEqual({ ok: true })
      expect(row().unlinked).toBe(true)
      expect(row().files).toBeUndefined()
      await projects.pollNow()
      expect(cloud.listRemote).not.toHaveBeenCalled()
      const synced = await call('POST /project/:projectId/test/sync')
      expect(synced.code).toBe(200)
      expect(row().unlinked).toBeUndefined()
      expect(cloud.deleteRemote).not.toHaveBeenCalled()
    })

    it('a link to another cloud account starts as a first sync, which deletes nothing', async () => {
      mocks.identity = 'two'
      cloud.ensureFolder.mockResolvedValue({ id: 'F2' })
      const res = await call('POST /project/:projectId/test/sync')
      expect(res.code).toBe(200)
      expect(row().identity).toBe('two')
      expect(row().folderId).toBe('F2')
      expect(cloud.deleteRemote).not.toHaveBeenCalled()
    })

    it('a tombstone whose cloud folder is gone is created again, not compared with the old state', async () => {
      await call('POST /project/:projectId/test/unlink')
      cloud.ensureFolder.mockResolvedValue({ id: 'F3' })
      const res = await call('POST /project/:projectId/test/sync')
      expect(res.code).toBe(200)
      expect(cloud.ensureFolder).toHaveBeenCalled()
      expect(row().folderId).toBe('F3')
      expect(cloud.deleteRemote).not.toHaveBeenCalled()
    })

    it('a collaborator reads the sync state, without the folder, the account or the controls', async () => {
      mocks.owner = 'bob'
      const res = await call('GET /project/:projectId/test/status', { user: 'carol' })
      expect(res.body.isOwner).toBe(false)
      expect(res.body.linked).toBe(true)
      expect(res.body.folder).toBeUndefined()
      expect(res.body.canSync).toBe(false)
      expect(res.body.canUnlink).toBe(false)
      expect(res.body.syncState).toBe('idle')
    })

    it('someone without access to the project reads nothing', async () => {
      const res = await call('GET /project/:projectId/test/status', { user: 'mallory' })
      expect(res.code).toBe(403)
      expect(res.body).toBeUndefined()
    })

    it('a project that does not exist answers like one without access', async () => {
      const res = await call('GET /project/:projectId/test/status', { projectId: 'f'.repeat(24) })
      expect(res.code).toBe(403)
    })

    it('the owner reads the folder, the folder URL and the controls, with no provider request', async () => {
      const res = await call('GET /project/:projectId/test/status')
      expect(res.body).toMatchObject({
        isOwner: true,
        linked: true,
        folder: 'Overleaf/Thesis',
        folderUrl: 'https://one.example/Overleaf/Thesis',
        canSync: true,
        canUnlink: true,
        syncState: 'idle',
        pending: false,
      })
      expect(cloud.listRemote).not.toHaveBeenCalled()
    })

    it('the status says when the owner stopped syncing the project', async () => {
      expect((await call('GET /project/:projectId/test/status')).body.stopped).toBeUndefined()
      row().unlinked = true
      const { body } = await call('GET /project/:projectId/test/status')
      expect(body).toMatchObject({ linked: false, stopped: true, canSync: true })
    })

    it('after a restart, a project edited after its last sync is checked, and an untouched one is not', async () => {
      mocks.collections.projects.docs.push({ _id: linkRow._id, lastUpdated: new Date() })
      const other = { ...structuredClone(linkRow), _id: 'e'.repeat(24), folder: 'Overleaf/Old', folderKeys: ['overleaf/old'], folderId: 'F8', identity: 'x' }
      links.docs.push(other)
      mocks.collections.projects.docs.push({ _id: 'e'.repeat(24), lastUpdated: new Date(Date.now() - 3600_000) })
      await projects.start()
      await new Promise(resolve => setTimeout(resolve, 50))
      projects.stop()
      expect(cloud.listRemote).toHaveBeenCalledTimes(1)
      expect(links.docs.find(d => d._id === 'e'.repeat(24)).due).toBeUndefined()
    })
  })

  describe('local edits and the last run', () => {
    const syncedFrom = new Date('2026-01-01T10:00:00Z')

    it('an edit stamped just before the last sync began still makes the project read', () => {
      expect(localPending({ syncedFrom, localEditAt: new Date(syncedFrom.getTime() - 1000) })).toBe(true)
    })

    it('an edit during the last run makes the project read', () => {
      expect(localPending({ syncedFrom, localEditAt: new Date(syncedFrom.getTime() + 1000) })).toBe(true)
    })

    it('a retry after a run that did not finish makes the project read', () => {
      expect(localPending({ syncedFrom, lastError: { code: 'sync_failed' } })).toBe(true)
    })

    it('an edit long before the last sync does not', () => {
      expect(localPending({ syncedFrom, localEditAt: new Date(syncedFrom.getTime() - 600_000) })).toBe(false)
    })
  })
})
