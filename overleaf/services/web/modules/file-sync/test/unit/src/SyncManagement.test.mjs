import { beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'

const mocks = vi.hoisted(() => ({ lists: [], owned: [], userId: 'alice', fire: null }))

vi.mock('../../../../../app/src/infrastructure/Modules.mjs', () => ({
  default: { promises: { hooks: { fire: (...args) => mocks.fire(...args) } } },
}))
vi.mock('../../../../../app/src/Features/Authentication/AuthenticationController.mjs', () => ({
  default: { requireLogin: () => 'login' },
}))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: () => mocks.userId },
}))
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: { promises: { findAllUsersProjects: async () => ({ owned: mocks.owned }) } },
}))

const { default: module } = await import('../../../index.mjs')
const { exposeSyncManagement, listProjects } = await import('../../../app/src/SyncManagement.mjs')

const FLAGS = ['GoogleDrive', 'Dropbox', 'Nextcloud', 'Github', 'Gitlab', 'Gitea'].map(name => `enable${name}Sync`)
const router = () => ({ use: vi.fn(), get: vi.fn() })

describe('sync management page', () => {
  beforeEach(() => {
    for (const flag of FLAGS) Settings[flag] = false
    mocks.userId = 'alice'
    mocks.fire = vi.fn(async () => mocks.lists)
  })

  it('adds nothing while every sync service is off', () => {
    const web = router()
    module.localsMiddleware(web)
    module.router.apply(web)
    expect(web.use).not.toHaveBeenCalled()
    expect(web.get).not.toHaveBeenCalled()
  })

  it.each(FLAGS)('is there when only %s is on, for signed-in users', flag => {
    Settings[flag] = true
    const web = router()
    module.router.apply(web)
    expect(web.get.mock.calls.map(([path, guard]) => [path, guard])).toEqual([
      ['/user/sync', 'login'],
      ['/user/sync/api/projects', 'login'],
    ])
  })

  it('adds the menu item before the routes of any module', () => {
    Settings.enableDropboxSync = true
    const web = router()
    module.localsMiddleware(web)
    expect(web.use).toHaveBeenCalledWith(exposeSyncManagement)
  })

  it('shows the menu item to signed-in users only', () => {
    const res = { locals: { ExposedSettings: { appName: 'x' } } }
    mocks.userId = null
    exposeSyncManagement({}, res, () => {})
    expect(res.locals.ExposedSettings).toEqual({ appName: 'x' })
    mocks.userId = 'alice'
    exposeSyncManagement({}, res, () => {})
    expect(res.locals.ExposedSettings).toEqual({ appName: 'x', syncManagementEnabled: true })
  })

  it('merges the services, adds project names, and leaves out projects the user does not own', async () => {
    mocks.owned = [{ _id: 'p1', name: 'Thesis' }, { _id: 'p2', name: 'Lab' }]
    mocks.lists = [
      [{ provider: 'github', projectId: 'p1' }, { provider: 'github', projectId: 'other' }],
      [{ provider: 'dropbox', projectId: 'p1' }, { provider: 'dropbox', projectId: 'p2' }],
      [],
    ]
    const res = { json: vi.fn() }
    await listProjects({}, res)
    expect(mocks.fire).toHaveBeenCalledWith('listSyncedProjects', 'alice')
    expect(res.json).toHaveBeenCalledWith({
      projects: [
        { provider: 'dropbox', projectId: 'p2', name: 'Lab' },
        { provider: 'dropbox', projectId: 'p1', name: 'Thesis' },
        { provider: 'github', projectId: 'p1', name: 'Thesis' },
      ],
    })
  })
})
