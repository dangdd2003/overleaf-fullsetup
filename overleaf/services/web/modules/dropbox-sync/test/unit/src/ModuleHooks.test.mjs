import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'

const projects = vi.hoisted(() => ({ checkChanges: vi.fn(async () => {}), modified: vi.fn(), removeProject: vi.fn() }))
vi.mock('../../../app/src/DropboxRouter.mjs', () => ({ default: {} }))
vi.mock('../../../app/src/DropboxPollScheduler.mjs', () => ({ default: {} }))
vi.mock('../../../app/src/DropboxProjects.mjs', () => ({ projects }))

const { default: module } = await import('../../../index.mjs')

describe('dropbox-sync project hooks', () => {
  async function edit() {
    const hooks = module.hooks.promises
    await hooks.fileModified('own', 'f', '/f', 'dropbox')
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
    Settings.enableDropboxSync = false
    vi.useRealTimers()
  })

  it('checks a project once for its edits, but not for its own file writes', async () => {
    Settings.enableDropboxSync = true
    await edit()
    expect(projects.checkChanges.mock.calls).toEqual([
      ['p', { docIds: ['d'], changedAt: expect.any(Date) }],
    ])
    await module.hooks.promises.projectModified({ projectId: 'p' })
    expect(projects.modified).toHaveBeenCalledWith('p')
  })

  it('does nothing while turned off', async () => {
    Settings.enableDropboxSync = false
    await edit()
    await module.hooks.promises.projectOwnershipTransferred('p', 'old', 'new')
    expect(projects.checkChanges).not.toHaveBeenCalled()
    expect(projects.removeProject).not.toHaveBeenCalled()
  })

  it('unlinks a project that changed owner', async () => {
    Settings.enableDropboxSync = true
    await module.hooks.promises.projectOwnershipTransferred('p', 'old', 'new')
    expect(projects.removeProject).toHaveBeenCalledWith('p')
  })
})
