import { describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ googleDriveUserCredentials: { updateOne: vi.fn(async () => ({})) } }))
vi.mock('@overleaf/settings', () => ({ default: { googleDrive: { folderName: 'Overleaf' } } }))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db,
  ObjectId: class {
    constructor(s) {
      this.s = s
    }
    static isValid(s) {
      return /^[a-f0-9]{24}$/.test(String(s))
    }
  },
}))
vi.mock('../../../app/src/GoogleDriveAccess.mjs', () => ({}))
vi.mock('../../../app/src/GoogleDriveClient.mjs', () => ({}))
vi.mock('../../../app/src/GoogleDriveAdapter.mjs', () => ({}))
vi.mock('../../../app/src/GoogleDriveAccount.mjs', () => ({}))
vi.mock('../../../app/src/GoogleDriveIdentity.mjs', () => ({}))
vi.mock('../../../../file-sync/app/src/CloudProjects.mjs', () => ({ createCloudProjects: options => options }))

describe('Google Drive reconnect', () => {
  it('a relink made after the run started is not marked as needing a reconnect', async () => {
    const { markReconnectRequired } = await import('../../../app/src/GoogleDriveProjects.mjs')
    const since = new Date('2026-01-01T00:00:00Z')
    await markReconnectRequired('a'.repeat(24), since)
    const [filter, update] = db.googleDriveUserCredentials.updateOne.mock.calls[0]
    expect(filter.updatedAt).toEqual({ $not: { $gt: since } })
    expect(update).toEqual({ $set: { reconnectRequired: true } })
  })
})
