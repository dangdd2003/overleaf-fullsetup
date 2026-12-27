import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '@overleaf/settings'

// The engine provides the project hooks; the module passes them on
const projects = vi.hoisted(() => ({
  hooks: {
    fileModified: vi.fn(),
    docModified: vi.fn(),
    projectModified: vi.fn(),
    projectRenamed: vi.fn(),
    projectExpired: vi.fn(),
    projectOwnershipTransferred: vi.fn(),
  },
  removeUser: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
}))
const account = vi.hoisted(() => ({ unlink: vi.fn() }))
vi.mock('../../../app/src/NextcloudRouter.mjs', () => ({ default: {} }))
vi.mock('../../../app/src/NextcloudAccount.mjs', () => ({ default: account }))
vi.mock('../../../app/src/NextcloudProjects.mjs', () => ({ projects }))
vi.mock('../../../app/src/models/NextcloudSyncModels.mjs', () => ({ ensureIndexes: vi.fn() }))

const { default: module } = await import('../../../index.mjs')

describe('nextcloud-sync project hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => {
    Settings.enableNextcloudSync = false
  })

  it('passes every project hook of the engine on', () => {
    expect(Object.keys(module.hooks.promises)).toEqual(
      expect.arrayContaining(Object.keys(projects.hooks))
    )
  })

  it('removes the project links and the account when the user is deleted', async () => {
    Settings.enableNextcloudSync = true
    await module.hooks.promises.deleteUser('u')
    expect(projects.removeUser).toHaveBeenCalledWith('u')
    expect(account.unlink).toHaveBeenCalledWith('u')
  })

  it('does nothing on user deletion while turned off', async () => {
    Settings.enableNextcloudSync = false
    await module.hooks.promises.deleteUser('u')
    expect(projects.removeUser).not.toHaveBeenCalled()
    expect(account.unlink).not.toHaveBeenCalled()
  })
})
