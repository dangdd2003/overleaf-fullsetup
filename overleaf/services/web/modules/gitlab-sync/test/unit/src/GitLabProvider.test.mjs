import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../app/src/GitLabApiManager.mjs', () => ({
  default: { promises: {
    getRepo: vi.fn(async (_token, repo) => ({ path_with_namespace: `${repo.owner}/${repo.name}`, empty_repo: true, default_branch: 'main' })),
    getUser: vi.fn(async () => ({ username: 'alice' })),
  } },
}))

const { default: sync } = await import('../../../app/src/GitLabSyncProvider.mjs')

describe('GitLab provider on the shared manager', function () {
  it('preserves nested namespaces in repository URLs and API results', async function () {
    const repo = { owner: 'group/subgroup', name: 'paper' }
    expect(sync.provider.repoUrl({}, repo)).toBe('https://gitlab.com/group/subgroup/paper.git')
    expect(await sync.provider.api.getRepo({ token: 'token' }, repo.owner, repo.name)).toEqual({
      name: 'paper', owner: { login: 'group/subgroup' }, default_branch: 'main', size: 0,
    })
    expect(typeof sync.manager.promises.importProject).toBe('function')
  })
})
