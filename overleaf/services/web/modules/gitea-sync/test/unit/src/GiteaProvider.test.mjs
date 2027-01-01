import { describe, it, expect } from 'vitest'

const { default: sync } = await import('../../../app/src/GiteaSyncProvider.mjs')

describe('Gitea provider on the shared manager', function () {
  it('uses only the saved server and keeps its subpath', function () {
    const session = { serverUrl: 'https://example.org/gitea' }
    expect(sync.provider.repoUrl(session, { owner: 'alice', name: 'paper' }))
      .toBe('https://example.org/gitea/alice/paper.git')
    expect(sync.provider.serverUrl(session)).toBe(session.serverUrl)
    expect(sync.provider.serverUrl({ serverUrl: null })).toBe('https://gitea.com')
    expect(sync.provider.partialClone).toBe(false)
    expect(typeof sync.manager.promises.importProject).toBe('function')
  })
})
