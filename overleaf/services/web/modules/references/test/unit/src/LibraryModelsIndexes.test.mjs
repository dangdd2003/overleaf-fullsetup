import { describe, it, expect, beforeEach, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const collection = () => ({
    createIndex: vi.fn(async () => {}),
    indexes: vi.fn(async () => []),
    find: vi.fn(() => ({ async *[Symbol.asyncIterator]() {} })),
    bulkWrite: vi.fn(async () => {}),
  })
  return { db: new Proxy({}, { get: (target, name) => (target[name] ??= collection()) }) }
})

vi.mock('../../../../../app/src/infrastructure/mongodb.mjs', () => ({
  db: mocks.db,
  ObjectId: class {},
}))

const { ensureIndexes } = await import('../../../app/src/LibraryModels.mjs')
const references = mocks.db.libraryReferences

describe('ensureIndexes', () => {
  beforeEach(() => vi.clearAllMocks())

  it('gives entries their match tokens before the match indexes exist', async () => {
    references.find.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield { _id: 'r1', fields: [{ name: 'doi', value: '10.1/X' }] }
      },
    })
    await ensureIndexes()
    expect(references.bulkWrite).toHaveBeenCalledWith([
      {
        updateOne: {
          filter: { _id: 'r1' },
          update: { $set: { matchTokens: { doi: '10.1/x' } } },
        },
      },
    ])
    const order = [
      references.find.mock.invocationCallOrder[0],
      references.createIndex.mock.invocationCallOrder[0],
    ]
    expect(order[0]).toBeLessThan(order[1])
  })

  it('does not scan once the match indexes exist', async () => {
    references.indexes.mockResolvedValue([{ name: 'userId_1_matchTokens.doi_1' }])
    await ensureIndexes()
    expect(references.find).not.toHaveBeenCalled()
    expect(references.createIndex).toHaveBeenCalled()
  })

  it('backfills on a new install without the collection', async () => {
    references.indexes.mockRejectedValue(
      Object.assign(new Error('ns does not exist'), { codeName: 'NamespaceNotFound' })
    )
    await ensureIndexes()
    expect(references.find).toHaveBeenCalled()
  })
})
