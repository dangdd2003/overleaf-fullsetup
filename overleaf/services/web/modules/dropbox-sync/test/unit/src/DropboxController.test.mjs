import { describe, it, expect, vi } from 'vitest'

vi.mock('@overleaf/settings', () => ({ default: {} }))
vi.mock('@overleaf/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../../../../app/src/Features/Authentication/SessionManager.mjs', () => ({
  default: { getLoggedInUserId: () => 'user1' },
}))
vi.mock('../../../app/src/DropboxCredentialsManager.mjs', () => ({ default: {} }))
vi.mock('../../../app/src/DropboxClient.mjs', () => ({ default: {} }))
vi.mock('../../../app/src/DropboxOAuthManager.mjs', () => ({}))
vi.mock('../../../app/src/DropboxProjects.mjs', () => ({ projects: {} }))

const { default: DropboxController } = await import(
  '../../../app/src/DropboxController.mjs'
)

describe('DropboxController', function () {
  it('returns a cancelled sign-in to the integration section of the settings', async function () {
    const res = { redirect: vi.fn() }
    await DropboxController.oauthCallback(
      {
        session: {
          dropboxOAuth: { state: 's', userId: 'user1', createdAt: Date.now() },
        },
        query: { state: 's', error: 'access_denied' },
      },
      res
    )
    expect(res.redirect).toHaveBeenCalledWith(
      '/user/settings?dropbox=denied#project-sync'
    )
  })
})
