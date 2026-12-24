import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'

const projects = vi.hoisted(() => ({ checkChanges: vi.fn(async () => {}), modified: vi.fn(), removeProject: vi.fn() }))
vi.mock('../../../app/src/NextcloudRouter.mjs', () => ({ default: {} }))
vi.mock('../../../app/src/NextcloudAccount.mjs', () => ({ default: {} }))
vi.mock('../../../app/src/NextcloudDav.mjs', () => ({}))
vi.mock('../../../app/src/models/NextcloudSyncModels.mjs', () => ({}))
vi.mock('../../../../file-sync/app/src/CloudProjects.mjs', () => ({ createCloudProjects: () => projects }))

const { default: module } = await import('../../../index.mjs')

describe('nextcloud-sync project hooks', () => {
  async function edit() {
    const hooks = module.hooks.promises
    await hooks.fileModified('own', 'f', '/f', 'nextcloud')
    await hooks.docModified('p', 'd')
    await hooks.fileModified('p', 'f', '/f', 'editor')
    await hooks.entityDeleted('p', '/f', 'file', 'editor')
    await vi.advanceTimersByTimeAsync(60_000)
  }
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
  })
  afterEach(() => {
    Settings.enableNextcloudSync = false
    vi.useRealTimers()
  })

  it('checks a project once for its edits, but not for its own file writes', async () => {
    Settings.enableNextcloudSync = true
    await edit()
    expect(projects.checkChanges.mock.calls).toEqual([
      ['p', { docIds: ['d'], changedAt: expect.any(Date) }],
    ])
    await module.hooks.promises.projectModified({ projectId: 'p' })
    expect(projects.modified).toHaveBeenCalledWith('p')
  })

  it('does nothing while turned off', async () => {
    Settings.enableNextcloudSync = false
    await edit()
    await module.hooks.promises.projectOwnershipTransferred('p', 'old', 'new')
    expect(projects.checkChanges).not.toHaveBeenCalled()
    expect(projects.removeProject).not.toHaveBeenCalled()
  })

  it('unlinks a project that changed owner', async () => {
    Settings.enableNextcloudSync = true
    await module.hooks.promises.projectOwnershipTransferred('p', 'old', 'new')
    expect(projects.removeProject).toHaveBeenCalledWith('p')
  })
})
