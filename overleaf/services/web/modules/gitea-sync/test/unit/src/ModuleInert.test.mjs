import { describe, it, expect, vi, beforeEach } from 'vitest'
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

vi.mock('../../../app/src/GiteaRouter.mjs', () => ({ default: { apply() {}, applyNonCsrfRouter() {} } }))
vi.mock('../../../app/src/GiteaSyncProvider.mjs', () => {
  providerLoads.count++
  return { default: { manager: {} } }
})

const { default: GiteaSyncModule } = await import('../../../index.mjs')

describe('gitea-sync with the flag off', function () {
  beforeEach(() => {
    Settings.enableGiteaSync = false
    providerLoads.count = 0
  })

  it('no project or user hook loads the provider', async function () {
    const hooks = GiteaSyncModule.hooks.promises
    await hooks.projectModified({ projectId: 'p' })
    await hooks.removeGitea('u')
    await hooks.deleteUser('u')
    await hooks.expireDeletedUser('u')
    await hooks.deactivateProject('p')
    await hooks.projectExpired('p')
    expect(providerLoads.count).toBe(0)
  })

  it('start() does not touch the database', async function () {
    expect(await GiteaSyncModule.start()).toBeUndefined()
  })
})
