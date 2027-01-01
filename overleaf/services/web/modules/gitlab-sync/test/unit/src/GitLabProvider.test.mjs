import { describe, it, expect, vi } from 'vitest'

const gitRemoteConfig = vi.hoisted(() => vi.fn(async () => ['http.followRedirects=false']))
vi.mock('../../../../file-sync/app/src/GuardedHttpClient.mjs', () => ({ default: {}, gitRemoteConfig }))
vi.mock('../../../app/src/GitLabApiManager.mjs', () => ({
  GITLAB_COM: 'https://gitlab.com',
  default: { promises: {
    getRepo: vi.fn(async (_token, repo) => ({ path_with_namespace: `${repo.owner}/${repo.name}`, empty_repo: true, default_branch: 'main' })),
    getUser: vi.fn(async () => ({ username: 'alice' })),
  } },
}))

const { default: sync } = await import('../../../app/src/GitLabSyncProvider.mjs')

describe('GitLab provider on the shared manager', function () {
  it('preserves nested namespaces in repository URLs and API results', async function () {
    const repo = { owner: 'group/subgroup', name: 'paper' }
    expect(sync.provider.repoUrl({ serverUrl: 'https://gitlab.com' }, repo)).toBe('https://gitlab.com/group/subgroup/paper.git')
    expect(await sync.provider.api.getRepo({ token: 'token' }, repo.owner, repo.name)).toEqual({
      name: 'paper', owner: { login: 'group/subgroup' }, default_branch: 'main', size: 0,
    })
    expect(typeof sync.manager.promises.importProject).toBe('function')
  })

  it('says when the OAuth client is not set up', async function () {
    const { default: Settings } = await import('@overleaf/settings')
    const original = Settings.gitlabSync
    try {
      Settings.gitlabSync = { clientId: 'id', clientSecret: 'secret' }
      expect(sync.provider.oauthConfigured()).toBe(true)
      Settings.gitlabSync = { clientId: 'id', clientSecret: '' }
      expect(sync.provider.oauthConfigured()).toBe(false)
    } finally {
      Settings.gitlabSync = original
    }
  })

  it('uses the checked address of the own server a user linked', async function () {
    const { provider } = sync
    expect(provider.serverUrl({})).toBe('https://gitlab.com')
    expect(await provider.gitConfig({ serverUrl: 'https://gitlab.com' })).toEqual([])
    const session = { token: 'token', serverUrl: provider.serverUrl({ serverUrl: 'https://git.example.org/gitlab' }) }
    expect(provider.repoUrl(session, { owner: 'alice', name: 'paper' })).toBe('https://git.example.org/gitlab/alice/paper.git')
    expect(await provider.gitConfig(session)).toEqual(['http.followRedirects=false'])
    expect(gitRemoteConfig).toHaveBeenCalledWith('https://git.example.org/gitlab')
    expect(provider.partialClone(session)).toBe(false)
  })
})
