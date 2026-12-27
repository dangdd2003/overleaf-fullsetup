import { afterEach, describe, expect, it, vi } from 'vitest'

const settings = vi.hoisted(() => ({}))
vi.mock('@overleaf/settings', () => ({ default: settings }))
vi.mock('../../../app/src/DropboxAdapter.mjs', () => ({ createDropboxAdapter: null }))
vi.mock('../../../app/src/DropboxCredentialsManager.mjs', () => ({ hasAccess: null, getCredentials: null }))
const creds = vi.hoisted(() => ({ updateOne: vi.fn(async () => ({})) }))
vi.mock('../../../app/src/models/DropboxSyncModels.mjs', () => ({ DropboxSyncUserCredentials: creds }))
vi.mock('../../../../file-sync/app/src/CloudProjects.mjs', () => ({
  createCloudProjects: options => options,
}))

describe('Dropbox folder link', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  async function folderUrl(appName) {
    vi.stubEnv('DROPBOX_APP_NAME', appName)
    await import('../../../app/src/ModuleSettings.mjs')
    const { projects } = await import('../../../app/src/DropboxProjects.mjs')
    return projects.folderUrl('account', 'Luận án & 1')
  }

  it('opens the folder in Apps, named after the app', async () => {
    expect(await folderUrl(' My App ')).toBe(
      'https://www.dropbox.com/home/Apps/My%20App/Lu%E1%BA%ADn%20%C3%A1n%20%26%201'
    )
  })

  it('is left out when the name of the app is not set', async () => {
    expect(await folderUrl('')).toBeUndefined()
  })
})

describe('Dropbox reconnect', () => {
  it('a relink made after the run started is not marked as needing a reconnect', async () => {
    const { markReconnectRequired } = await import('../../../app/src/DropboxProjects.mjs')
    const since = new Date('2026-01-01T00:00:00Z')
    await markReconnectRequired('u1', since)
    expect(creds.updateOne).toHaveBeenCalledWith(
      { user_id: 'u1', updatedAt: { $not: { $gt: since } } },
      { $set: { reconnectRequired: true } }
    )
  })
})
