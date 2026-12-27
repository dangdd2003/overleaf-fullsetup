import { beforeEach, describe, expect, it, vi } from 'vitest'

const settings = vi.hoisted(() => ({
  enableDropboxSync: false,
  enableNextcloudSync: false,
  enableGoogleDriveSync: false,
}))
vi.mock('@overleaf/settings', () => ({ default: settings }))

// One fake collection per name; rows feed aggregate, counts feed countDocuments
const fake = vi.hoisted(() => ({ collections: new Map(), counts: new Map() }))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db: {},
  READ_PREFERENCE_SECONDARY: 'secondaryPreferred',
  ObjectId: class {},
  getCollectionInternal: vi.fn(async name => {
    if (!fake.collections.has(name)) {
      fake.collections.set(name, {
        name,
        aggregate: vi.fn(() => ({ toArray: async () => fake.rows?.[name] ?? [] })),
        countDocuments: vi.fn(async filter => fake.counts.get(name)?.(filter) ?? 0),
      })
    }
    return fake.collections.get(name)
  }),
}))
vi.mock('../../../app/src/stats/StatsPasses.mjs', () => ({
  fromPass: (_source, load) => load,
  readUsers: () => ({}),
  total: () => 0,
}))

import IntegrationStats from '../../../app/src/stats/IntegrationStats.mjs'

const parts = () => IntegrationStats.parts()
const pipelineOf = name => fake.collections.get(name).aggregate.mock.calls[0][0]

describe('IntegrationStats cloud parts', () => {
  beforeEach(() => {
    fake.collections.clear()
    fake.counts.clear()
    fake.rows = {}
    Object.assign(settings, {
      enableDropboxSync: false,
      enableNextcloudSync: false,
      enableGoogleDriveSync: false,
    })
  })

  it('counts Google Drive with the same helper as Dropbox', async () => {
    settings.enableGoogleDriveSync = true
    settings.enableDropboxSync = true
    fake.counts.set('googleDriveUserCredentials', () => 4)
    fake.counts.set('dropboxSyncUserCredentials', () => 2)
    fake.rows = {
      googleDriveProjectLinks: [{ _id: null, projects: 3, failing: 1 }],
    }
    fake.counts.set('googleDriveUserCredentials', filter => (filter.reconnectRequired ? 1 : 4))
    const drive = await parts().googleDrive()
    expect(drive).toEqual({
      users: 4,
      reconnect: 1,
      projects: 3,
      syncing: 0,
      synced: 0,
      conflicts: 0,
      failing: 1,
    })
    expect(fake.collections.has('googleDriveUserCredentials')).toBe(true)
    expect(fake.collections.has('googleDriveProjectLinks')).toBe(true)
    expect(fake.collections.has('googleDriveProjectStates')).toBe(false)
    // Tombstones of unlinked projects are not projects
    const match = pipelineOf('googleDriveProjectLinks')[0].$match
    expect(match).toEqual({ unlinked: { $ne: true } })
  })

  it('reads Google Drive link errors in cloudErrors', async () => {
    settings.enableGoogleDriveSync = true
    fake.rows = {
      googleDriveProjectLinks: [{ _id: 'rate_limited', count: 3 }],
    }
    const errors = await parts().cloudErrors()
    expect(errors).toEqual([{ key: 'rate_limited', count: 3 }])
    expect(pipelineOf('googleDriveProjectLinks')[0]).toEqual({
      $match: { 'lastError.code': { $type: 'string' } },
    })
  })

  it('computes jobs and waiting projects from cloudSyncJobs for every enabled provider', async () => {
    settings.enableGoogleDriveSync = true
    settings.enableNextcloudSync = true
    fake.counts.set('googleDriveProjectLinks', () => 2)
    fake.counts.set('nextcloudProjectLinks', () => 5)
    fake.rows = {
      cloudSyncJobs: [
        { _id: 'queued', count: 1 },
        { _id: 'running', count: 2 },
        { _id: 'completed', count: 3 },
        { _id: 'failed', count: 4 },
      ],
    }
    const jobs = await parts().driveJobs()
    expect(jobs).toEqual({ outbound: 7, queued: 1, running: 2, completed: 3, failed: 4 })
    expect(pipelineOf('cloudSyncJobs')[0]).toEqual({
      $match: { provider: { $in: ['nextcloud', 'google-drive'] } },
    })
    const [filter] = fake.collections.get('googleDriveProjectLinks').countDocuments.mock.calls[0]
    expect(filter).toEqual({ unlinked: { $ne: true }, due: { $lte: expect.any(Date) } })
  })

  it('omits the cloud parts when no cloud provider is on', () => {
    expect(parts()).not.toHaveProperty('driveJobs')
    expect(parts()).not.toHaveProperty('cloudErrors')
    expect(parts()).not.toHaveProperty('googleDrive')
  })
})
