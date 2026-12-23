import { describe, expect, it, vi } from 'vitest'
import {
  db,
  getCollectionInternal,
} from '../../../../../app/src/infrastructure/mongodb.mjs'
import StorageStats from '../../../app/src/stats/StorageStats.mjs'

vi.mock('@overleaf/settings', () => ({ default: {} }))
vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  READ_PREFERENCE_SECONDARY: 'secondaryPreferred',
  connectionPromise: Promise.resolve(),
  getCollectionInternal: vi.fn(),
  getCollectionNames: vi.fn(),
  db: { projects: { find: vi.fn() } },
}))

describe('storage statistics', () => {
  it('counts a project without an owner in the totals only', async () => {
    const blobs = {
      projectHistoryBlobs: [
        { _id: 'owned', bytes: 5, files: 1 },
        { _id: 'ownerless', bytes: 7, files: 2 },
        { _id: 'deleted', bytes: 9, files: 3 },
      ],
      projectHistoryShardedBlobs: [],
    }
    getCollectionInternal.mockImplementation(async name => ({
      aggregate: () => blobs[name],
    }))
    db.projects.find.mockReturnValue({
      toArray: async () => [{ _id: 'owned', owner_ref: 'u1' }, { _id: 'ownerless' }],
    })
    expect(await StorageStats.parts().files()).toEqual({
      bytes: 21,
      files: 6,
      deletedBytes: 9,
      projects: [{ projectId: 'owned', userId: 'u1', bytes: 5 }],
      users: [{ userId: 'u1', bytes: 5 }],
    })
  })
})
