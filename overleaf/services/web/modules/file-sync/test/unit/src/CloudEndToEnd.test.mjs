import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'
import {
  createDropboxCloud,
  createDriveCloud,
  createNextcloudCloud,
  createOverleaf,
  fakeCollection,
} from './CloudEndToEndFakes.mjs'

// End to end: the real provider modules, the real sync engine and the real
// adapters run on fake outer edges only: the provider HTTP or client layer, the
// Mongo collections and the Overleaf project reads and writes.

const { USER, mocks } = vi.hoisted(() => ({
  USER: 'a'.repeat(24),
  mocks: {
    collections: {},
    store: null,
    cloud: null,
    allowed: true,
    driveCreds: null,
    dropboxIdentity: 'dbx-1',
    autoSync: false,
    created: [],
  },
}))

// The pause between two projects of a job is not on the fake clock
vi.mock('node:timers/promises', async importOriginal => ({ ...(await importOriginal()), setTimeout: async () => {} }))
// Real timer, kept before the fake clock is installed, to let file writes finish
const realSetTimeout = globalThis.setTimeout
const realDelay = ms => new Promise(resolve => realSetTimeout(resolve, ms))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  getCollectionInternal: async name => mocks.collections[name],
  ObjectId: class {
    constructor(s) {
      this.s = s
    }
    static isValid(s) {
      return /^[a-f0-9]{24}$/.test(String(s))
    }
  },
  db: {
    googleDriveUserCredentials: {
      findOne: async () => mocks.driveCreds,
      updateOne: async (_filter, update) => {
        if (update.$set?.reconnectRequired) mocks.driveCreds.reconnectRequired = true
        return { matchedCount: 1 }
      },
    },
  },
}))
vi.mock('../../../../../app/src/infrastructure/RateLimiter.mjs', () => ({ RateLimiter: class {} }))
vi.mock('../../../../../app/src/Features/Security/RateLimiterMiddleware.mjs', () => ({
  default: { rateLimit: () => (req, res, next) => next() },
}))
vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({
  default: { requireLogin: () => () => {} },
}))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: () => 'a'.repeat(24) },
}))
// Linking an account syncs the owned projects. Only the scenarios about that turn
// it on; the others link their projects one by one.
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: {
    promises: {
      getProject: (...args) => mocks.store.getProject(...args),
      findAllUsersProjects: async () => ({
        owned: mocks.autoSync ? [...mocks.store.projects.values()].map(p => ({ _id: p.id, name: p.name })) : [],
      }),
    },
  },
}))
vi.mock('../../../../../app/src/Features/User/UserGetter.mjs', () => ({
  default: { promises: { getUser: (...args) => mocks.store.getUser(...args) } },
}))
vi.mock('../../../../../app/src/Features/Docstore/DocstoreManager.mjs', () => ({
  default: {
    promises: {
      getDoc: (...args) => mocks.store.getDoc(...args),
      getAllDocs: (...args) => mocks.store.getAllDocs(...args),
    },
  },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectEntityHandler.mjs', () => ({
  default: { promises: { getAllEntities: (...args) => mocks.store.getAllEntities(...args) } },
}))
vi.mock('../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs', () => ({
  default: { promises: { flushProjectToMongo: (...args) => mocks.store.flushProjectToMongo(...args) } },
}))
vi.mock('../../../../../app/src/Features/Editor/EditorController.mjs', () => ({
  default: {
    promises: {
      upsertDocWithPath: (...args) => mocks.store.upsertDocWithPath(...args),
      upsertFileWithPath: (...args) => mocks.store.upsertFileWithPath(...args),
      deleteEntityWithPath: (...args) => mocks.store.deleteEntityWithPath(...args),
      mkdirp: (...args) => mocks.store.mkdirp(...args),
      moveEntity: (...args) => mocks.store.moveEntity(...args),
      renameEntity: (...args) => mocks.store.renameEntity(...args),
    },
  },
}))
vi.mock('../../../../../app/src/Features/Uploads/FileTypeManager.mjs', () => ({
  default: { promises: { getType: (...args) => mocks.store.getType(...args) } },
}))
vi.mock('../../../../../app/src/Features/History/HistoryManager.mjs', () => ({
  default: { promises: { requestBlobWithProjectId: (pid, hash) => mocks.store.requestBlob(pid, hash) } },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectCreationHandler.mjs', () => ({
  default: { promises: { createBlankProject: (...args) => mocks.createProject(...args) } },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectDetailsHandler.mjs', () => ({
  default: { promises: { generateUniqueName: async (_userId, name) => name }, fixProjectName: name => name },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectDeleter.mjs', () => ({
  default: { promises: { deleteProject: async () => {} } },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectRootDocManager.mjs', () => ({
  default: { promises: { setRootDocAutomatically: async () => {} } },
}))
vi.mock('../../../../admin-user-management/app/src/AdminUserFeatures.mjs', () => ({
  // An administrator turns sync off for the user when the user may not sync
  getAdminOverride: async () =>
    mocks.allowed ? {} : { nextcloudSync: false, dropboxSync: false, googleDrive: false },
  isTurnedOff: async () => false,
}))
vi.mock('../../../../google-drive-sync/app/src/GoogleDriveAccess.mjs', () => ({
  hasGoogleDriveAccess: async () => mocks.allowed,
  getGoogleDriveAdminOverride: async () => undefined,
  default: { hasGoogleDriveAccess: async () => mocks.allowed, getGoogleDriveAdminOverride: async () => undefined },
}))
vi.mock('../../../../google-drive-sync/app/src/GoogleDriveClient.mjs', async importOriginal => ({
  ...(await importOriginal()),
  createDriveClient: () => mocks.cloud.client,
}))
vi.mock('../../../../dropbox-sync/app/src/DropboxCredentialsManager.mjs', () => {
  const api = {
    createClientForUser: () => mocks.cloud.client,
    getCredentials: async () => ({ dropboxAccountId: mocks.dropboxIdentity, reconnectRequired: false }),
    hasAccess: async () => mocks.allowed,
    requireAccess: async () => {},
  }
  return { ...api, default: api }
})
vi.mock('../../../../dropbox-sync/app/src/models/DropboxSyncModels.mjs', () => ({
  DropboxSyncUserCredentials: {
    findOne: () => ({ lean: async () => null }),
    updateOne: async () => ({ matchedCount: 1 }),
  },
}))
vi.mock('../../../../nextcloud-sync/app/src/models/NextcloudSyncModels.mjs', () => {
  const col = () => mocks.collections.nextcloudCredentials
  return {
    NextcloudCredentials: {
      findOne: (...args) => col().findOne(...args),
      updateOne: (...args) => col().updateOne(...args),
      findOneAndUpdate: (...args) => col().findOneAndUpdate(...args),
      deleteOne: (...args) => col().deleteOne(...args),
    },
  }
})
vi.mock('../../../../file-sync/app/src/GuardedHttpClient.mjs', async importOriginal => {
  const original = await importOriginal()
  const request = (url, options) => mocks.cloud.client.request(url, options)
  return { ...original, request, default: { ...original.default, request } }
})
vi.mock('@overleaf/access-token-encryptor', () => ({
  default: class {
    get promises() {
      return {
        encryptJson: async value => JSON.stringify(value),
        decryptToJson: async value => JSON.parse(value),
      }
    }
  },
}))

const MAIN_V1 = '\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}'
const MAIN_LOCAL = '\\documentclass{article}\n\\begin{document}\nEdited in Overleaf\n\\end{document}'
const MAIN_CLOUD = '\\documentclass{article}\n\\begin{document}\nEdited in the cloud\n\\end{document}'
const LOGO = 'PNG logo v1'
const NOTES = 'Notes project'

const PROVIDERS = [
  {
    id: 'google-drive',
    label: 'Google Drive',
    module: '../../../../google-drive-sync/app/src/GoogleDriveProjects.mjs',
    links: 'googleDriveProjectLinks',
    createCloud: createDriveCloud,
  },
  {
    id: 'dropbox',
    label: 'Dropbox',
    module: '../../../../dropbox-sync/app/src/DropboxProjects.mjs',
    links: 'dropboxProjectLinks',
    createCloud: createDropboxCloud,
  },
  {
    id: 'nextcloud',
    label: 'Nextcloud',
    module: '../../../../nextcloud-sync/app/src/NextcloudProjects.mjs',
    links: 'nextcloudProjectLinks',
    createCloud: createNextcloudCloud,
  },
]

// Requests the provider receives in the measured step. Most steps run right after
// a first sync, where the folders just created are not in the stored state yet:
// that costs one more lookup or listing than in a project synced for a while.
const BUDGET = {
  'first sync': { 'google-drive': 8, dropbox: 5, nextcloud: 8 },
  'idle check': { 'google-drive': 1, dropbox: 1, nextcloud: 1 },
  'edit in Overleaf': { 'google-drive': 2, dropbox: 2, nextcloud: 3 },
  'edit in the cloud': { 'google-drive': 4, dropbox: 3, nextcloud: 4 },
  'edited on both sides': { 'google-drive': 3, dropbox: 3, nextcloud: 5 },
  'deleted in the cloud': { 'google-drive': 3, dropbox: 3, nextcloud: 3 },
  'deleted in Overleaf': { 'google-drive': 2, dropbox: 2, nextcloud: 3 },
  'project folder renamed in the cloud': { 'google-drive': 5, dropbox: 5, nextcloud: 2 },
  'file moved between two linked projects': { 'google-drive': 9, dropbox: 6, nextcloud: 6 },
  'project renamed in Overleaf': { 'google-drive': 4, dropbox: 5, nextcloud: 4 },
  'own uploads cause no extra sync': { 'google-drive': 1, dropbox: 1, nextcloud: 2 },
  'failing listing deletes nothing': { 'google-drive': 1, dropbox: 1, nextcloud: 1 },
  'project folder removed in the cloud': { 'google-drive': 3, dropbox: 3, nextcloud: 2 },
  'unlink then relink': { 'google-drive': 5, dropbox: 2, nextcloud: 7 },
  'relink with a different cloud account': { 'google-drive': 1, dropbox: 1, nextcloud: 1 },
  'user whose sync is turned off': { 'google-drive': 0, dropbox: 0, nextcloud: 0 },
}

let counter = 0
const nextId = () => (++counter).toString(16).padStart(24, '0')

const MINUTE = 60_000
const ACCOUNT_CHECK_MS = 6 * MINUTE

async function createWorld(provider) {
  const engine = (await import(provider.module)).projects
  const cloud = provider.createCloud()
  cloud.seedRootFolder?.()
  mocks.cloud = cloud
  mocks.allowed = true
  mocks.driveCreds = { googleUserId: 'g-1', reconnectRequired: false }
  mocks.dropboxIdentity = 'dbx-1'
  mocks.autoSync = false
  mocks.collections = {
    [provider.links]: fakeCollection([
      ['identity', 'folderKeys'],
      ['identity', 'folderId'],
    ]),
    cloudSyncAccounts: fakeCollection(),
    cloudSyncJobs: fakeCollection(),
    nextcloudCredentials: fakeCollection([['user_id']]),
  }
  mocks.collections.nextcloudCredentials.docs.push({
    user_id: USER,
    serverUrl: 'https://cloud.test',
    loginName: 'alice',
    encryptedAppPassword: '{"appPassword":"pw"}',
    reconnectRequired: false,
  })
  const store = createOverleaf()
  mocks.store = store

  // Set up the project before the hooks are wired, so setup fires nothing
  const pid = nextId()
  store.addProject(pid, 'Thesis', USER)
  await store.write(pid, 'main.tex', MAIN_V1)
  await store.addBinary(pid, 'figures/logo.png', LOGO)
  const pid2 = nextId()
  store.addProject(pid2, 'Notes', USER)
  await store.write(pid2, 'notes.tex', NOTES)

  store.fire = (name, ...args) => engine.hooks[name]?.(...args)
  // As ProjectCreationHandler does: the hook runs unless the caller links the project
  mocks.createProject = async (ownerId, name, _attributes, { skipCloudLink } = {}) => {
    const _id = nextId()
    store.addProject(_id, name, ownerId)
    if (!skipCloudLink) await store.fire('projectCreated', _id, ownerId)
    return { _id }
  }

  const routes = {}
  engine.apply({
    get: (path, ...handlers) => {
      routes[`GET ${path}`] = handlers.at(-1)
    },
    post: (path, ...handlers) => {
      routes[`POST ${path}`] = handlers.at(-1)
    },
  })

  const world = {
    provider,
    engine,
    store,
    pid,
    pid2,
    folders: { [pid]: 'Thesis', [pid2]: 'Notes' },
    get cloud() {
      return mocks.cloud
    },
    async call(action, projectId = pid) {
      const handler = routes[`POST /project/:projectId/${provider.id}/${action}`]
      const res = {
        statusCode: 200,
        body: undefined,
        status(code) {
          this.statusCode = code
          return this
        },
        json(body) {
          this.body = body
          return this
        },
        sendStatus(code) {
          this.statusCode = code
          return this
        },
      }
      await handler({ user: { _id: USER }, params: { projectId } }, res)
      return res
    },
    async status(projectId = pid) {
      const handler = routes[`GET /project/:projectId/${provider.id}/status`]
      const res = {
        statusCode: 200,
        body: undefined,
        status(code) {
          this.statusCode = code
          return this
        },
        json(body) {
          this.body = body
          return this
        },
      }
      await handler({ user: { _id: USER }, params: { projectId } }, res)
      return res.body
    },
    // Links the account, starts its sync and runs its first check, which has no cursor yet
    async prepare() {
      await engine.accountLinked(USER)
      await engine.startSync(USER)
      await engine.pollNow()
    },
  }
  return world
}

async function measure(w, step) {
  w.cloud.resetCounts()
  await step()
  w.calls = [...w.cloud.calls]
  return w.cloud.requests()
}

// Lets the change hooks settle, then runs one pass
async function settle(w) {
  await vi.advanceTimersByTimeAsync(20_000)
  await w.engine.pollNow()
}

// The account is due five minutes after its last check
async function checkAccount(w) {
  await vi.advanceTimersByTimeAsync(ACCOUNT_CHECK_MS)
  await w.engine.pollNow()
}

// Runs the background job to its end. Files are written for real, so the event
// loop must turn between the steps of the fake clock.
async function finishJobs(w) {
  const active = () => mocks.collections.cloudSyncJobs.docs.some(job => job.active)
  for (let i = 0; i < 400 && active(); i++) {
    // Files are written for real, so wait on real time, not only one tick
    await realDelay(5)
    await vi.advanceTimersByTimeAsync(200)
  }
  expect(mocks.collections.cloudSyncJobs.docs.map(job => [job.status, job.items.map(i => i.error ?? i.status)])).toEqual(
    mocks.collections.cloudSyncJobs.docs.map(job => ['completed', job.items.map(() => 'synced')])
  )
  await w.engine.pollNow()
}

async function linkAndSync(w) {
  await w.prepare()
  const res = await w.call('sync')
  expect(res.statusCode).toBe(200)
  // An edit made later has a later time
  await vi.advanceTimersByTimeAsync(1000)
}

async function syncedTree(w, projectId = w.pid) {
  return w.cloud.tree(w.folders[projectId])
}

async function expectSynced(w, projectId = w.pid) {
  expect(await syncedTree(w, projectId)).toEqual(w.store.contents(projectId))
}

function conflictCopies(local, label) {
  return Object.keys(local).filter(name => name.startsWith(`main (${label} Conflict `))
}

const SCENARIOS = [
  {
    key: 'first sync',
    async run(w) {
      await w.prepare()
      const requests = await measure(w, async () => {
        const res = await w.call('sync')
        expect(res.statusCode).toBe(200)
      })
      await expectSynced(w)
      return requests
    },
  },
  {
    key: 'idle check',
    async run(w) {
      await linkAndSync(w)
      // The first check still sees the folders the sync created
      await checkAccount(w)
      const requests = await measure(w, () => checkAccount(w))
      await expectSynced(w)
      return requests
    },
  },
  {
    key: 'edit in Overleaf',
    async run(w) {
      await linkAndSync(w)
      await w.store.write(w.pid, 'main.tex', MAIN_LOCAL)
      const requests = await measure(w, () => settle(w))
      expect(w.store.text(w.pid, 'main.tex')).toBe(MAIN_LOCAL)
      await expectSynced(w)
      return requests
    },
  },
  {
    key: 'edit in the cloud',
    async run(w) {
      await linkAndSync(w)
      await w.cloud.put(w.folders[w.pid], 'main.tex', MAIN_CLOUD)
      const requests = await measure(w, () => checkAccount(w))
      expect(w.store.text(w.pid, 'main.tex')).toBe(MAIN_CLOUD)
      await expectSynced(w)
      return requests
    },
  },
  {
    key: 'edited on both sides',
    async run(w) {
      await linkAndSync(w)
      await w.store.write(w.pid, 'main.tex', MAIN_LOCAL)
      await w.cloud.put(w.folders[w.pid], 'main.tex', MAIN_CLOUD)
      const requests = await measure(w, () => settle(w))
      const local = w.store.contents(w.pid)
      // Neither version is lost: the project keeps its own, the cloud copy is a conflict copy
      expect(local['main.tex']).toBe(MAIN_LOCAL)
      const copies = conflictCopies(local, w.provider.label)
      expect(copies).toHaveLength(1)
      expect(local[copies[0]]).toBe(MAIN_CLOUD)
      expect((await syncedTree(w))['main.tex']).toBe(MAIN_LOCAL)
      return requests
    },
  },
  {
    key: 'deleted in the cloud',
    async run(w) {
      await linkAndSync(w)
      await w.cloud.remove(w.folders[w.pid], 'figures/logo.png')
      const requests = await measure(w, () => checkAccount(w))
      expect(w.store.text(w.pid, 'figures/logo.png')).toBeUndefined()
      await expectSynced(w)
      return requests
    },
  },
  {
    key: 'deleted in Overleaf',
    async run(w) {
      await linkAndSync(w)
      await w.store.remove(w.pid, 'figures/logo.png')
      const requests = await measure(w, () => settle(w))
      expect(await syncedTree(w)).not.toHaveProperty('figures/logo.png')
      await expectSynced(w)
      return requests
    },
  },
  {
    key: 'project folder renamed in the cloud',
    async run(w) {
      await linkAndSync(w)
      const before = w.store.contents(w.pid)
      await w.cloud.rename(w.folders[w.pid], 'Thesis 2')
      w.folders[w.pid] = 'Thesis 2'
      const requests = await measure(w, () => checkAccount(w))
      // Followed, not renamed back, and nothing downloaded again or deleted
      expect(await w.cloud.hasFolder('Thesis')).toBe(false)
      expect(w.store.contents(w.pid)).toEqual(before)
      await expectSynced(w)
      expect(w.store.projects.get(w.pid).name).toBe('Thesis')
      return requests
    },
  },
  {
    key: 'file moved between two linked projects',
    async run(w) {
      await linkAndSync(w)
      expect((await w.call('sync', w.pid2)).statusCode).toBe(200)
      await w.cloud.moveTo('Thesis', 'figures/logo.png', 'Notes')
      const requests = await measure(w, () => checkAccount(w))
      expect(w.store.text(w.pid, 'figures/logo.png')).toBeUndefined()
      expect(w.store.text(w.pid2, 'figures/logo.png')).toBe(LOGO)
      await expectSynced(w)
      await expectSynced(w, w.pid2)
      return requests
    },
  },
  {
    key: 'project renamed in Overleaf',
    async run(w) {
      await linkAndSync(w)
      w.store.setName(w.pid, 'Thesis 2')
      await w.store.fire('projectRenamed', w.pid)
      const requests = await measure(w, () => settle(w))
      w.folders[w.pid] = 'Thesis 2'
      expect(await w.cloud.hasFolder('Thesis')).toBe(false)
      await expectSynced(w)
      return requests
    },
  },
  {
    key: 'own uploads cause no extra sync',
    async run(w) {
      await linkAndSync(w)
      await w.store.write(w.pid, 'main.tex', MAIN_LOCAL)
      await settle(w)
      const requests = await measure(w, () => checkAccount(w))
      await expectSynced(w)
      return requests
    },
  },
  {
    key: 'failing listing deletes nothing',
    async run(w) {
      await linkAndSync(w)
      await w.cloud.remove(w.folders[w.pid], 'figures/logo.png')
      w.cloud.failListing()
      const requests = await measure(w, () => checkAccount(w))
      w.cloud.clearFailures()
      // The failed listing deleted nothing: the file is still in the project
      expect(w.store.text(w.pid, 'figures/logo.png')).toBe(LOGO)
      // The next good listing applies the deletion
      await checkAccount(w)
      await expectSynced(w)
      return requests
    },
  },
  {
    key: 'project folder removed in the cloud',
    async run(w) {
      await linkAndSync(w)
      const before = w.store.contents(w.pid)
      await w.cloud.trash(w.folders[w.pid])
      const requests = await measure(w, () => checkAccount(w))
      expect(w.store.contents(w.pid)).toEqual(before)
      expect((await w.status())?.lastError?.code).toBe('folder_missing')
      return requests
    },
  },
  {
    key: 'unlink then relink',
    async run(w) {
      await linkAndSync(w)
      const unlinked = await w.call('unlink')
      expect(unlinked.statusCode).toBe(200)
      const requests = await measure(w, async () => {
        const res = await w.call('sync')
        expect(res.statusCode).toBe(200)
      })
      // Both sides already hold the same files, so nothing is copied or forked
      expect(conflictCopies(w.store.contents(w.pid), w.provider.label)).toEqual([])
      await expectSynced(w)
      return requests
    },
  },
  {
    key: 'relink with a different cloud account',
    async run(w) {
      await linkAndSync(w)
      const before = w.store.contents(w.pid)
      const oldCloud = w.cloud
      const oldTree = await oldCloud.tree(w.folders[w.pid])
      const newCloud = w.provider.createCloud()
      newCloud.seedRootFolder?.()
      mocks.cloud = newCloud
      mocks.driveCreds.googleUserId = 'g-2'
      mocks.dropboxIdentity = 'dbx-2'
      const doc = mocks.collections.nextcloudCredentials.docs[0]
      doc.loginName = 'bob'
      const requests = await measure(w, async () => {
        await w.engine.accountLinked(USER)
        await w.engine.startSync(USER)
        await w.engine.pollNow()
      })
      expect(w.store.contents(w.pid)).toEqual(before)
      expect(await oldCloud.tree(w.folders[w.pid])).toEqual(oldTree)
      expect(await newCloud.hasFolder(w.folders[w.pid])).toBe(false)
      return requests
    },
  },
  {
    key: 'user whose sync is turned off',
    async run(w) {
      await linkAndSync(w)
      mocks.allowed = false
      await w.cloud.put(w.folders[w.pid], 'main.tex', MAIN_CLOUD)
      await w.store.write(w.pid, 'main.tex', MAIN_LOCAL)
      const before = { local: w.store.contents(w.pid), cloud: await syncedTree(w) }
      const requests = await measure(w, () => checkAccount(w))
      expect(w.store.contents(w.pid)).toEqual(before.local)
      expect(await syncedTree(w)).toEqual(before.cloud)
      return requests
    },
  },
  {
    key: 'linking an account syncs the owned projects',
    async run(w) {
      mocks.autoSync = true
      // A folder of the same name is already there, with other files
      await w.cloud.put('Thesis', 'main.tex', MAIN_CLOUD)
      await w.cloud.put('Thesis', 'extra.tex', 'Only in the cloud')
      await w.prepare()
      await finishJobs(w)
      const local = w.store.contents(w.pid)
      expect(local['main.tex']).toBe(MAIN_V1)
      expect(local['extra.tex']).toBe('Only in the cloud')
      const copies = conflictCopies(local, w.provider.label)
      expect(copies).toHaveLength(1)
      expect(local[copies[0]]).toBe(MAIN_CLOUD)
      await checkAccount(w)
      await expectSynced(w)
      await expectSynced(w, w.pid2)
    },
  },
  {
    key: 'a new project gets a cloud folder',
    async run(w) {
      await w.prepare()
      const { _id } = await mocks.createProject(USER, 'Paper', {})
      await w.store.write(_id, 'main.tex', MAIN_V1)
      await settle(w)
      expect(await w.cloud.tree('Paper')).toEqual({ 'main.tex': MAIN_V1 })
    },
  },
  {
    key: 'a new cloud folder becomes one project',
    async run(w) {
      await w.prepare()
      await w.cloud.put('From cloud', 'main.tex', MAIN_CLOUD)
      await checkAccount(w)
      await checkAccount(w)
      const made = [...w.store.projects.values()].filter(p => p.name === 'From cloud')
      expect(made).toHaveLength(1)
      expect(w.store.contents(made[0].id)).toEqual({ 'main.tex': MAIN_CLOUD })
      expect(await w.cloud.tree('From cloud')).toEqual({ 'main.tex': MAIN_CLOUD })
    },
  },
  {
    key: 'an unlinked project stays off when the account is linked again',
    async run(w) {
      await linkAndSync(w)
      expect((await w.call('unlink')).statusCode).toBe(200)
      const tree = await syncedTree(w)
      mocks.autoSync = true
      await w.engine.accountUnlinked(USER)
      await w.engine.accountLinked(USER)
      await w.engine.startSync(USER)
      await finishJobs(w)
      await w.store.write(w.pid, 'main.tex', MAIN_LOCAL)
      await settle(w)
      await checkAccount(w)
      expect((await w.status()).linked).toBe(false)
      expect(await syncedTree(w)).toEqual(tree)
      expect(w.store.text(w.pid, 'main.tex')).toBe(MAIN_LOCAL)
      // The other project is synced
      await expectSynced(w, w.pid2)
    },
  },
  {
    key: 'file renamed in the cloud',
    async run(w) {
      await linkAndSync(w)
      await checkAccount(w)
      await w.cloud.renameFile('Thesis', 'main.tex', 'thesis.tex')
      await checkAccount(w)
      expect(w.store.text(w.pid, 'thesis.tex')).toBe(MAIN_V1)
      expect(w.store.text(w.pid, 'main.tex')).toBeUndefined()
      await expectSynced(w)
    },
  },
  {
    key: 'ignored build files are not warnings',
    async run(w) {
      await linkAndSync(w)
      await w.store.write(w.pid, 'main.aux', 'build output')
      await settle(w)
      expect((await w.status()).warnings).toEqual([])
    },
  },
]

beforeAll(() => {
  Settings.enableGoogleDriveSync = true
  Settings.googleDrive = { ...Settings.googleDrive, folderName: 'Overleaf' }
  Settings.enableDropboxSync = true
  Settings.dropboxSync = {
    ...Settings.dropboxSync,
    appName: 'Overleaf',
    apiBase: 'https://api.dropbox.test',
    contentBase: 'https://content.dropbox.test',
  }
  Settings.enableNextcloudSync = true
  Settings.nextcloudSyncEncryptorOptions = { key: 'test' }
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})

afterEach(() => {
  vi.useRealTimers()
})

for (const provider of PROVIDERS) {
  describe(provider.label, () => {
    for (const scenario of SCENARIOS) {
      it(scenario.key, async () => {
        const w = await createWorld(provider)
        const requests = await scenario.run(w)
        if (BUDGET[scenario.key]) expect(requests, `provider requests: ${w.calls.join(', ')}`).toBe(BUDGET[scenario.key][provider.id])
      })
    }
  })
}
