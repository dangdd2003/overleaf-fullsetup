import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const projects = {
  apply: vi.fn(),
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  hooks: { projectModified: vi.fn(), removeUser: vi.fn() },
  removeUser: vi.fn(async () => {}),
}
const Settings = { enabledServices: ['web'], enableGoogleDriveSync: false, googleDrive: {} }

vi.mock('@overleaf/settings', () => ({ default: Settings }))
vi.mock('@overleaf/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../../../../app/src/infrastructure/GracefulShutdown.mjs', () => ({
  addOptionalCleanupHandlerBeforeStoppingTraffic: vi.fn(),
}))
vi.mock('../../../app/src/GoogleDriveProjects.mjs', () => ({ projects }))
vi.mock('../../../app/src/GoogleDriveOAuthManager.mjs', () => ({
  default: { unlinkAccount: vi.fn(async () => {}) },
}))
vi.mock('../../../app/src/GoogleDriveRouter.mjs', () => ({
  default: { apply: vi.fn() },
}))

describe('google-drive-sync module', function () {
  let mod
  const router = () => ({ get: vi.fn(), post: vi.fn() })

  beforeEach(async function () {
    vi.clearAllMocks()
    Settings.enableGoogleDriveSync = false
    mod = (await import('../../../index.mjs')).default
  })

  afterEach(function () {
    vi.resetModules()
  })

  it('adds no routes, hooks or work when disabled', async function () {
    mod.router.apply(router(), router(), router())
    await mod.start()
    expect(projects.apply).not.toHaveBeenCalled()
    expect(projects.start).not.toHaveBeenCalled()
    expect(mod.hooks.promises.projectModified).toBeUndefined()
  })

  it('exposes the file-sync hooks and the user deletion hooks when enabled', function () {
    Settings.enableGoogleDriveSync = true
    expect(typeof mod.hooks.promises.projectModified).toBe('function')
    expect(typeof mod.hooks.promises.deleteUser).toBe('function')
  })
})
