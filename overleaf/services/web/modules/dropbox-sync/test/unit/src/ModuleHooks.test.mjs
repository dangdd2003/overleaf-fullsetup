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
  removeProject: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
}))
const credentials = vi.hoisted(() => ({ deleteCredentials: vi.fn() }))
vi.mock('../../../app/src/DropboxRouter.mjs', () => ({ default: {} }))
vi.mock('../../../app/src/DropboxPollScheduler.mjs', () => ({ default: { stop: vi.fn() } }))
vi.mock('../../../app/src/DropboxProjects.mjs', () => ({ projects }))
vi.mock('../../../app/src/DropboxCredentialsManager.mjs', () => ({ default: credentials }))

const { default: module } = await import('../../../index.mjs')

describe('dropbox-sync project hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => {
    Settings.enableDropboxSync = false
  })

  it('passes every project hook of the engine on', () => {
    expect(Object.keys(module.hooks.promises)).toEqual(
      expect.arrayContaining(Object.keys(projects.hooks))
    )
  })

  it('removes the account and its credentials when the user is deleted', async () => {
    Settings.enableDropboxSync = true
    await module.hooks.promises.deleteUser('u')
    expect(projects.removeUser).toHaveBeenCalledWith('u')
    expect(credentials.deleteCredentials).toHaveBeenCalledWith('u')
  })

  it('does nothing on user deletion while turned off', async () => {
    Settings.enableDropboxSync = false
    await module.hooks.promises.deleteUser('u')
    expect(projects.removeUser).not.toHaveBeenCalled()
    expect(credentials.deleteCredentials).not.toHaveBeenCalled()
  })
})
