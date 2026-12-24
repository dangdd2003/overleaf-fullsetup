import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import Settings from '@overleaf/settings'

// Plain copy of a rejection so matchers can compare code and status
async function caught(promise) {
  try {
    await promise
  } catch (err) {
    return { ...err, message: err.message }
  }
  throw new Error('expected a rejection')
}


const providerLoads = vi.hoisted(() => ({ count: 0 }))
const checkProjectChanges = vi.hoisted(() => vi.fn(async () => {}))
const removeProjectLink = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('../../../app/src/GiteaRouter.mjs', () => ({ default: { apply() {}, applyNonCsrfRouter() {} } }))
vi.mock('../../../app/src/GiteaSyncProvider.mjs', () => {
  providerLoads.count++
  return { default: { manager: { promises: { checkProjectChanges, removeProjectLink } } } }
})

const { default: GiteaSyncModule } = await import('../../../index.mjs')

describe('gitea-sync with the flag off', function () {
  beforeEach(() => {
    Settings.enableGiteaSync = false
    providerLoads.count = 0
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it('no project or user hook loads the provider', async function () {
    const hooks = GiteaSyncModule.hooks.promises
    await hooks.projectModified({ projectId: 'p' })
    await hooks.docModified('p', 'd')
    await hooks.fileModified('p', 'f', '/f', 'editor')
    await hooks.entityDeleted('p', '/f', 'file', 'editor')
    await vi.advanceTimersByTimeAsync(60_000)
    await hooks.removeGitea('u')
    await hooks.deleteUser('u')
    await hooks.expireDeletedUser('u')
    await hooks.deactivateProject('p')
    await hooks.projectExpired('p')
    await hooks.projectOwnershipTransferred('p', 'old', 'new')
    expect(providerLoads.count).toBe(0)
  })

  it('start() does not touch the database', async function () {
    expect(await GiteaSyncModule.start()).toBeUndefined()
  })
})

describe('gitea-sync with the flag on', function () {
  beforeEach(() => {
    Settings.enableGiteaSync = true
    vi.useFakeTimers()
  })
  afterEach(() => {
    Settings.enableGiteaSync = false
    vi.useRealTimers()
  })

  it('checks a project once for its edits, but not for its own file writes', async function () {
    const hooks = GiteaSyncModule.hooks.promises
    await hooks.fileModified('own', 'f', '/f', 'gitea')
    await hooks.docModified('p', 'd')
    await hooks.fileModified('p', 'f', '/f', 'editor')
    await hooks.entityDeleted('p', '/f', 'file', 'editor')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(checkProjectChanges.mock.calls).toEqual([
      ['p', { docIds: ['d'], changedAt: expect.any(Date) }],
    ])
  })

  it('unlinks a project that changed owner', async function () {
    await GiteaSyncModule.hooks.promises.projectOwnershipTransferred('p', 'old', 'new')
    expect(removeProjectLink).toHaveBeenCalledWith('p')
  })
})
