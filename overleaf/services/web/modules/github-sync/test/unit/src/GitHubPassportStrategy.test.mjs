import { describe, it, expect, vi } from 'vitest'

const state = vi.hoisted(() => ({
  settings: {
    enableGithubSync: true,
    siteUrl: 'https://site.example.invalid',
    githubSync: {
      clientId: 'id',
      clientSecret: 'secret',
      gitBase: 'https://github.example.invalid',
    },
  },
}))

vi.mock('@overleaf/settings', () => ({ default: state.settings }))
vi.mock('@overleaf/logger', () => ({
  default: { info() {}, warn() {}, error() {}, err() {}, debug() {} },
}))
vi.mock('../../../../../app/src/models/User.mjs', () => ({ User: {} }))
vi.mock('../../../../../app/src/Features/User/UserAuditLogHandler.mjs', () => ({
  default: { promises: {} },
}))
vi.mock('../../../app/src/GitHubApiManager.mjs', () => ({
  default: { promises: {} },
}))
vi.mock('../../../app/src/GitHubCredentialsManager.mjs', () => ({
  default: { promises: {} },
}))

describe('GitHub OAuth strategy', function () {
  it('uses PKCE S256 with state and the read:org scope', async function () {
    const { createStrategy, SCOPES } = await import('../../../app/src/GitHubPassportStrategy.mjs')
    let registered = null
    createStrategy({ use: strategy => (registered = strategy) })

    expect(registered).not.to.equal(null)
    expect(registered._pkceMethod).to.equal('S256')
    expect(registered._scope).to.deep.equal(['repo', 'user:email', 'read:org'])
    expect(SCOPES).to.include('read:org')
  })
})
