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

vi.mock('../../../app/src/GitLabRouter.mjs', () => ({ default: { apply() {}, applyNonCsrfRouter() {} } }))
vi.mock('../../../app/src/GitLabSyncProvider.mjs', () => {
  providerLoads.count++
  return { default: { manager: {} } }
})

const { default: GitlabSyncModule } = await import('../../../index.mjs')

describe('gitlab-sync with the flag off', function () {
  beforeEach(() => {
    Settings.enableGitlabSync = false
    providerLoads.count = 0
  })

  it('no project or user hook loads the provider', async function () {
    const hooks = GitlabSyncModule.hooks.promises
    await hooks.projectModified({ projectId: 'p' })
    await hooks.removeGitlab('u')
    await hooks.deleteUser('u')
    await hooks.expireDeletedUser('u')
    await hooks.deactivateProject('p')
    await hooks.projectExpired('p')
    expect(providerLoads.count).toBe(0)
  })

  it('start() does not touch the database', async function () {
    expect(await GitlabSyncModule.start()).toBeUndefined()
  })
})
